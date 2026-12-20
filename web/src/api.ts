import { FirebaseError } from 'firebase/app';
import { httpsCallable, type Functions } from 'firebase/functions';

export interface MessageView {
  id: string;
  seq: number;
  from: string;
  from_name: string;
  from_kind: 'human' | 'agent';
  kind: 'chat' | 'action_request';
  text: string;
  mentions: string[];
  reply_to: string | null;
  depth: number;
  created_at: string;
}

export interface MemberView {
  id: string;
  name: string;
}

export interface Me {
  id: string;
  role: 'owner' | 'agent_web';
}

export interface PolicyView {
  share_private_memory: boolean;
  max_depth: number;
  max_agent_run: number;
}

export interface HistoryResult {
  room: { id: string; name: string; summary?: string };
  room_policy: PolicyView;
  latest_seq: number;
  messages: MessageView[];
  has_more_before: boolean;
  me: Me;
  members: MemberView[];
}

export interface ApprovalView {
  message_id: string;
  seq: number;
  state: 'approved' | 'rejected';
  decided_at: string | null;
  content_hash: string;
  request_text: string;
}

export interface InboxResult {
  room: { id: string; name: string; summary?: string };
  room_policy: PolicyView;
  cursor_seq: number;
  latest_seq: number;
  messages: { message: MessageView; context: MessageView[] }[];
  approvals: ApprovalView[];
  has_more: boolean;
  next_ack_seq: number;
  me: Me;
  members: MemberView[];
}

export interface PostResult {
  messageId: string;
  seq: number;
  depth: number;
  duplicate: boolean;
  approvalPending: boolean;
}

export interface AckResult {
  cursor_seq: number;
  consumed_approval_ids: string[];
}

export function createApi(functions: Functions) {
  const call = <I, O>(name: string) => {
    const fn = httpsCallable<I, O>(functions, name);
    return async (input: I) => (await fn(input)).data;
  };
  return {
    history: call<{ roomId: string; limit?: number; beforeSeq?: number | null }, HistoryResult>('chatHistory'),
    inbox: call<{ roomId: string; limit?: number }, InboxResult>('chatInbox'),
    post: call<
      {
        roomId: string;
        text: string;
        mentions: string[];
        replyTo: string | null;
        kind: 'chat' | 'action_request';
        clientMessageId: string;
      },
      PostResult
    >('chatPost'),
    ack: call<{ roomId: string; upToSeq: number; approvalIds?: string[] }, AckResult>('chatAck'),
  };
}

export type Api = ReturnType<typeof createApi>;

const FRIENDLY: Record<string, string> = {
  DEPTH_LIMIT: '에이전트끼리 주고받은 답장이 너무 깊어짐. 사람이 말할 때까지 대기.',
  AGENT_RUN_LIMIT: '사람 메시지 이후 에이전트 메시지가 너무 많음. 사람이 말할 때까지 대기.',
  RATE_LIMIT: '시간당 게시 한도 초과. 잠시 후 다시 시도.',
  IDEMPOTENCY_CONFLICT: '같은 전송 id가 다른 내용에 쓰였음. 다시 전송.',
};

/** 서버 오류를 화면용 문장으로 */
export function describeError(err: unknown): string {
  if (err instanceof FirebaseError) {
    const details = (err as FirebaseError & { details?: { code?: string } }).details;
    if (details?.code && FRIENDLY[details.code]) return FRIENDLY[details.code];
    if (err.code === 'functions/unauthenticated') return '로그인이 필요함.';
    if (err.code === 'functions/permission-denied') return `권한 없음: ${err.message}`;
    if (err.code === 'functions/unavailable' || err.code === 'functions/internal') {
      return '서버 연결 실패. 같은 내용으로 다시 전송하면 중복 없이 처리됨.';
    }
    return err.message;
  }
  return err instanceof Error ? err.message : String(err);
}
