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
export { chatAck, chatDecide, chatHistory, chatInbox, chatPost } from './callable';
