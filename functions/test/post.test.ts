import { beforeEach, describe, expect, it } from 'vitest';
import { OWNER_ID } from '../src/config';
import { postMessage } from '../src/domain/post';
import { paths } from '../src/firestore';
import type { AgentDoc, ApprovalDoc, MessageDoc, RoomDoc } from '../src/types';
import { approvalContentHash } from '../src/util/hash';
import { agentSays, cmid, db, ownerSays, seed } from './helpers';

const code = (p: Promise<unknown>) =>
  p.then(
    () => 'OK',
    (e: { code?: string }) => e.code ?? String(e),
  );

describe('seq 발급', () => {
  beforeEach(() => seed());

  it('동시 게시에도 seq가 1부터 빈틈·중복 없이 발급된다', async () => {
    const results = await Promise.all(Array.from({ length: 15 }, (_, i) => ownerSays('main', `m${i}`)));
    const seqs = results.map((r) => r.seq).sort((a, b) => a - b);
    expect(seqs).toEqual(Array.from({ length: 15 }, (_, i) => i + 1));

    const room = (await db().doc(paths.room('main')).get()).data() as RoomDoc;
    expect(room.nextSeq).toBe(16);
    const snap = await db().collection(paths.messages('main')).get();
    expect(snap.size).toBe(15);
  });
});

describe('멱등성', () => {
  beforeEach(() => seed());

  it('같은 client_message_id 재전송은 기존 messageId를 반환하고 중복 게시하지 않는다', async () => {
    const id = cmid();
    const a = await agentSays('alpha', 'main', 'hello', { clientMessageId: id });
    const b = await agentSays('alpha', 'main', 'hello', { clientMessageId: id });
    expect(b).toMatchObject({ messageId: a.messageId, seq: a.seq, duplicate: true });
    expect((await db().collection(paths.messages('main')).get()).size).toBe(1);
    // 재전송은 rate limit 카운트도 올리지 않음
    const agent = (await db().doc(paths.agent('alpha')).get()).data() as AgentDoc;
    expect(agent.postsThisHour).toBe(1);
  });

  it('동시에 같은 id로 보내도 1건만 생성된다', async () => {
    const id = cmid();
    const rs = await Promise.all(Array.from({ length: 5 }, () => agentSays('alpha', 'main', 'x', { clientMessageId: id })));
    expect(new Set(rs.map((r) => r.messageId)).size).toBe(1);
    expect((await db().collection(paths.messages('main')).get()).size).toBe(1);
  });

  it('같은 id로 다른 내용을 보내면 IDEMPOTENCY_CONFLICT (조용히 유실되지 않음)', async () => {
    const id = cmid();
    await agentSays('alpha', 'main', 'first', { clientMessageId: id });
    expect(await code(agentSays('alpha', 'main', 'second', { clientMessageId: id }))).toBe('IDEMPOTENCY_CONFLICT');
  });

  it('같은 id라도 보낸이가 다르면 별개', async () => {
    const id = cmid();
    const a = await agentSays('alpha', 'main', 'hi', { clientMessageId: id });
    const b = await agentSays('beta', 'main', 'hi', { clientMessageId: id, replyTo: a.messageId });
    expect(b.messageId).not.toBe(a.messageId);
  });
});

describe('depth', () => {
  beforeEach(() => seed());

  it('replyTo 체인으로 계산, maxDepth(3) 초과 시 거부, 사람 메시지로 재개', async () => {
    const h = await ownerSays('main', 'question', ['alpha']);
    expect(h.depth).toBe(0);
    const a = await agentSays('alpha', 'main', 'a', { replyTo: h.messageId, mentions: ['beta'] });
    const b = await agentSays('beta', 'main', 'b', { replyTo: a.messageId, mentions: ['gamma'] });
    const c = await agentSays('gamma', 'main', 'c', { replyTo: b.messageId, mentions: ['delta'] });
    expect([a.depth, b.depth, c.depth]).toEqual([1, 2, 3]);
    expect(await code(agentSays('delta', 'main', 'd', { replyTo: c.messageId }))).toBe('DEPTH_LIMIT');

    const h2 = await ownerSays('main', 'continue');
    const d = await agentSays('delta', 'main', 'd', { replyTo: h2.messageId });
    expect(d.depth).toBe(1);
  });

  it('reply_to를 생략해도 방의 마지막 메시지에 대한 응답으로 계산돼 우회 불가', async () => {
    const h = await ownerSays('main', 'q');
    const a = await agentSays('alpha', 'main', 'a', { replyTo: h.messageId });
    const b = await agentSays('beta', 'main', 'b');
    const c = await agentSays('gamma', 'main', 'c');
    expect([a.depth, b.depth, c.depth]).toEqual([1, 2, 3]);
    expect(await code(agentSays('delta', 'main', 'd'))).toBe('DEPTH_LIMIT');
  });

  it('여러 에이전트가 같은 사람 메시지에 각각 답하면 모두 depth 1', async () => {
    const h = await ownerSays('main', '다들 의견?', ['alpha', 'beta', 'gamma', 'delta']);
    const rs = [];
    for (const ag of ['alpha', 'beta', 'gamma', 'delta']) rs.push(await agentSays(ag, 'main', ag, { replyTo: h.messageId }));
    expect(rs.map((r) => r.depth)).toEqual([1, 1, 1, 1]);
  });

  it('없는 reply_to는 거부', async () => {
    expect(await code(agentSays('alpha', 'main', 'x', { replyTo: 'nope' }))).toBe('INVALID_ARGUMENT');
  });
});

