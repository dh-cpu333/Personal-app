import type { RoomPolicy } from './types';

export const REGION = 'asia-northeast3';

/** 사람(나)의 참여자 id. Firebase Auth custom claim role=owner 와 짝 */
export const OWNER_ID = 'owner';
export const OWNER_DISPLAY_NAME = process.env.OWNER_DISPLAY_NAME ?? 'Owner';

export const DEFAULT_POLICY: RoomPolicy = {
  sharePrivateMemory: false,
  maxDepth: 3,
  maxAgentRun: 12,
};

export const LIMITS = {
  textMaxLength: 4000,
  mentionsMax: 10,
  defaultMaxPostsPerHour: 30,
  unreadDefault: 20,
  unreadMax: 50,
  contextBefore: 3,
  contextDefault: 20,
  contextMax: 50,
  approvalsMax: 20,
  ackApprovalIdsMax: 50,
  idempotencyTtlMs: 7 * 24 * 60 * 60 * 1000,
  rateWindowMs: 60 * 60 * 1000,
  /** MCP 응답 45초 제한보다 여유 있게 */
  toolDeadlineMs: 40_000,
} as const;

export const ID_PATTERNS = {
  /** 에이전트 id: '_' 금지 (idempotency 키 구분자) */
  agentId: /^[a-z0-9][a-z0-9-]{1,31}$/,
  roomId: /^[A-Za-z0-9_-]{1,64}$/,
  messageId: /^[A-Za-z0-9]{1,64}$/,
  clientMessageId: /^[A-Za-z0-9_-]{8,64}$/,
} as const;
