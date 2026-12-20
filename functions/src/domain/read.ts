import { FieldValue, Timestamp, type Firestore } from 'firebase-admin/firestore';
import { ID_PATTERNS, LIMITS } from '../config';
import { ChatError } from '../errors';
import { paths } from '../firestore';
import type { AgentRoomDoc, ApprovalDoc, MessageDoc, RoomDoc, RoomPolicy } from '../types';

/** 에이전트에게 노출하는 메시지 형태 (clientMessageId 등 내부 필드 제외) */
export interface MessageView {
  id: string;
  seq: number;
  from: string;
  from_name: string;
  from_kind: MessageDoc['fromKind'];
  kind: MessageDoc['kind'];
  text: string;
  mentions: string[];
  reply_to: string | null;
  depth: number;
  created_at: string;
}

export interface PolicyView {
  share_private_memory: boolean;
  max_depth: number;
  max_agent_run: number;
}

export function toMessageView(id: string, m: MessageDoc): MessageView {
  return {
    id,
    seq: m.seq,
    from: m.from,
    from_name: m.fromName,
    from_kind: m.fromKind,
    kind: m.kind,
    text: m.text,
    mentions: m.mentions,
    reply_to: m.replyTo,
    depth: m.depth,
    created_at: m.createdAt.toDate().toISOString(),
  };
}

export function toPolicyView(p: RoomPolicy): PolicyView {
  return {
    share_private_memory: p.sharePrivateMemory,
    max_depth: p.maxDepth,
    max_agent_run: p.maxAgentRun,
  };
}

export async function loadRoomForMember(db: Firestore, roomId: string, participantId: string): Promise<RoomDoc> {
  if (!ID_PATTERNS.roomId.test(roomId)) throw new ChatError('INVALID_ARGUMENT', 'invalid room id');
  const snap = await db.doc(paths.room(roomId)).get();
  if (!snap.exists) throw new ChatError('NOT_FOUND', `room '${roomId}' not found`);
  const room = snap.data() as RoomDoc;
  if (!room.memberIds.includes(participantId)) {
    throw new ChatError('FORBIDDEN', `'${participantId}' is not a member of room '${roomId}'`);
  }
  return room;
}

async function touchPolled(db: Firestore, agentId: string, roomId: string) {
  await db.doc(paths.agentRoom(agentId, roomId)).set({ lastPolledAt: FieldValue.serverTimestamp() }, { merge: true });
}

// ───────────────────────── list_unread ─────────────────────────

export interface UnreadItem {
  message: MessageView;
  /** 바로 앞 메시지 최대 3개 (seq 오름차순) */
  context: MessageView[];
}

export interface ApprovalView {
  message_id: string;
  seq: number;
  state: 'approved' | 'rejected';
  decided_at: string | null;
  content_hash: string;
  request_text: string;
}

export interface ListUnreadResult {
  room: { id: string; name: string; summary: string };
  room_policy: PolicyView;
  cursor_seq: number;
  latest_seq: number;
  messages: UnreadItem[];
  approvals: ApprovalView[];
  has_more: boolean;
  /** 이 값으로 ack 하면 이번에 본 범위까지 커서가 이동 */
  next_ack_seq: number;
}

