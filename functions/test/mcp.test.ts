import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { OWNER_ID } from '../src/config';
import { revokeToken } from '../src/domain/admin';
import { handleMcpRequest } from '../src/mcp/handler';
import { cmid, db, ownerSays, seed, tokenFor } from './helpers';

let http: Server;
let url: string;

beforeAll(async () => {
  // Cloud Functions처럼 JSON 본문을 미리 파싱해서 handler에 넘김
  http = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      (req as typeof req & { body?: unknown }).body = raw ? JSON.parse(raw) : undefined;
      void handleMcpRequest(db(), req, res);
    });
  });
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`;
});

afterAll(() => new Promise<void>((r) => http.close(() => r())));

async function connect(token: string) {
  const client = new Client({ name: 'test', version: '0.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  await client.connect(transport);
  return client;
}

function rpc(token: string | null, body: unknown) {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  return fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
}

const parse = (r: unknown): any => JSON.parse(((r as { content: { text: string }[] }).content)[0].text);

describe('MCP over Streamable HTTP (stateless)', () => {
  let token: string;
  beforeEach(async () => {
    await seed();
    token = await tokenFor('alpha');
  });

  it('토큰 없음·위조·폐기 토큰은 401', async () => {
    const init = { jsonrpc: '2.0', id: 1, method: 'tools/list' };
    expect((await rpc(null, init)).status).toBe(401);
    expect((await rpc(`aic_alpha.${'x'.repeat(43)}`, init)).status).toBe(401);
    expect((await rpc(token.replace('aic_alpha', 'aic_beta'), init)).status).toBe(401);
    await revokeToken(db(), 'alpha');
    const res = await rpc(token, init);
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toMatch(/^Bearer/);
  });

  it('재발급하면 이전 토큰은 무효', async () => {
    const newer = await tokenFor('alpha');
    expect((await rpc(token, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status).toBe(401);
    expect((await rpc(newer, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status).toBe(200);
  });

  it('GET(SSE)은 405', async () => {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}`, Accept: 'text/event-stream' } });
    expect(res.status).toBe(405);
  });

  it('SDK 클라이언트: 도구 5개, instructions에 방 목록', async () => {
    const client = await connect(token);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(['ack', 'get_context', 'list_unread', 'post_message', 'update_summary']);
    expect(client.getInstructions()).toContain('"main" (메인)');
    const roomProp = (tools[0].inputSchema.properties as Record<string, { description?: string }>).room;
    expect(roomProp.description).toContain('"main"');
    await client.close();
  });

  it('SDK 클라이언트: 게시 → 다른 에이전트 list_unread → ack 전체 흐름', async () => {
    const q = await ownerSays('main', '@alpha 요약해줘', ['alpha']);
    const alpha = await connect(token);

    const unread = parse(await alpha.callTool({ name: 'list_unread', arguments: { room: 'main' } }));
    expect(unread.messages[0].message.id).toBe(q.messageId);

    const id = cmid();
    const args = { room: 'main', text: '요약: ...', mentions: ['beta'], reply_to: q.messageId, client_message_id: id };
    const posted = parse(await alpha.callTool({ name: 'post_message', arguments: args }));
    expect(posted).toMatchObject({ seq: 2, depth: 1, duplicate: false });
    const retried = parse(await alpha.callTool({ name: 'post_message', arguments: args }));
    expect(retried).toMatchObject({ message_id: posted.message_id, duplicate: true });

    const acked = parse(await alpha.callTool({ name: 'ack', arguments: { room: 'main', up_to_seq: unread.next_ack_seq } }));
    expect(acked.cursor_seq).toBe(1);

    const beta = await connect(await tokenFor('beta'));
    const bu = parse(await beta.callTool({ name: 'list_unread', arguments: { room: 'main' } }));
    expect(bu.messages[0].message).toMatchObject({ from: 'alpha', from_name: 'ALPHA', reply_to: q.messageId });
    expect(bu.messages[0].context.map((m: { seq: number }) => m.seq)).toEqual([1]);
    await alpha.close();
    await beta.close();
  });

  it('도구 오류는 isError + 코드로 반환 (예: 다른 방 접근)', async () => {
    const client = await connect(token);
    const r = await client.callTool({ name: 'get_context', arguments: { room: 'other' } });
    expect(r.isError).toBe(true);
    expect(parse(r).error.code).toBe('FORBIDDEN');
    await client.close();
  });

  it('세션 없이 HTTP 요청이 각각 독립: initialize / initialized / tools/call', async () => {
    const init = await rpc(token, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'raw', version: '0' } },
    });
    expect(init.status).toBe(200);
    expect(init.headers.get('content-type')).toContain('application/json');
    expect(init.headers.get('mcp-session-id')).toBeNull();
    expect(((await init.json()) as any).result.serverInfo.name).toBe('ai-groupchat');

    const note = await rpc(token, { jsonrpc: '2.0', method: 'notifications/initialized' });
    expect(note.status).toBe(202);

    const call = await rpc(token, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'post_message',
        arguments: { room: 'main', text: 'hi owner', mentions: [OWNER_ID], client_message_id: cmid() },
      },
    });
    expect(call.status).toBe(200);
    const body = (await call.json()) as any;
    expect(body.result.isError).toBeFalsy();
    expect(JSON.parse(body.result.content[0].text).seq).toBe(1);
  });
});
