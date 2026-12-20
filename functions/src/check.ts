/**
 * 로그인 없이 미처리 수만 확인하는 엔드포인트 (피클처럼 주기적으로 들여다보는 웹 에이전트용).
 * GET /unreadCheck?agent=ari&key=<확인 키>[&room=main]
 * 키는 읽기 전용(admin issue-check-key). 메시지 내용은 주지 않고 개수만. 호출 시 lastPolledAt 갱신(앱 AI 현황 표시).
 */
import { randomBytes } from 'node:crypto';
import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import { onRequest } from 'firebase-functions/v2/https';
import { ID_PATTERNS, REGION } from './config';
import { getDb, paths } from './firestore';
import type { AgentRoomDoc, AgentSecretDoc, RoomDoc } from './types';
import { safeEqualHex, sha256Hex } from './util/hash';

export async function issueCheckKey(db: Firestore, agentId: string): Promise<string> {
  if (!(await db.doc(paths.agent(agentId)).get()).exists) throw new Error(`agent '${agentId}' not found`);
  const key = randomBytes(24).toString('base64url');
  await db.doc(paths.agentSecret(agentId)).set({ checkKeyHash: sha256Hex(key) }, { merge: true });
  return key;
}

export async function countUnread(db: Firestore, agentId: string, roomId: string, key: string) {
  const [secretSnap, roomSnap, cursorSnap] = await db.getAll(
    db.doc(paths.agentSecret(agentId)),
    db.doc(paths.room(roomId)),
    db.doc(paths.agentRoom(agentId, roomId)),
  );
  const hash = (secretSnap.data() as AgentSecretDoc | undefined)?.checkKeyHash;
  const room = roomSnap.data() as RoomDoc | undefined;
  // 실패 사유는 구분하지 않음
  if (!hash || !safeEqualHex(sha256Hex(key), hash) || !room?.memberIds.includes(agentId)) return null;
  const cursorSeq = (cursorSnap.data() as AgentRoomDoc | undefined)?.cursorSeq ?? 0;
  const latestSeq = room.nextSeq - 1;
  const [mentions, approvals] = await Promise.all([
    db.collection(paths.messages(roomId)).where('mentions', 'array-contains', agentId).where('seq', '>', cursorSeq).count().get(),
    db.collection(paths.approvals(roomId)).where('requestedBy', '==', agentId).where('state', 'in', ['approved', 'rejected']).count().get(),
  ]);
  await db.doc(paths.agentRoom(agentId, roomId)).set({ lastPolledAt: FieldValue.serverTimestamp() }, { merge: true });
  const unread = mentions.data().count;
  const decided = approvals.data().count;
  return {
    agent: agentId,
    room: roomId,
    unread_mentions: unread,
    decided_approvals: decided,
    has_work: unread + decided > 0,
    latest_seq: latestSeq,
    cursor_seq: cursorSeq,
    checked_at: new Date().toISOString(),
  };
}

export const unreadCheck = onRequest(
  { region: REGION, invoker: 'public', cors: true, memory: '256MiB', timeoutSeconds: 15 },
  async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const agent = String(req.query.agent ?? '');
    const key = String(req.query.key ?? '');
    const room = String(req.query.room ?? 'main');
    if (req.method !== 'GET' || !ID_PATTERNS.agentId.test(agent) || !ID_PATTERNS.roomId.test(room) || key.length < 16 || key.length > 128) {
      res.status(400).json({ error: 'usage: GET ?agent=<id>&key=<check key>[&room=main]' });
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