export async function listUnread(
  db: Firestore,
  agentId: string,
  roomId: string,
  opts: { limit?: number } = {},
): Promise<ListUnreadResult> {
  const limit = clamp(opts.limit ?? LIMITS.unreadDefault, 1, LIMITS.unreadMax);

  // room을 먼저 읽어 latestSeq를 고정한다. seq 발급과 메시지 쓰기가 한 트랜잭션이므로
  // latestSeq 이하의 메시지는 이 시점에 모두 커밋돼 있다 → 이후 쿼리에서 누락 없음.
  const room = await loadRoomForMember(db, roomId, agentId);
  const latestSeq = room.nextSeq - 1;
  const cursorSnap = await db.doc(paths.agentRoom(agentId, roomId)).get();
  const cursorSeq = cursorSnap.exists ? ((cursorSnap.data() as AgentRoomDoc).cursorSeq ?? 0) : 0;

  const messagesCol = db.collection(paths.messages(roomId));
  const mentionSnap = await messagesCol
    .where('mentions', 'array-contains', agentId)
    .where('seq', '>', cursorSeq)
    .where('seq', '<=', latestSeq)
    .orderBy('seq', 'asc')
    .limit(limit + 1)
    .get();

  const hasMore = mentionSnap.size > limit;
  const mentionDocs = mentionSnap.docs.slice(0, limit);

  // 맥락: 각 멘션 직전 3개 seq를 모아 in 쿼리(30개 단위)로 한 번에 읽음
  const wanted = new Set<number>();
  for (const d of mentionDocs) {
    const s = (d.data() as MessageDoc).seq;
    for (let k = Math.max(1, s - LIMITS.contextBefore); k < s; k++) wanted.add(k);
  }
  const bySeq = new Map<number, MessageView>();
  const wantedList = [...wanted];
  const chunks: number[][] = [];
  for (let i = 0; i < wantedList.length; i += 30) chunks.push(wantedList.slice(i, i + 30));
  const ctxSnaps = await Promise.all(chunks.map((c) => messagesCol.where('seq', 'in', c).get()));
  for (const snap of ctxSnaps) {
    for (const d of snap.docs) {
      const m = d.data() as MessageDoc;
      bySeq.set(m.seq, toMessageView(d.id, m));
    }
  }

  const items: UnreadItem[] = mentionDocs.map((d) => {
    const m = d.data() as MessageDoc;
    const context: MessageView[] = [];
    for (let k = Math.max(1, m.seq - LIMITS.contextBefore); k < m.seq; k++) {
      const v = bySeq.get(k);
      if (v) context.push(v);
    }
    return { message: toMessageView(d.id, m), context };
  });

  const approvalSnap = await db
    .collection(paths.approvals(roomId))
    .where('requestedBy', '==', agentId)
    .where('state', 'in', ['approved', 'rejected'])
    .orderBy('decidedAt', 'asc')
    .limit(LIMITS.approvalsMax)
    .get();
  const approvals: ApprovalView[] = approvalSnap.docs.map((d) => {
    const a = d.data() as ApprovalDoc;
    return {
      message_id: a.messageId,
      seq: a.seq,
      state: a.state as 'approved' | 'rejected',
      decided_at: a.decidedAt ? a.decidedAt.toDate().toISOString() : null,
      content_hash: a.contentHash,
      request_text: a.requestText,
    };
  });

  await touchPolled(db, agentId, roomId);

  const nextAckSeq = hasMore ? (mentionDocs[mentionDocs.length - 1].data() as MessageDoc).seq : Math.max(cursorSeq, latestSeq);

  return {
    // 정한 것은 할 일이 있을 때만 (자주 들여다보는 빈 확인마다 ~1천 토큰 아끼기). 맥락이 더 필요하면 get_context에도 있음
    room: { id: roomId, name: room.name, summary: items.length || approvals.length ? (room.summary ?? '') : '' },
    room_policy: toPolicyView(room.policy),
    cursor_seq: cursorSeq,
    latest_seq: latestSeq,
    messages: items,
    approvals,
    has_more: hasMore,
    next_ack_seq: nextAckSeq,
  };
}

// ───────────────────────── get_context ─────────────────────────

export interface GetContextResult {
  room: { id: string; name: string; summary: string };
  room_policy: PolicyView;
  latest_seq: number;
  messages: MessageView[];
  /** 더 오래된 메시지가 있으면 before_seq = messages[0].seq 로 다시 호출 */
  has_more_before: boolean;
}

export async function getContext(
  db: Firestore,
  participantId: string,
  roomId: string,
  opts: { limit?: number; beforeSeq?: number | null; touchAgentId?: string } = {},
): Promise<GetContextResult> {
  const limit = clamp(opts.limit ?? LIMITS.contextDefault, 1, LIMITS.contextMax);
  const room = await loadRoomForMember(db, roomId, participantId);

  let q = db.collection(paths.messages(roomId)).orderBy('seq', 'desc');
  if (opts.beforeSeq != null) q = q.where('seq', '<', opts.beforeSeq);
  const snap = await q.limit(limit).get();
  const messages = snap.docs.map((d) => toMessageView(d.id, d.data() as MessageDoc)).reverse();

  if (opts.touchAgentId) await touchPolled(db, opts.touchAgentId, roomId);

  return {
    room: { id: roomId, name: room.name, summary: room.summary ?? '' },
    room_policy: toPolicyView(room.policy),
    latest_seq: room.nextSeq - 1,
    messages,
    has_more_before: messages.length > 0 && messages[0].seq > 1,
  };
}

// ───────────────────────── ack ─────────────────────────

export interface AckResult {
  cursor_seq: number;
  consumed_approval_ids: string[];
  ignored_approval_ids: { id: string; reason: string }[];
}

