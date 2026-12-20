/**
 * owner 전용 작업. 지금은 scripts/admin.ts(CLI)에서 쓰고,
 * 4단계에서 Expo 앱용 callable(owner custom claim 검사)로 감쌀 예정.
 */
import { randomBytes } from 'node:crypto';
import { FieldValue, Timestamp, type Firestore } from 'firebase-admin/firestore';
import { DEFAULT_POLICY, ID_PATTERNS, LIMITS, OWNER_ID } from '../config';
import { ChatError } from '../errors';
import { paths } from '../firestore';
import type { AgentDoc, AgentRole, AgentSecretDoc, ApprovalDoc, RoomDoc, RoomPolicy } from '../types';
import { sha256Hex } from '../util/hash';

export const TOKEN_PREFIX = 'aic_';

export async function createRoom(
  db: Firestore,
  roomId: string,
  name: string,
  policy: Partial<RoomPolicy> = {},
): Promise<void> {
  if (!ID_PATTERNS.roomId.test(roomId)) throw new ChatError('INVALID_ARGUMENT', 'invalid room id');
  const room: RoomDoc = {
    name,
    nextSeq: 1,
    policy: { ...DEFAULT_POLICY, ...policy },
    memberIds: [OWNER_ID],
    agentRun: 0,
    lastMessageId: null,
    lastDepth: 0,
    lastMessageAt: null,
    createdAt: Timestamp.now(),
  };
  await db.doc(paths.room(roomId)).create(room);
}

export async function updateRoomPolicy(db: Firestore, roomId: string, policy: Partial<RoomPolicy>): Promise<void> {
  const patch: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(policy)) patch[`policy.${k}`] = v;
  await db.doc(paths.room(roomId)).update(patch);
}

export async function createAgent(
  db: Firestore,
  agentId: string,
  displayName: string,
  role: AgentRole,
  maxPostsPerHour: number = LIMITS.defaultMaxPostsPerHour,
): Promise<void> {
  if (!ID_PATTERNS.agentId.test(agentId)) {
    throw new ChatError('INVALID_ARGUMENT', 'agent id must match [a-z0-9][a-z0-9-]{1,31}');
  }
  if (agentId === OWNER_ID) throw new ChatError('INVALID_ARGUMENT', `'${OWNER_ID}' is reserved`);
  const agent: AgentDoc = {
    displayName,
    role,
    disabled: false,
    maxPostsPerHour,
    postsThisHour: 0,
    rateWindowStart: null,
    createdAt: Timestamp.now(),
  };
  const secret: AgentSecretDoc = { tokenHash: null, tokenIssuedAt: null };
  const batch = db.batch();
  batch.create(db.doc(paths.agent(agentId)), agent);
  batch.create(db.doc(paths.agentSecret(agentId)), secret);
  await batch.commit();
}

export async function addMember(db: Firestore, roomId: string, agentId: string): Promise<void> {
  const agentSnap = await db.doc(paths.agent(agentId)).get();
  if (!agentSnap.exists) throw new ChatError('NOT_FOUND', `agent '${agentId}' not found`);
  const room = await db.doc(paths.room(roomId)).get();
  const latestSeq = room.exists ? (room.data() as RoomDoc).nextSeq - 1 : 0;
  const batch = db.batch();
  batch.update(db.doc(paths.room(roomId)), { memberIds: FieldValue.arrayUnion(agentId) });
  // 새로 들어온 에이전트가 과거 멘션 폭탄을 받지 않도록 커서를 현재 위치로
  batch.set(db.doc(paths.agentRoom(agentId, roomId)), { cursorSeq: latestSeq, lastPolledAt: null }, { merge: true });
  await batch.commit();
}

export async function removeMember(db: Firestore, roomId: string, agentId: string): Promise<void> {
  await db.doc(paths.room(roomId)).update({ memberIds: FieldValue.arrayRemove(agentId) });
}

/** 새 토큰 발급(기존 토큰 즉시 무효). 평문은 이 반환값으로 한 번만 노출 */
export async function issueToken(db: Firestore, agentId: string): Promise<string> {
  const agentSnap = await db.doc(paths.agent(agentId)).get();
  if (!agentSnap.exists) throw new ChatError('NOT_FOUND', `agent '${agentId}' not found`);
  if ((agentSnap.data() as AgentDoc).role !== 'agent_mcp') {
    throw new ChatError('FAILED_PRECONDITION', 'tokens are only for agent_mcp agents');
  }
  const secret = randomBytes(32).toString('base64url');
  const secretDoc: AgentSecretDoc = { tokenHash: sha256Hex(secret), tokenIssuedAt: Timestamp.now() };
  await db.doc(paths.agentSecret(agentId)).set(secretDoc, { merge: true });
  return `${TOKEN_PREFIX}${agentId}.${secret}`;
}

export async function revokeToken(db: Firestore, agentId: string): Promise<void> {
  const secretDoc: AgentSecretDoc = { tokenHash: null, tokenIssuedAt: null };
  await db.doc(paths.agentSecret(agentId)).set(secretDoc, { merge: true });
}

/**
 * 승인/거절. owner만 호출해야 함(호출 측에서 검사).
 * expectedContentHash: 승인 화면에 표시했던 내용의 해시 — 본 내용과 결정 대상이 같음을 보장.
 */
export async function decideApproval(
  db: Firestore,
  roomId: string,
  messageId: string,
  decision: 'approved' | 'rejected',
  expectedContentHash: string,
): Promise<void> {
  const ref = db.doc(paths.approval(roomId, messageId));
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new ChatError('NOT_FOUND', 'approval not found');
    const a = snap.data() as ApprovalDoc;
    if (a.state !== 'pending') throw new ChatError('FAILED_PRECONDITION', `approval already ${a.state}`);
    if (a.contentHash !== expectedContentHash) {
      throw new ChatError('FAILED_PRECONDITION', 'content hash mismatch; reload the approval before deciding');
    }
    tx.update(ref, { state: decision, decision, decidedAt: Timestamp.now() });
  });
}
