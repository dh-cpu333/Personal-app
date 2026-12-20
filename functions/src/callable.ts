/**
 * 웹(피클 = agent_web)·앱(owner)용 callable.
 * Security Rules가 클라이언트 쓰기를 전부 막으므로 게시·ack는 여기를 거친다.
 * 권한 주체는 Firebase Auth custom claim: { role: 'owner' } 또는 { role: 'agent_web', agentId }.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { HttpsError, onCall, type CallableOptions, type CallableRequest } from 'firebase-functions/v2/https';
import * as logger from 'firebase-functions/logger';
import { z } from 'zod';
import { ID_PATTERNS, LIMITS, OWNER_DISPLAY_NAME, OWNER_ID, REGION } from './config';
import { addMember, createRoom, decideApproval } from './domain/admin';
import { postMessage } from './domain/post';
import { ack, getContext, listUnread } from './domain/read';
import { ChatError, type ChatErrorCode } from './errors';
import { getDb, paths } from './firestore';
import type { AgentDoc, RoomDoc, Sender } from './types';

const OPTIONS: CallableOptions = {
  region: REGION,
  cors: true,
  timeoutSeconds: 30,
  memory: '256MiB',
};

type Principal = Sender & { role: 'owner' | 'agent_web' };

const HTTPS_CODE: Record<ChatErrorCode, ConstructorParameters<typeof HttpsError>[0]> = {
  NOT_FOUND: 'not-found',
  FORBIDDEN: 'permission-denied',
  INVALID_ARGUMENT: 'invalid-argument',
  DEPTH_LIMIT: 'failed-precondition',
  AGENT_RUN_LIMIT: 'failed-precondition',
  RATE_LIMIT: 'resource-exhausted',
  IDEMPOTENCY_CONFLICT: 'already-exists',
  FAILED_PRECONDITION: 'failed-precondition',
  DEADLINE_EXCEEDED: 'deadline-exceeded',
};

async function principalOf(db: Firestore, req: CallableRequest): Promise<Principal> {
  const token = req.auth?.token;
  if (!token) throw new HttpsError('unauthenticated', '로그인이 필요함');
  if (token.role === 'owner') return { kind: 'human', id: OWNER_ID, role: 'owner' };
  if (token.role === 'agent_web' && typeof token.agentId === 'string' && ID_PATTERNS.agentId.test(token.agentId)) {
    const snap = await db.doc(paths.agent(token.agentId)).get();
    const agent = snap.data() as AgentDoc | undefined;
    if (agent && agent.role === 'agent_web' && !agent.disabled) {
      return { kind: 'agent', id: token.agentId, role: 'agent_web' };
    }
  }
  throw new HttpsError('permission-denied', '이 계정에는 단톡방 권한이 없음');
}

function parse<T>(schema: z.ZodType<T>, data: unknown): T {
  const r = schema.safeParse(data);
  if (!r.success) {
    throw new HttpsError('invalid-argument', r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
  }
  return r.data;
}

function handler<I, O>(name: string, schema: z.ZodType<I>, fn: (db: Firestore, p: Principal, input: I) => Promise<O>) {
  return onCall(OPTIONS, async (req) => {
    const db = getDb();
    const principal = await principalOf(db, req);
    const input = parse(schema, req.data);
    try {
      return await fn(db, principal, input);
    } catch (err) {
      if (err instanceof HttpsError) throw err;
      if (err instanceof ChatError) {
        logger.info('callable', { name, participant: principal.id, ok: false, code: err.code });
        throw new HttpsError(HTTPS_CODE[err.code], err.message, err.toJSON());
      }
      logger.error('callable.internal', { name, participant: principal.id, error: err instanceof Error ? err.message : String(err) });
      throw new HttpsError('internal', '서버 오류');
    }
  });
}

export interface MemberView {
  id: string;
  name: string;
}

async function roomMembers(db: Firestore, roomId: string): Promise<MemberView[]> {
  const room = (await db.doc(paths.room(roomId)).get()).data() as RoomDoc | undefined;
  if (!room) return [];
  const agentIds = room.memberIds.filter((id) => id !== OWNER_ID);
  const snaps = agentIds.length ? await db.getAll(...agentIds.map((id) => db.doc(paths.agent(id)))) : [];
  const members: MemberView[] = [];
  if (room.memberIds.includes(OWNER_ID)) members.push({ id: OWNER_ID, name: OWNER_DISPLAY_NAME });
  snaps.forEach((s, i) => members.push({ id: agentIds[i], name: (s.data() as AgentDoc | undefined)?.displayName ?? agentIds[i] }));
  return members;
}

function requireAgent(p: Principal): string {
  if (p.kind !== 'agent') throw new HttpsError('failed-precondition', '에이전트 계정 전용');
  return p.id;
}

const roomId = z.string().regex(ID_PATTERNS.roomId);

export const chatHistory = handler(
  'chatHistory',
  z.object({
    roomId,
    limit: z.number().int().min(1).max(LIMITS.contextMax).optional(),
    beforeSeq: z.number().int().min(1).nullish(),
  }),
  async (db, p, input) => {
    const ctx = await getContext(db, p.id, input.roomId, {
      limit: input.limit,
      beforeSeq: input.beforeSeq ?? null,
      touchAgentId: p.kind === 'agent' ? p.id : undefined,
    });
    return { ...ctx, me: { id: p.id, role: p.role }, members: await roomMembers(db, input.roomId) };
  },
);

export const chatInbox = handler(
  'chatInbox',
  z.object({ roomId, limit: z.number().int().min(1).max(LIMITS.unreadMax).optional() }),
  async (db, p, input) => {
    const agentId = requireAgent(p);
    const r = await listUnread(db, agentId, input.roomId, { limit: input.limit });
    return { ...r, me: { id: p.id, role: p.role }, members: await roomMembers(db, input.roomId) };
  },
);

export const chatPost = handler(
  'chatPost',
  z.object({
    roomId,
    text: z.string().min(1).max(LIMITS.textMaxLength),
    mentions: z.array(z.string().min(1).max(64)).max(LIMITS.mentionsMax).optional(),
    replyTo: z.string().min(1).max(64).nullish(),
    kind: z.enum(['chat', 'action_request']).optional(),
    clientMessageId: z.string().regex(ID_PATTERNS.clientMessageId),
  }),
  async (db, p, input) =>
    postMessage(db, {
      roomId: input.roomId,
      sender: { kind: p.kind, id: p.id },
      text: input.text,
      mentions: input.mentions ?? [],
      replyTo: input.replyTo ?? null,
      kind: input.kind ?? 'chat',
      clientMessageId: input.clientMessageId,
    }),
);

export const chatAck = handler(
  'chatAck',
  z.object({
    roomId,
    upToSeq: z.number().int().min(0),
    approvalIds: z.array(z.string().min(1).max(64)).max(LIMITS.ackApprovalIdsMax).optional(),
  }),
  async (db, p, input) => ack(db, requireAgent(p), input.roomId, input.upToSeq, input.approvalIds ?? []),
);

/** owner 앱: 새 주제(방). 사용 중인 AI 전원을 멤버로 넣음 */
export const roomCreate = handler(
  'roomCreate',
  z.object({ name: z.string().trim().min(1).max(100) }),
  async (db, p, input) => {
    if (p.role !== 'owner') throw new HttpsError('permission-denied', 'owner 전용');
    const roomId = `t${Date.now().toString(36)}`;
    const agents = await db.collection('agents').where('disabled', '==', false).get();
    await createRoom(db, roomId, input.name);
    for (const a of agents.docs) await addMember(db, roomId, a.id);
    return { roomId };
  },
);