/**
 * 커서를 up_to_seq까지 이동(단조 증가, latest_seq로 상한).
 * approval_ids: list_unread로 받은 결정(approved/rejected)을 소비 처리 → 다시 반환되지 않음.
 */
export async function ack(
  db: Firestore,
  agentId: string,
  roomId: string,
  upToSeq: number,
  approvalIds: string[] = [],
): Promise<AckResult> {
  if (!Number.isInteger(upToSeq) || upToSeq < 0) {
    throw new ChatError('INVALID_ARGUMENT', 'up_to_seq must be a non-negative integer');
  }
  const ids = [...new Set(approvalIds)];
  if (ids.length > LIMITS.ackApprovalIdsMax) {
    throw new ChatError('INVALID_ARGUMENT', `at most ${LIMITS.ackApprovalIdsMax} approval_ids`);
  }
  for (const id of ids) {
    if (!ID_PATTERNS.messageId.test(id)) throw new ChatError('INVALID_ARGUMENT', `invalid approval id '${id}'`);
  }
  if (!ID_PATTERNS.roomId.test(roomId)) throw new ChatError('INVALID_ARGUMENT', 'invalid room id');

  const roomRef = db.doc(paths.room(roomId));
  const cursorRef = db.doc(paths.agentRoom(agentId, roomId));
  const approvalRefs = ids.map((id) => db.doc(paths.approval(roomId, id)));

  return db.runTransaction(async (tx) => {
    const [roomSnap, cursorSnap, ...approvalSnaps] = await tx.getAll(roomRef, cursorRef, ...approvalRefs);
    if (!roomSnap.exists) throw new ChatError('NOT_FOUND', `room '${roomId}' not found`);
    const room = roomSnap.data() as RoomDoc;
    if (!room.memberIds.includes(agentId)) {
      throw new ChatError('FORBIDDEN', `'${agentId}' is not a member of room '${roomId}'`);
    }
    const current = cursorSnap.exists ? ((cursorSnap.data() as AgentRoomDoc).cursorSeq ?? 0) : 0;
    const latestSeq = room.nextSeq - 1;
    const next = Math.max(current, Math.min(upToSeq, latestSeq));
    if (next !== current || !cursorSnap.exists) {
      tx.set(cursorRef, { cursorSeq: next }, { merge: true });
    }

    const consumed: string[] = [];
    const ignored: { id: string; reason: string }[] = [];
    const now = Timestamp.now();
    approvalSnaps.forEach((snap, i) => {
      const id = ids[i];
      const a = snap.exists ? (snap.data() as ApprovalDoc) : null;
      // 다른 에이전트의 승인은 존재 여부도 드러내지 않음
      if (!a || a.requestedBy !== agentId) {
        ignored.push({ id, reason: 'not_found' });
      } else if (a.state === 'consumed') {
        ignored.push({ id, reason: 'already_consumed' });
      } else if (a.state === 'pending') {
        ignored.push({ id, reason: 'still_pending' });
      } else {
        tx.update(snap.ref, { state: 'consumed', consumedAt: now });
        consumed.push(id);
      }
    });

    return { cursor_seq: next, consumed_approval_ids: consumed, ignored_approval_ids: ignored };
  });
}

function clamp(n: number, lo: number, hi: number) {
  if (!Number.isFinite(n)) return lo;
  return Math.min(hi, Math.max(lo, Math.trunc(n)));
}

// ───────────────────────── update_summary ─────────────────────────

/**
 * 방의 "정한 것"을 바꿈 (owner가 시켰을 때만 쓰라고 도구 설명에 명시).
 * 덮어쓰기 전 내용은 rooms/{id}/summaryHistory에 남겨서 언제든 되돌릴 수 있음.
 */
export async function updateSummary(db: Firestore, participantId: string, roomId: string, summary: string) {
  const room = await loadRoomForMember(db, roomId, participantId);
  const roomRef = db.doc(paths.room(roomId));
  const batch = db.batch();
  batch.create(roomRef.collection('summaryHistory').doc(), {
    summary: room.summary ?? '',
    replacedBy: participantId,
    replacedAt: FieldValue.serverTimestamp(),
  });
  batch.update(roomRef, { summary, summaryUpdatedAt: FieldValue.serverTimestamp(), summaryUpdatedBy: participantId });
  await batch.commit();
  return { room: roomId, length: summary.length, previous_length: (room.summary ?? '').length };
}
