import { Timestamp, type DocumentSnapshot, type Firestore } from 'firebase-admin/firestore';
import { ID_PATTERNS, LIMITS, OWNER_DISPLAY_NAME } from '../config';
import { ChatError } from '../errors';
import { paths } from '../firestore';
import type {
  AgentDoc,
  ApprovalDoc,
  IdempotencyDoc,
  MessageDoc,
  MessageKind,
  RoomDoc,
  Sender,
} from '../types';
import { approvalContentHash, payloadHash } from '../util/hash';

export interface PostInput {
  roomId: string;
  sender: Sender;
  text: string;
  mentions?: string[];
  replyTo?: string | null;
  kind?: MessageKind;
  clientMessageId?: string | null;
  /** 테스트용 시계 주입 */
  nowMs?: number;
}

export interface PostResult {
  messageId: string;
  seq: number;
  depth: number;
  duplicate: boolean;
  approvalPending: boolean;
}

/**
 * 방에 메시지 1건 게시. 하나의 트랜잭션에서:
 *  - 멱등성 확인 (같은 sender+clientMessageId → 기존 결과 반환)
 *  - seq 발급 (room.nextSeq)
 *  - depth 계산 (replyTo 체인, 없으면 방의 마지막 메시지에 대한 응답으로 간주)
 *  - 에이전트 연속 게시 수(agentRun) · 시간당 게시 상한 검사
 *  - action_request면 approvals/{messageId} pending 생성
 */
