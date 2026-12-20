import { collection, doc, limit as qLimit, onSnapshot, orderBy, query, type Timestamp } from 'firebase/firestore';
import React, { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { db, OWNER_ID } from './firebase';

export interface Message {
  id: string;
  seq: number;
  from: string;
  fromName: string;
  fromKind: 'human' | 'agent';
  text: string;
  mentions: string[];
  replyTo: string | null;
  kind: 'chat' | 'action_request';
  createdAt: number | null;
}
export interface Approval {
  messageId: string;
  requestedBy: string;
  requestText: string;
  contentHash: string;
  state: 'pending' | 'approved' | 'rejected' | 'consumed';
  decision: 'approved' | 'rejected' | null;
}
export interface Agent {
  id: string;
  displayName: string;
  role: 'agent_mcp' | 'agent_web';
  disabled: boolean;
  maxPostsPerHour: number;
  postsThisHour: number;
  rateWindowStart: number | null;
  cursorSeq: number;
  lastPolledAt: number | null;
  /** PC에서 도는 실행기(duet-watch)가 적는 상태. Duet만 있음 */
  runner?: { state: 'running' | 'ok' | 'limit' | 'error'; note: string; updatedAt: number; day: string; runsToday: number };
}
export interface Room {
  name: string;
  memberIds: string[];
  nextSeq: number;
  policy: { sharePrivateMemory: boolean; maxDepth: number; maxAgentRun: number };
  /** 지금까지 정한 것 */
  summary?: string;
  summaryUpdatedAt?: Timestamp | null;
  /** owner 또는 에이전트 id (update_summary) */
  summaryUpdatedBy?: string;
  lastMessageAt?: Timestamp | null;
}

/** 지금 보고 있는 주제(방). 탭 레이아웃이 들고, 채팅 화면의 목록에서 바꿈 */
export const RoomSwitchCtx = createContext<{ roomId: string; setRoomId: (id: string) => void }>({ roomId: 'main', setRoomId: () => {} });
export const useRoomSwitch = () => useContext(RoomSwitchCtx);

interface RoomState {
  roomId: string;
  room: Room | null;
  /** seq 내림차순 */
  messages: Message[];
  approvals: Map<string, Approval>;
  /** 방 멤버인 에이전트만 */
  agents: Agent[];
  hasMore: boolean;
  loadMore: () => void;
  error: string | null;
}

const RoomCtx = createContext<RoomState | null>(null);
const PAGE = 60;
const ms = (t: Timestamp | null | undefined) => (t ? t.toMillis() : null);

/** 채팅·AI 현황 두 탭이 같은 실시간 구독을 나눠 씀 (탭마다 따로 구독하면 읽기 2배) */
export function RoomProvider({ roomId, children }: { roomId: string; children: ReactNode }) {
  const [room, setRoom] = useState<Room | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [approvals, setApprovals] = useState(new Map<string, Approval>());
  const [profiles, setProfiles] = useState(new Map<string, Omit<Agent, 'cursorSeq' | 'lastPolledAt'>>());
  const [cursors, setCursors] = useState(new Map<string, { cursorSeq: number; lastPolledAt: number | null }>());
  const [limit, setLimit] = useState(PAGE);
  const [error, setError] = useState<string | null>(null);
  const onErr = (e: Error) => setError(e.message);

  useEffect(() => onSnapshot(doc(db, 'rooms', roomId), (s) => setRoom((s.data() as Room) ?? null), onErr), []);

  useEffect(
    () =>
      onSnapshot(
        query(collection(db, 'rooms', roomId, 'messages'), orderBy('seq', 'desc'), qLimit(limit)),
        (s) => setMessages(s.docs.map((d) => ({ ...(d.data() as Omit<Message, 'id' | 'createdAt'>), id: d.id, createdAt: ms(d.get('createdAt')) }))),
        onErr,
      ),
    [limit],
  );

  // ponytail: 승인 문서 전체 구독. 수백 건 넘으면 state 필터 + 최근 N건으로
  useEffect(
    () =>
      onSnapshot(
        collection(db, 'rooms', roomId, 'approvals'),
        (s) => setApprovals(new Map(s.docs.map((d) => [d.id, d.data() as Approval]))),
        onErr,
      ),
    [],
  );

  useEffect(
    () =>
      onSnapshot(
        collection(db, 'agents'),
        (s) =>
          setProfiles(
            new Map(
              s.docs.map((d) => {
                const a = d.data();
                return [d.id, { ...(a as Agent), id: d.id, rateWindowStart: ms(a.rateWindowStart) }];
              }),
            ),
          ),
        onErr,
      ),
    [],
  );

  const agentIds = useMemo(() => (room?.memberIds ?? []).filter((id) => id !== OWNER_ID), [room?.memberIds.join(',')]);
  useEffect(() => {
    const unsubs = agentIds.map((id) =>
      onSnapshot(
        doc(db, 'agents', id, 'rooms', roomId),
        (s) =>
          setCursors((prev) => {
            const next = new Map(prev);
            next.set(id, { cursorSeq: s.get('cursorSeq') ?? 0, lastPolledAt: ms(s.get('lastPolledAt')) });
            return next;
          }),
        onErr,
      ),
    );
    return () => unsubs.forEach((u) => u());
  }, [agentIds]);

  const agents = useMemo(
    () =>
      agentIds.map((id) => ({
        id,
        displayName: id,
        role: 'agent_mcp' as const,
        disabled: false,
        maxPostsPerHour: 0,
        postsThisHour: 0,
        rateWindowStart: null,
        ...profiles.get(id),
        cursorSeq: cursors.get(id)?.cursorSeq ?? 0,
        lastPolledAt: cursors.get(id)?.lastPolledAt ?? null,
      })),
    [agentIds, profiles, cursors],
  );

  const value: RoomState = {
    roomId,
    room,
    messages,
    approvals,
    agents,
    hasMore: messages.length === limit && (messages.at(-1)?.seq ?? 1) > 1,
    loadMore: () => setLimit((l) => l + PAGE),
    error,
  };
  return <RoomCtx.Provider value={value}>{children}</RoomCtx.Provider>;
}

export function useRoom(): RoomState {
  const v = useContext(RoomCtx);
  if (!v) throw new Error('RoomProvider 밖에서 useRoom 호출');
  return v;
}