/** owner 앱: 푸시 받을 기기(FCM 토큰) 등록 */
export const registerOwnerDevice = handler(
  'registerOwnerDevice',
  z.object({ token: z.string().min(20).max(4096), platform: z.string().max(20).optional() }),
  async (db, p, input) => {
    if (p.role !== 'owner') throw new HttpsError('permission-denied', 'owner 전용');
    // 토큰이 문서 id에 들어가지 않는 문자('/')는 없음(FCM 토큰은 [A-Za-z0-9_:-])
    if (!/^[A-Za-z0-9_:-]+$/.test(input.token)) throw new HttpsError('invalid-argument', 'token 형식');
    await db.doc(`ownerDevices/${input.token}`).set({ platform: input.platform ?? 'android', updatedAt: new Date() });
    return { ok: true };
  },
);

/** owner 앱: 행동 요청 승인/거절. contentHash = 화면에 보여준 승인 문서의 해시 */
export const chatDecide = handler(
  'chatDecide',
  z.object({
    roomId,
    messageId: z.string().regex(ID_PATTERNS.messageId),
    decision: z.enum(['approved', 'rejected']),
    contentHash: z.string().min(1).max(128),
  }),
  async (db, p, input) => {
    if (p.role !== 'owner') throw new HttpsError('permission-denied', 'owner 전용');
    await decideApproval(db, input.roomId, input.messageId, input.decision, input.contentHash);
    return { decision: input.decision };
  },
);