export async function postMessage(db: Firestore, input: PostInput): Promise<PostResult> {
  const { roomId, sender } = input;
  const kind: MessageKind = input.kind ?? 'chat';
  const replyTo = input.replyTo ?? null;
  const clientMessageId = input.clientMessageId ?? null;
  const text = input.text;

  validateIds(roomId, replyTo, clientMessageId);
  if (typeof text !== 'string' || text.trim().length === 0) {
    throw new ChatError('INVALID_ARGUMENT', 'text must not be empty');
  }
  if (text.length > LIMITS.textMaxLength) {
    throw new ChatError('INVALID_ARGUMENT', `text exceeds ${LIMITS.textMaxLength} characters`);
  }
  if (kind === 'action_request' && sender.kind !== 'agent') {
    throw new ChatError('INVALID_ARGUMENT', 'only agents can create action_request messages');
  }
  const mentions = [...new Set((input.mentions ?? []).map((m) => m.trim()).filter(Boolean))].filter(
    (m) => m !== sender.id,
  );
  if (mentions.length > LIMITS.mentionsMax) {
    throw new ChatError('INVALID_ARGUMENT', `at most ${LIMITS.mentionsMax} mentions`);
  }

  const roomRef = db.doc(paths.room(roomId));
  const agentRef = sender.kind === 'agent' ? db.doc(paths.agent(sender.id)) : null;
  const idemRef = clientMessageId ? db.doc(paths.idempotency(sender.id, clientMessageId)) : null;
  const replyRef = replyTo ? db.doc(paths.message(roomId, replyTo)) : null;
  const hash = payloadHash({ roomId, text, mentions, replyTo, kind });

  return db.runTransaction(
    async (tx) => {
      const refs = [roomRef, agentRef, idemRef, replyRef];
      const present = refs.filter((r): r is NonNullable<typeof r> => r !== null);
      const snaps = await tx.getAll(...present);
      const snapOf = (ref: (typeof refs)[number]): DocumentSnapshot | null =>
        ref ? snaps[present.indexOf(ref)] : null;

      const roomSnap = snapOf(roomRef)!;
      if (!roomSnap.exists) throw new ChatError('NOT_FOUND', `room '${roomId}' not found`);
      const room = roomSnap.data() as RoomDoc;
      if (!room.memberIds.includes(sender.id)) {
        throw new ChatError('FORBIDDEN', `'${sender.id}' is not a member of room '${roomId}'`);
      }

      // 1) 멱등성: 한도 검사보다 먼저 — 이미 받아들인 메시지의 재전송은 항상 성공해야 함
      const idemSnap = snapOf(idemRef);
      if (idemSnap?.exists) {
        const idem = idemSnap.data() as IdempotencyDoc;
        if (idem.roomId !== roomId || idem.payloadHash !== hash) {
          throw new ChatError(
            'IDEMPOTENCY_CONFLICT',
            'client_message_id was already used for a different message; generate a new unique id',
            { existing_message_id: idem.messageId },
          );
        }
        return {
          messageId: idem.messageId,
          seq: idem.seq,
          depth: idem.depth,
          duplicate: true,
          approvalPending: false,
        };
      }

      // 2) 보낸이 상태
      let agent: AgentDoc | null = null;
      if (agentRef) {
        const agentSnap = snapOf(agentRef)!;
        if (!agentSnap.exists) throw new ChatError('FORBIDDEN', `agent '${sender.id}' not registered`);
        agent = agentSnap.data() as AgentDoc;
        if (agent.disabled) throw new ChatError('FORBIDDEN', `agent '${sender.id}' is disabled`);
      }

      // 3) 멘션은 방 참여자만
      const unknown = mentions.filter((m) => !room.memberIds.includes(m));
      if (unknown.length > 0) {
        throw new ChatError('INVALID_ARGUMENT', `unknown mentions: ${unknown.join(', ')}`, {
          room_members: room.memberIds,
        });
      }

      // 4) depth / agentRun
      const replySnap = snapOf(replyRef);
      if (replyRef && !replySnap?.exists) {
        throw new ChatError('INVALID_ARGUMENT', `reply_to message '${replyTo}' not found in room`);
      }
      const policy = room.policy;
      let depth = 0;
      let agentRun = 0;
      if (sender.kind === 'agent') {
        const parentDepth = replySnap ? (replySnap.data() as MessageDoc).depth : room.lastMessageId ? room.lastDepth : 0;
        depth = parentDepth + 1;
        if (depth > policy.maxDepth) {
          throw new ChatError(
            'DEPTH_LIMIT',
            `reply depth ${depth} exceeds room maxDepth ${policy.maxDepth}; wait until a human speaks`,
            { depth, max_depth: policy.maxDepth },
          );
        }
        agentRun = room.agentRun + 1;
        if (agentRun > policy.maxAgentRun) {
          throw new ChatError(
            'AGENT_RUN_LIMIT',
            `${room.agentRun} agent messages since the last human message (limit ${policy.maxAgentRun}); wait until a human speaks`,
            { agent_run: room.agentRun, max_agent_run: policy.maxAgentRun },
          );
        }
      }

      // 5) 시간당 게시 상한 (고정 1시간 창)
      const nowMs = input.nowMs ?? Date.now();
      const now = Timestamp.fromMillis(nowMs);
      let postsThisHour = 0;
      let rateWindowStart = now;
      if (agent) {
        const windowStartMs = agent.rateWindowStart?.toMillis();
        if (windowStartMs !== undefined && nowMs - windowStartMs < LIMITS.rateWindowMs) {
          postsThisHour = agent.postsThisHour;
          rateWindowStart = agent.rateWindowStart!;
        }
        if (postsThisHour + 1 > agent.maxPostsPerHour) {
          const retryAfterSec = Math.ceil((rateWindowStart.toMillis() + LIMITS.rateWindowMs - nowMs) / 1000);
          throw new ChatError('RATE_LIMIT', `hourly post limit ${agent.maxPostsPerHour} reached`, {
            retry_after_seconds: retryAfterSec,
          });
        }
      }

      // 6) 쓰기
      const seq = room.nextSeq;
      const msgRef = roomRef.collection('messages').doc();
      const message: MessageDoc = {
        seq,
        from: sender.id,
        fromName: agent ? agent.displayName : OWNER_DISPLAY_NAME,
        fromKind: sender.kind,
        text,
        mentions,
        replyTo,
        depth,
        kind,
        clientMessageId,
        createdAt: now,
      };
      tx.create(msgRef, message);
      tx.update(roomRef, {
        nextSeq: seq + 1,
        agentRun,
        lastMessageId: msgRef.id,
        lastDepth: depth,
        lastMessageAt: now,
      });
      if (agentRef) {
        tx.update(agentRef, { postsThisHour: postsThisHour + 1, rateWindowStart });
      }
      if (idemRef) {
        const idem: IdempotencyDoc = {
          senderId: sender.id,
          roomId,
          messageId: msgRef.id,
          seq,
          depth,
          payloadHash: hash,
          createdAt: now,
          expireAt: Timestamp.fromMillis(nowMs + LIMITS.idempotencyTtlMs),
        };
        tx.create(idemRef, idem);
      }
      if (kind === 'action_request') {
        const approval: ApprovalDoc = {
          roomId,
          messageId: msgRef.id,
          seq,
          requestedBy: sender.id,
          requestText: text,
          contentHash: approvalContentHash(roomId, msgRef.id, sender.id, text),
          state: 'pending',
          decision: null,
          createdAt: now,
          decidedAt: null,
          consumedAt: null,
        };
        tx.create(db.doc(paths.approval(roomId, msgRef.id)), approval);
      }

      return { messageId: msgRef.id, seq, depth, duplicate: false, approvalPending: kind === 'action_request' };
    },
    { maxAttempts: 10 },
  );
}

function validateIds(roomId: string, replyTo: string | null, clientMessageId: string | null) {
  if (!ID_PATTERNS.roomId.test(roomId)) throw new ChatError('INVALID_ARGUMENT', 'invalid room id');
  if (replyTo !== null && !ID_PATTERNS.messageId.test(replyTo)) {
    throw new ChatError('INVALID_ARGUMENT', 'invalid reply_to id');
  }
  if (clientMessageId !== null && !ID_PATTERNS.clientMessageId.test(clientMessageId)) {
    throw new ChatError('INVALID_ARGUMENT', 'client_message_id must match [A-Za-z0-9_-]{8,64}');
  }
}
