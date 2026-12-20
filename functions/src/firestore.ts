import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';

let db: Firestore | undefined;

export function getDb(): Firestore {
  if (!db) {
    // firebase-functions가 ID 토큰 검증용으로 이름 붙은 앱을 먼저 만들 수 있으므로 기본 앱 유무로 판단
    if (!getApps().some((a) => a.name === '[DEFAULT]')) {
      const projectId = process.env.GCLOUD_PROJECT ?? process.env.GOOGLE_CLOUD_PROJECT;
      initializeApp(projectId ? { projectId } : undefined);
    }
    db = getFirestore();
  }
  return db;
}

export const paths = {
  room: (roomId: string) => `rooms/${roomId}`,
  message: (roomId: string, messageId: string) => `rooms/${roomId}/messages/${messageId}`,
  messages: (roomId: string) => `rooms/${roomId}/messages`,
  approval: (roomId: string, messageId: string) => `rooms/${roomId}/approvals/${messageId}`,
  approvals: (roomId: string) => `rooms/${roomId}/approvals`,
  agent: (agentId: string) => `agents/${agentId}`,
  agentSecret: (agentId: string) => `agentSecrets/${agentId}`,
  agentRoom: (agentId: string, roomId: string) => `agents/${agentId}/rooms/${roomId}`,
  idempotency: (senderId: string, clientMessageId: string) => `idempotency/${senderId}_${clientMessageId}`,
};
