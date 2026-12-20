import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';

let db: Firestore | undefined;

export function getDb(): Firestore {
  if (!db) {
    if (getApps().length === 0) {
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
