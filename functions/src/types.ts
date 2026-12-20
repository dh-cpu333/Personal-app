import type { Timestamp } from 'firebase-admin/firestore';

export type ParticipantKind = 'human' | 'agent';
export type MessageKind = 'chat' | 'action_request';
export type AgentRole = 'agent_mcp' | 'agent_web';
export type ApprovalState = 'pending' | 'approved' | 'rejected' | 'consumed';

export interface RoomPolicy {
  /** 에이전트가 자기 개인 메모리를 방에 공유해도 되는지 */
  sharePrivateMemory: boolean;
  /** replyTo 체인 기준 에이전트 연쇄 응답 최대 깊이 */
  maxDepth: number;
  /** 마지막 사람 메시지 이후 허용되는 에이전트 메시지 총수 (depth 우회 방지용 backstop) */
  maxAgentRun: number;
}

/** rooms/{roomId} */
export interface RoomDoc {
  name: string;
  /** 다음에 발급할 seq. 첫 메시지는 1 */
  nextSeq: number;
  policy: RoomPolicy;
  /** 방 참여자 id (owner 포함). 권한 판단의 단일 기준 */
  memberIds: string[];
  /** 마지막 사람 메시지 이후 연속된 에이전트 메시지 수 */
  agentRun: number;
  lastMessageId: string | null;
  lastDepth: number;
  lastMessageAt: Timestamp | null;
  createdAt: Timestamp;
  /** 지금까지 정한 것 (owner가 앱에서 고침). AI는 맥락 읽을 때 함께 받음 */
  summary?: string;
  summaryUpdatedAt?: Timestamp | null;
}

/** rooms/{roomId}/messages/{messageId} — 생성 후 불변 */
export interface MessageDoc {
  seq: number;
  from: string;
  /** 게시 시점의 표시 이름 스냅샷 (agent_web이 agents 문서 없이 이름을 보여주도록) */
  fromName: string;
  fromKind: ParticipantKind;
  text: string;
  mentions: string[];
  replyTo: string | null;
  depth: number;
  kind: MessageKind;
  clientMessageId: string | null;
  createdAt: Timestamp;
}

/** rooms/{roomId}/approvals/{messageId} */
export interface ApprovalDoc {
  roomId: string;
  messageId: string;
  seq: number;
  requestedBy: string;
  /** 승인 화면에 그대로 보여줄 요청 원문 */
  requestText: string;
  contentHash: string;
  state: ApprovalState;
  /** 결정 결과. consumed 이후에도 남김 */
  decision: 'approved' | 'rejected' | null;
  createdAt: Timestamp;
  decidedAt: Timestamp | null;
  consumedAt: Timestamp | null;
}

/** agents/{agentId} — 공개 프로필 + rate limit 상태 (토큰 해시는 agentSecrets로 분리) */
export interface AgentDoc {
  displayName: string;
  role: AgentRole;
  disabled: boolean;
  maxPostsPerHour: number;
  postsThisHour: number;
  rateWindowStart: Timestamp | null;
  createdAt: Timestamp;
}

/** agentSecrets/{agentId} — 클라이언트 접근 불가 */
export interface AgentSecretDoc {
  tokenHash: string | null;
  tokenIssuedAt: Timestamp | null;
  /** 읽기 전용 확인 키(unreadCheck) 해시. 게시 권한 없음 */
  checkKeyHash?: string | null;
}

/** agents/{agentId}/rooms/{roomId} */
export interface AgentRoomDoc {
  cursorSeq: number;
  lastPolledAt: Timestamp | null;
}

/** idempotency/{senderId}_{clientMessageId} — TTL(expireAt) 7일 */
export interface IdempotencyDoc {
  senderId: string;
  roomId: string;
  messageId: string;
  seq: number;
  depth: number;
  /** 같은 id로 다른 내용을 보내는 실수를 잡기 위한 해시 */
  payloadHash: string;
  createdAt: Timestamp;
  expireAt: Timestamp;
}

export interface Sender {
  kind: ParticipantKind;
  id: string;
}
