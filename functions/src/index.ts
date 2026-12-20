import { onRequest } from 'firebase-functions/v2/https';
import { REGION } from './config';
import { getDb } from './firestore';
import { handleMcpRequest } from './mcp/handler';

/**
 * 원격 MCP 엔드포인트 (AI 출입구).
 * URL: https://<region>-<project>.cloudfunctions.net/mcp
 */
export const mcp = onRequest(
  {
    region: REGION,
    minInstances: 1,
    timeoutSeconds: 45,
    memory: '512MiB',
    concurrency: 80,
    invoker: 'public',
  },
  (req, res) => handleMcpRequest(getDb(), req, res),
);

/** 웹(피클)·앱(owner)용 callable */
export { chatAck, chatDecide, chatHistory, chatInbox, chatPost, registerOwnerDevice, roomCreate } from './callable';

/** AI가 owner 멘션·답장 시 owner 앱 푸시 */
export { notifyOwner } from './push';

/** 로그인 없이 미처리 수만 확인 (웹 에이전트 주기 확인용, 읽기 전용 키) */
export { unreadCheck } from './check';
