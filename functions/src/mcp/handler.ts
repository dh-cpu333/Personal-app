import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { Firestore } from 'firebase-admin/firestore';
import * as logger from 'firebase-functions/logger';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { verifyBearer } from '../auth/bearer';
import type { RoomDoc } from '../types';
import { buildMcpServer, type RoomRef } from './server';

type Req = IncomingMessage & { body?: unknown };

function jsonRpcError(res: ServerResponse, status: number, code: number, message: string, headers: Record<string, string> = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  res.end(JSON.stringify({ jsonrpc: '2.0', error: { code, message }, id: null }));
}

function rpcMethods(body: unknown): string[] {
  const msgs = Array.isArray(body) ? body : [body];
  return msgs
    .map((m) => (m && typeof m === 'object' && 'method' in m ? String((m as { method: unknown }).method) : ''))
    .filter(Boolean);
}

async function listAgentRooms(db: Firestore, agentId: string): Promise<RoomRef[]> {
  const snap = await db.collection('rooms').where('memberIds', 'array-contains', agentId).limit(20).get();
  return snap.docs.map((d) => ({ id: d.id, name: (d.data() as RoomDoc).name }));
}

/**
 * Streamable HTTP, stateless.
 * - 요청마다 인증 → 새 McpServer + transport → JSON 응답 1회 (SSE 스트림 없음)
 * - GET(SSE 구독)/DELETE(세션 종료)는 세션이 없으므로 405
 * - Authorization 헤더는 절대 로그에 남기지 않음
 */
export async function handleMcpRequest(db: Firestore, req: Req, res: ServerResponse): Promise<void> {
  const started = Date.now();
  if (req.method !== 'POST') {
    jsonRpcError(res, 405, -32000, 'Method not allowed: this server is stateless (POST only, no SSE stream).', {
      Allow: 'POST',
    });
    return;
  }

  const principal = await verifyBearer(db, req.headers.authorization);
  if (!principal) {
    jsonRpcError(res, 401, -32001, 'Unauthorized', { 'WWW-Authenticate': 'Bearer realm="ai-groupchat"' });
    logger.info('mcp.http', { status: 401, ms: Date.now() - started });
    return;
  }

  const methods = rpcMethods(req.body);
  const needsRooms = methods.some((m) => m === 'initialize' || m === 'tools/list');
  const rooms = needsRooms ? await listAgentRooms(db, principal.agentId) : null;

  const server = buildMcpServer(db, principal, rooms);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => {
    void transport.close();
    void server.close();
  });

  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
    logger.info('mcp.http', { agentId: principal.agentId, methods, status: res.statusCode, ms: Date.now() - started });
  } catch (err) {
    logger.error('mcp.http.error', {
      agentId: principal.agentId,
      methods,
      error: err instanceof Error ? err.message : String(err),
    });
    if (!res.headersSent) jsonRpcError(res, 500, -32603, 'Internal server error');
  }
}
