import { beforeEach, describe, expect, it } from 'vitest';
import { OWNER_ID } from '../src/config';
import { addMember, createAgent, decideApproval } from '../src/domain/admin';
import { ack, getContext, listUnread } from '../src/domain/read';
import { paths } from '../src/firestore';
import type { AgentRoomDoc, ApprovalDoc } from '../src/types';
import { agentSays, db, ownerSays, seed } from './helpers';

describe('list_unread / ack', () => {
  beforeEach(() => seed());

  it('커서 이후 나를 태그한 메시지 + 직전 맥락 3개, ack 후에는 비어 있음', async () => {
    await ownerSays('main', 'm1');
    await ownerSays('main', 'm2');
    await ownerSays('main', 'm3 @beta', ['beta']);
    await ownerSays('main', 'm4');
    const target = await ownerSays('main', 'm5 @alpha', ['alpha']);
    await ownerSays('main', 'm6');

    const r = await listUnread(db(), 'alpha', 'main');
    expect(r.messages).toHaveLength(1);
    expect(r.messages[0].message).toMatchObject({ id: target.messageId, seq: 5, text: 'm5 @alpha', from: OWNER_ID });
    expect(r.messages[0].context.map((m) => m.seq)).toEqual([2, 3, 4]);
    expect(r).toMatchObject({ cursor_seq: 0, latest_seq: 6, has_more: false, next_ack_seq: 6 });
    expect(r.room_policy).toEqual({ share_private_memory: false, max_depth: 3, max_agent_run: 12 });

    const a = await ack(db(), 'alpha', 'main', r.next_ack_seq);
    expect(a.cursor_seq).toBe(6);
    expect((await listUnread(db(), 'alpha', 'main')).messages).toHaveLength(0);

    // beta는 별도 커서
    expect((await listUnread(db(), 'beta', 'main')).messages.map((i) => i.message.seq)).toEqual([3]);
  });

  it('첫 메시지 근처는 맥락이 3개 미만', async () => {
    await ownerSays('main', 'hi @alpha', ['alpha']);
    const r = await listUnread(db(), 'alpha', 'main');
    expect(r.messages[0].context).toEqual([]);
  });

  it('limit 초과 시 has_more, next_ack_seq는 마지막으로 반환한 멘션까지', async () => {
    for (let i = 1; i <= 5; i++) await ownerSays('main', `q${i}`, ['alpha']);
    const r = await listUnread(db(), 'alpha', 'main', { limit: 2 });
    expect(r.messages.map((i) => i.message.seq)).toEqual([1, 2]);
    expect(r).toMatchObject({ has_more: true, next_ack_seq: 2 });
    await ack(db(), 'alpha', 'main', r.next_ack_seq);
    const r2 = await listUnread(db(), 'alpha', 'main', { limit: 2 });
    expect(r2.messages.map((i) => i.message.seq)).toEqual([3, 4]);
  });

  it('ack는 뒤로 가지 않고 latest_seq를 넘지 않음', async () => {
    await ownerSays('main', 'a');
    await ownerSays('main', 'b');
    expect((await ack(db(), 'alpha', 'main', 999)).cursor_seq).toBe(2);
    expect((await ack(db(), 'alpha', 'main', 1)).cursor_seq).toBe(2);
  });

  it('list_unread는 lastPolledAt을 갱신하고 커서는 건드리지 않음', async () => {
    await ownerSays('main', 'x', ['alpha']);
    await listUnread(db(), 'alpha', 'main');
    const c = (await db().doc(paths.agentRoom('alpha', 'main')).get()).data() as AgentRoomDoc;
    expect(c.lastPolledAt).not.toBeNull();
    expect(c.cursorSeq).toBe(0);
  });

  it('새로 합류한 에이전트는 과거 멘션을 받지 않음 (커서가 합류 시점)', async () => {
    await ownerSays('main', 'old');
    await createAgent(db(), 'epsilon', 'E', 'agent_mcp');
    await addMember(db(), 'main', 'epsilon');
    expect((await listUnread(db(), 'epsilon', 'main')).cursor_seq).toBe(1);
  });

  it('방 멤버가 아니면 읽기·ack 모두 FORBIDDEN', async () => {
    await expect(listUnread(db(), 'outsider', 'main')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(getContext(db(), 'outsider', 'main')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(ack(db(), 'outsider', 'main', 1)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});

describe('승인 흐름', () => {
  beforeEach(() => seed());

  it('pending은 안 보이고, 결정되면 요청자에게만 보이고, ack(approval_ids)로 consumed', async () => {
    const req = await agentSays('alpha', 'main', '파일 삭제 요청', { kind: 'action_request', mentions: [OWNER_ID] });
    expect((await listUnread(db(), 'alpha', 'main')).approvals).toEqual([]);

    const ref = db().doc(paths.approval('main', req.messageId));
    const { contentHash } = (await ref.get()).data() as ApprovalDoc;
    await expect(decideApproval(db(), 'main', req.messageId, 'approved', 'deadbeef')).rejects.toMatchObject({
      code: 'FAILED_PRECONDITION',
    });
    await decideApproval(db(), 'main', req.messageId, 'approved', contentHash);
    await expect(decideApproval(db(), 'main', req.messageId, 'rejected', contentHash)).rejects.toMatchObject({
      code: 'FAILED_PRECONDITION',
    });

    const r = await listUnread(db(), 'alpha', 'main');
    expect(r.approvals).toEqual([
      expect.objectContaining({ message_id: req.messageId, state: 'approved', content_hash: contentHash, request_text: '파일 삭제 요청' }),
    ]);
    expect((await listUnread(db(), 'beta', 'main')).approvals).toEqual([]);

    // 다른 에이전트는 소비 불가 (존재도 노출 안 함)
    const other = await ack(db(), 'beta', 'main', 0, [req.messageId]);
    expect(other.ignored_approval_ids).toEqual([{ id: req.messageId, reason: 'not_found' }]);

    const mine = await ack(db(), 'alpha', 'main', r.next_ack_seq, [req.messageId]);
    expect(mine.consumed_approval_ids).toEqual([req.messageId]);
    expect((await listUnread(db(), 'alpha', 'main')).approvals).toEqual([]);
    const again = await ack(db(), 'alpha', 'main', 0, [req.messageId]);
    expect(again.ignored_approval_ids).toEqual([{ id: req.messageId, reason: 'already_consumed' }]);

    const final = (await ref.get()).data() as ApprovalDoc;
    expect(final).toMatchObject({ state: 'consumed', decision: 'approved' });
  });

  it('pending 상태를 ack로 소비할 수 없음', async () => {
    const req = await agentSays('alpha', 'main', 'x', { kind: 'action_request' });
    const r = await ack(db(), 'alpha', 'main', 0, [req.messageId]);
    expect(r.ignored_approval_ids).toEqual([{ id: req.messageId, reason: 'still_pending' }]);
  });
});

describe('get_context', () => {
  beforeEach(() => seed());

  it('최근 limit개를 seq 오름차순으로, before_seq로 과거 페이지', async () => {
    for (let i = 1; i <= 7; i++) await ownerSays('main', `m${i}`);
    const r = await getContext(db(), 'alpha', 'main', { limit: 3 });
    expect(r.messages.map((m) => m.seq)).toEqual([5, 6, 7]);
    expect(r).toMatchObject({ latest_seq: 7, has_more_before: true });
    const p = await getContext(db(), 'alpha', 'main', { limit: 10, beforeSeq: 5 });
    expect(p.messages.map((m) => m.seq)).toEqual([1, 2, 3, 4]);
    expect(p.has_more_before).toBe(false);
  });
});
