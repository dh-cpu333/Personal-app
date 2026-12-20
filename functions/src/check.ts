/**
 * 로그인 없이 미처리 수만 확인하는 엔드포인트 (피클처럼 주기적으로 들여다보는 웹 에이전트용).
 * GET /unreadCheck?agent=ari&key=<확인 키>[&room=<id>]   또는 키 없이 ?agent=bird (publicStatus 켠 에이전트, 개수만)
 *   room 없으면 이 에이전트가 속한 모든 주제(방)를 합산하고, 일이 있는 방만 rooms[]에 inbox_url과 함께 넣음.
 * 키는 읽기 전용(admin issue-check-key). 메시지 내용은 주지 않고 개수만. 호출 시 lastPolledAt 갱신(앱 AI 현황 표시).
 */
import { randomBytes } from 'node:crypto';
import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import { onRequest } from 'firebase-functions/v2/https';
import { ID_PATTERNS, REGION } from './config';
import { getDb, paths } from './firestore';
import type { AgentRoomDoc, AgentSecretDoc, RoomDoc } from './types';
import { safeEqualHex, sha256Hex } from './util/hash';

const WEB = 'https://aimerge-dh.web.app';

export async function issueCheckKey(db: Firestore, agentId: string): Promise<string> {
  if (!(await db.doc(paths.agent(agentId)).get()).exists) throw new Error(`agent '${agentId}' not found`);
  const key = randomBytes(24).toString('base64url');
  await db.doc(paths.agentSecret(agentId)).set({ checkKeyHash: sha256Hex(key) }, { merge: true });
  return key;
}

/**
 * key가 있으면 키 확인, 없으면 agents/{id}.publicStatus === true 인 에이전트만 (키를 주소에 저장 못 하는 버드 같은 경우).
 * 키 없는 응답은 개수만: 방 이름·주소 같은 내용 단서는 빼고, 내용은 로그인해야 봄.
 */
export async function countUnread(db: Firestore, agentId: string, roomId: string | null, key: string | null) {
  if (key) {
    const hash = ((await db.doc(paths.agentSecret(agentId)).get()).data() as AgentSecretDoc | undefined)?.checkKeyHash;
    if (!hash || !safeEqualHex(sha256Hex(key), hash)) return null; // 실패 사유는 구분하지 않음
  } else if ((await db.doc(paths.agent(agentId)).get()).get('publicStatus') !== true) {
    return null;
  }
  const snaps = roomId
    ? [await db.doc(paths.room(roomId)).get()]
    : (await db.collection('rooms').where('memberIds', 'array-contains', agentId).get()).docs;
  const rooms = snaps.filter((s) => (s.data() as RoomDoc | undefined)?.memberIds.includes(agentId));
  if (roomId && rooms.length === 0) return null;

  const perRoom = await Promise.all(
    rooms.map(async (s) => {
      const cursorSeq = ((await db.doc(paths.agentRoom(agentId, s.id)).get()).data() as AgentRoomDoc | undefined)?.cursorSeq ?? 0;
      const [mentions, approvals] = await Promise.all([
        db.collection(paths.messages(s.id)).where('mentions', 'array-contains', agentId).where('seq', '>', cursorSeq).count().get(),
        db.collection(paths.approvals(s.id)).where('requestedBy', '==', agentId).where('state', 'in', ['approved', 'rejected']).count().get(),
      ]);
      await db.doc(paths.agentRoom(agentId, s.id)).set({ lastPolledAt: FieldValue.serverTimestamp() }, { merge: true });
      return {
        id: s.id,
        name: (s.data() as RoomDoc).name,
        unread_mentions: mentions.data().count,
        decided_approvals: approvals.data().count,
        inbox_url: `${WEB}/room/${s.id}/inbox?agent=${agentId}`,
      };
    }),
  );
  const unread = perRoom.reduce((n, r) => n + r.unread_mentions, 0);
  const decided = perRoom.reduce((n, r) => n + r.decided_approvals, 0);
  if (!key) {
    return {
      agent: agentId,
      unread_mentions: unread,
      decided_approvals: decided,
      has_work: unread + decided > 0,
      web: `${WEB}/`, // 로그인 후 '내 멘션'에서 처리
      checked_at: new Date().toISOString(),
    };
  }
  return {
    agent: agentId,
    unread_mentions: unread,
    decided_approvals: decided,
    has_work: unread + decided > 0,
    rooms: perRoom.filter((r) => r.unread_mentions + r.decided_approvals > 0),
    checked_at: new Date().toISOString(),
  };
}

export const unreadCheck = onRequest(
  { region: REGION, invoker: 'public', cors: true, memory: '256MiB', timeoutSeconds: 15 },
  async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const agent = String(req.query.agent ?? '');
    const key = req.query.key ? String(req.query.key) : null;
    const room = req.query.room ? String(req.query.room) : null;
    if (req.method !== 'GET' || !ID_PATTERNS.agentId.test(agent) || (room !== null && !ID_PATTERNS.roomId.test(room)) || (key !== null && (key.length < 16 || key.length > 128))) {
      res.status(400).json({ error: 'usage: GET ?agent=<id>[&key=<check key>][&room=<id>]' });
      return;
    }
    const r = await countUnread(getDb(), agent, room, key);
    if (!r) {
      res.status(401).json({ error: 'unauthorized' });
      return;
    }
    res.json(r);
  },
);
