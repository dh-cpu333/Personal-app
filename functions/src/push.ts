/**
 * owner 푸시: AI가 owner를 멘션하거나 owner 메시지에 답장하면 owner 앱 기기로 FCM 전송.
 * 기기 토큰은 ownerDevices/{token} (앱이 registerOwnerDevice callable로 등록). Expo 푸시 서비스 없이 같은 프로젝트 FCM 직접 사용.
 */
import { getMessaging } from 'firebase-admin/messaging';
import { onDocumentCreated } from 'firebase-functions/v2/firestore';
import * as logger from 'firebase-functions/logger';
import { OWNER_ID, REGION } from './config';
import { getDb, paths } from './firestore';
import type { MessageDoc } from './types';

export const DEVICES = 'ownerDevices';

/** 이 메시지를 owner에게 알려야 하는가 (순수 함수, 테스트용) */
export function shouldNotifyOwner(m: Pick<MessageDoc, 'fromKind' | 'mentions'>, repliedFrom: string | null): boolean {
  if (m.fromKind === 'human') return false;
  return m.mentions.includes(OWNER_ID) || repliedFrom === OWNER_ID;
}

export const notifyOwner = onDocumentCreated(
  { document: 'rooms/{roomId}/messages/{messageId}', region: REGION },
  async (event) => {
    const m = event.data?.data() as MessageDoc | undefined;
    if (!m || m.fromKind === 'human') return;
    const db = getDb();
    const roomId = event.params.roomId;
    const repliedFrom = m.replyTo ? ((await db.doc(paths.message(roomId, m.replyTo)).get()).get('from') as string | undefined) ?? null : null;
    if (!shouldNotifyOwner(m, repliedFrom)) return;

    const devices = await db.collection(DEVICES).get();
    if (devices.empty) return;
    const roomName = ((await db.doc(paths.room(roomId)).get()).get('name') as string | undefined) ?? '';
    const who = roomName ? `${m.fromName} · ${roomName}` : m.fromName;
    const title = m.kind === 'action_request' ? `🛠 ${who} 승인 요청` : who;
    const body = m.text.length > 200 ? `${m.text.slice(0, 200)}…` : m.text;
    const r = await getMessaging().sendEachForMulticast({
      tokens: devices.docs.map((d) => d.id),
      notification: { title, body },
      data: { roomId, messageId: event.params.messageId },
      android: { priority: 'high', notification: { channelId: 'default', tag: event.params.messageId } },
    });
    // 지워진 앱·만료 토큰 정리
    const dead = r.responses
      .map((x, i) => (!x.success && /registration-token-not-registered|invalid-registration-token|invalid-argument/.test(x.error?.code ?? '') ? devices.docs[i].ref : null))
      .filter((x) => x !== null);
    await Promise.all(dead.map((ref) => ref.delete()));
    logger.info('push.owner', { messageId: event.params.messageId, sent: r.successCount, failed: r.failureCount, removed: dead.length });
  },
);
