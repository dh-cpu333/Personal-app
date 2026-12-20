export type ChatErrorCode =
  | 'NOT_FOUND'
  | 'FORBIDDEN'
  | 'INVALID_ARGUMENT'
  | 'DEPTH_LIMIT'
  | 'AGENT_RUN_LIMIT'
  | 'RATE_LIMIT'
  | 'IDEMPOTENCY_CONFLICT'
  | 'FAILED_PRECONDITION'
  | 'DEADLINE_EXCEEDED';

export class ChatError extends Error {
  constructor(
    readonly code: ChatErrorCode,
    message: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'ChatError';
  }

  toJSON() {
    return { code: this.code, message: this.message, ...this.details };
  }
}