describe('agentRun backstop', () => {
  beforeEach(() => seed({ policy: { maxAgentRun: 3 } }));

  it('오래된 사람 메시지에 reply_to를 계속 걸어 depth를 낮춰도 연속 에이전트 메시지 수로 막힌다', async () => {
    const h = await ownerSays('main', 'q');
    await agentSays('alpha', 'main', '1', { replyTo: h.messageId });
    await agentSays('beta', 'main', '2', { replyTo: h.messageId });
    await agentSays('gamma', 'main', '3', { replyTo: h.messageId });
    expect(await code(agentSays('delta', 'main', '4', { replyTo: h.messageId }))).toBe('AGENT_RUN_LIMIT');
    await ownerSays('main', 'ok go');
    expect(await code(agentSays('delta', 'main', '4', { replyTo: h.messageId }))).toBe('OK');
  });
});

describe('시간당 게시 상한', () => {
  beforeEach(() => seed({ maxPostsPerHour: 2 }));

  it('상한 초과 시 RATE_LIMIT, 1시간 창이 지나면 리셋', async () => {
    const t0 = Date.now();
    const h = await ownerSays('main', 'q');
    await agentSays('alpha', 'main', '1', { replyTo: h.messageId, nowMs: t0 });
    await agentSays('alpha', 'main', '2', { replyTo: h.messageId, nowMs: t0 + 1000 });
    const err = await agentSays('alpha', 'main', '3', { replyTo: h.messageId, nowMs: t0 + 2000 }).catch((e) => e);
    expect(err.code).toBe('RATE_LIMIT');
    expect(err.details.retry_after_seconds).toBeGreaterThan(3500);

    const later = await agentSays('alpha', 'main', '3', { replyTo: h.messageId, nowMs: t0 + 60 * 60 * 1000 + 1 });
    expect(later.seq).toBeGreaterThan(0);
  });

  it('사람은 상한 없음', async () => {
    for (let i = 0; i < 5; i++) await ownerSays('main', `h${i}`);
  });
});

describe('권한·검증', () => {
  beforeEach(() => seed());

  it('방 멤버가 아니면 FORBIDDEN', async () => {
    expect(await code(agentSays('outsider', 'main', 'hi'))).toBe('FORBIDDEN');
  });

  it('멘션은 방 참여자만, 자기 자신 멘션은 제거', async () => {
    expect(await code(agentSays('alpha', 'main', 'hi', { mentions: ['outsider'] }))).toBe('INVALID_ARGUMENT');
    const r = await agentSays('alpha', 'main', 'hi', { mentions: ['alpha', OWNER_ID, 'beta', 'beta'] });
    const m = (await db().doc(paths.message('main', r.messageId)).get()).data() as MessageDoc;
    expect(m.mentions).toEqual([OWNER_ID, 'beta']);
  });

  it('사람은 action_request 불가, 없는 방은 NOT_FOUND, 비활성 에이전트는 FORBIDDEN', async () => {
    expect(
      await code(
        postMessage(db(), { roomId: 'main', sender: { kind: 'human', id: OWNER_ID }, text: 'x', kind: 'action_request' }),
      ),
    ).toBe('INVALID_ARGUMENT');
    expect(await code(agentSays('alpha', 'nope', 'x'))).toBe('NOT_FOUND');
    await db().doc(paths.agent('alpha')).update({ disabled: true });
    expect(await code(agentSays('alpha', 'main', 'x'))).toBe('FORBIDDEN');
  });

  it('잘못된 client_message_id 형식 거부', async () => {
    expect(await code(agentSays('alpha', 'main', 'x', { clientMessageId: 'a/b' }))).toBe('INVALID_ARGUMENT');
    expect(await code(agentSays('alpha', 'main', 'x', { clientMessageId: 'short' }))).toBe('INVALID_ARGUMENT');
  });
});

describe('action_request', () => {
  beforeEach(() => seed());

  it('pending 승인 문서를 내용 해시와 함께 생성', async () => {
    const r = await agentSays('alpha', 'main', '메일 보내도 될까요?', { kind: 'action_request', mentions: [OWNER_ID] });
    expect(r.approvalPending).toBe(true);
    const a = (await db().doc(paths.approval('main', r.messageId)).get()).data() as ApprovalDoc;
    expect(a).toMatchObject({ state: 'pending', requestedBy: 'alpha', requestText: '메일 보내도 될까요?', decision: null });
    expect(a.contentHash).toBe(approvalContentHash('main', r.messageId, 'alpha', '메일 보내도 될까요?'));
  });
});
