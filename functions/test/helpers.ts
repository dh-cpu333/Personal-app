import { randomUUID } from 'node:crypto';
import { OWNER_ID } from '../src/config';
import { addMember, createAgent, createRoom, issueToken } from '../src/domain/admin';
import { postMessage, type PostInput } from '../src/domain/post';
import { getDb } from '../src/firestore';
import type { RoomPolicy } from '../src/types';

export const PROJECT_ID = process.env.GCLOUD_PROJECT ?? 'demo-ai-groupchat';

export function emulatorHost(): string {
  const host = process.env.FIRESTORE_EMULATOR_HOST;
  if (!host) throw new Error('FIRESTORE_EMULATOR_HOST not set — run tests via `npm test` (firebase emulators:exec)');
  return host;
}

export async function resetDb(): Promise<void> {
  const res = await fetch(
    `http://${emulatorHost()}/emulator/v1/projects/${PROJECT_ID}/databases/(default)/documents`,
    { method: 'DELETE' },
  );
  if (!res.ok) throw new Error(`reset failed: ${res.status}`);
}

export const db = () => getDb();

export const AGENTS = ['alpha', 'beta', 'gamma', 'delta'] as const;

/** room 'main' + 에이전트 4개(모두 멤버) + 방 밖 에이전트 'outsider' */
export async function seed(opts: { policy?: Partial<RoomPolicy>; maxPostsPerHour?: number } = {}) {
  await resetDb();
  await createRoom(db(), 'main', '메인', opts.policy);
  await createRoom(db(), 'other', '다른 방');
  for (const a of AGENTS) {
    await createAgent(db(), a, a.toUpperCase(), 'agent_mcp', opts.maxPostsPerHour);
    await addMember(db(), 'main', a);
  }
  await createAgent(db(), 'outsider', 'OUT', 'agent_mcp');
  await addMember(db(), 'other', 'outsider');
}

export async function tokenFor(agentId: string) {
  return issueToken(db(), agentId);
}

export function cmid() {
  return randomUUID();
}

export async function ownerSays(roomId: string, text: string, mentions: string[] = []) {
  return postMessage(db(), {
    roomId,
    sender: { kind: 'human', id: OWNER_ID },
    text,
    mentions,
    clientMessageId: cmid(),
  });
}

export async function agentSays(agentId: string, roomId: string, text: string, extra: Partial<PostInput> = {}) {
  return postMessage(db(), {
    roomId,
    sender: { kind: 'agent', id: agentId },
    text,
    clientMessageId: cmid(),
    ...extra,
  });
}
