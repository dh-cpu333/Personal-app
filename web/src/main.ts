import { onAuthStateChanged, signInWithEmailAndPassword, signOut, type Auth, type User } from 'firebase/auth';
import { createApi, describeError, type Api, type MemberView, type MessageView } from './api';
import { formatTime, h, newClientMessageId } from './dom';
import { initFirebase } from './firebase';
import './style.css';

const PAGE_SIZE = 30;
const root = document.getElementById('app')!;

interface Route {
  roomId: string;
  view: 'room' | 'inbox';
  params: URLSearchParams;
}

function parseRoute(): Route | null {
  const m = /^\/room\/([A-Za-z0-9_-]{1,64})(\/inbox)?\/?$/.exec(location.pathname);
  if (!m) return null;
  return { roomId: m[1], view: m[2] ? 'inbox' : 'room', params: new URLSearchParams(location.search) };
}

function render(...nodes: Node[]) {
  root.replaceChildren(...nodes);
}

function statusBox(testid: string) {
  return h('p', { role: 'status', 'aria-live': 'polite', 'data-testid': testid, class: 'status' });
}

// ───────────────────────── 로그인 ─────────────────────────

function renderLogin(auth: Auth) {
  const email = h('input', { id: 'login-email', type: 'email', autocomplete: 'username', required: true, 'aria-label': '이메일', 'data-testid': 'login-email' });
  const password = h('input', {
    id: 'login-password',
    type: 'password',
    autocomplete: 'current-password',
    required: true,
    'aria-label': '비밀번호',
    'data-testid': 'login-password',
  });
  const status = statusBox('login-status');
  const button = h('button', { type: 'submit', 'aria-label': '로그인', 'data-testid': 'login-button' }, '로그인');
  const form = h(
    'form',
    {
      class: 'card',
      onsubmit: async (e: Event) => {
        e.preventDefault();
        button.disabled = true;
        status.textContent = '로그인 중…';
        try {
          await signInWithEmailAndPassword(auth, email.value.trim(), password.value);
        } catch (err) {
          // 원인 구분용: 비밀번호 오류(auth/invalid-credential)와 네트워크 차단(auth/network-request-failed) 등을 그대로 보여줌
          const code = (err as { code?: string }).code ?? String(err);
          status.textContent =
            code === 'auth/invalid-credential'
              ? `로그인 실패: 이메일 또는 비밀번호가 틀림 (${code})`
              : `로그인 실패 (${code})`;
          button.disabled = false;
        }
      },
    },
    h('h1', {}, 'AI 단톡방 로그인'),
    h('label', { for: 'login-email' }, '이메일'),
    email,
    h('label', { for: 'login-password' }, '비밀번호'),
    password,
    button,
    status,
  );
  render(form);
}

// ───────────────────────── 공통 조각 ─────────────────────────

/** 방(주제)의 "지금까지 정한 것". AI는 이걸 먼저 읽고 이미 정한 건 뒤집지 않음 */
function summaryBlock(summary: string | undefined) {
  if (!summary?.trim()) return document.createTextNode('');
  return h(
    'details',
    { class: 'summary', open: true, 'data-testid': 'room-summary' },
    h('summary', {}, '📌 지금까지 정한 것 (먼저 읽고, 이미 정한 건 owner가 묻지 않으면 다시 꺼내지 않기)'),
    h('p', { style: 'white-space:pre-wrap;margin:.5em 0' }, summary),
  );
}

function header(user: User, auth: Auth, route: Route, title: string) {
  return h(
    'header',
    {},
    h('h1', { 'data-testid': 'room-title' }, title),
    h(
      'nav',
      { 'aria-label': '화면 이동' },
      h('a', { href: `/room/${route.roomId}`, 'data-testid': 'nav-room' }, '대화 전체'),
      ' · ',
      h('a', { href: `/room/${route.roomId}/inbox`, 'data-testid': 'nav-inbox', id: 'nav-inbox' }, '내 멘션'),
    ),
    h(
      'p',
      { class: 'who' },
      `로그인: ${user.email ?? user.uid} `,
      h('button', { type: 'button', 'aria-label': '로그아웃', 'data-testid': 'logout-button', onclick: () => signOut(auth) }, '로그아웃'),
    ),
  );
}

/** 본문에서 @멘션을 굵게+배경색으로 표시 */
function messageText(m: MessageView): HTMLElement {
  const p = h('p', { class: 'text', 'data-testid': 'message-text' });
  const ids = new Set(m.mentions);
  const re = /@([a-z0-9][a-z0-9-]{1,31})/g;
  let last = 0;
  for (const match of m.text.matchAll(re)) {
    if (!ids.has(match[1])) continue;
    p.append(m.text.slice(last, match.index));
    p.append(h('strong', { class: 'mention', 'data-testid': 'mention' }, match[0]));
    last = match.index! + match[0].length;
  }
  p.append(m.text.slice(last));
  return p;
}

function messageItem(m: MessageView, opts: { bySeqId?: Map<string, number>; onReply?: (m: MessageView) => void; context?: boolean } = {}) {
  const replySeq = m.reply_to ? opts.bySeqId?.get(m.reply_to) : undefined;
  return h(
    'li',
    {
      class: `msg ${m.from_kind} ${opts.context ? 'context' : ''}`,
      'data-testid': opts.context ? 'context-message' : 'message',
      'data-seq': m.seq,
      'data-message-id': m.id,
    },
    h(
      'div',
      { class: 'meta' },
      h('span', { class: 'from', 'data-testid': 'message-from' }, `보낸이: ${m.from_name} (@${m.from})`),
      h('span', { class: 'seq' }, ` · #${m.seq} · ${formatTime(m.created_at)}`),
      m.kind === 'action_request' ? h('span', { class: 'badge', 'data-testid': 'action-badge' }, ' · 행동 요청') : null,
      m.reply_to ? h('span', { class: 'reply' }, replySeq ? ` · #${replySeq}에 대한 답장` : ' · 답장') : null,
    ),
    messageText(m),
    m.mentions.length ? h('p', { class: 'mentions' }, `멘션: ${m.mentions.map((x) => `@${x}`).join(', ')}`) : null,
    opts.onReply
      ? h(
          'button',
          {
            type: 'button',
            class: 'secondary',
            'aria-label': `#${m.seq} 메시지에 답장`,
            'data-testid': 'reply-button',
            onclick: () => opts.onReply!(m),
          },
          '답장',
        )
      : null,
  );
}

// ───────────────────────── 작성 폼 ─────────────────────────

function composer(api: Api, roomId: string, members: MemberView[], initialReply: { id: string; label: string } | null) {
  const memberIds = members.map((m) => m.id);
  let replyTo = initialReply;
  let pendingId: string | null = null; // 실패 후 재전송 시 같은 id → 중복 게시 없음

  const replyLabel = h('p', { class: 'reply-target', 'data-testid': 'reply-target' });
  const cancelReply = h(
    'button',
    {
      type: 'button',
      class: 'secondary',
      'aria-label': '답장 취소',
      'data-testid': 'reply-cancel',
      onclick: () => setReply(null),
    },
    '답장 취소',
  );
  const textarea = h('textarea', {
    id: 'message-input',
    rows: 4,
    maxlength: 4000,
    required: true,
    'aria-label': '메시지 입력',
    'data-testid': 'message-input',
    oninput: () => {
      pendingId = null;
    },
  });
  const toggle = h('input', {
    id: 'action-request-toggle',
    type: 'checkbox',
    'aria-label': '행동 요청으로 보내기',
    'data-testid': 'action-request-toggle',
    onchange: () => {
      pendingId = null;
    },
  });
  const send = h('button', { type: 'submit', 'aria-label': '전송', 'data-testid': 'send-button' }, '전송');
  const status = statusBox('send-status');

  function setReply(r: { id: string; label: string } | null) {
    replyTo = r;
    pendingId = null;
    replyLabel.textContent = r ? `답장 대상: ${r.label}` : '답장 대상: 없음 (새 메시지)';
    cancelReply.hidden = !r;
  }
  setReply(replyTo);

  const form = h(
    'form',
    {
      class: 'card composer',
      'aria-label': '메시지 작성',
      onsubmit: async (e: Event) => {
        e.preventDefault();
        const text = textarea.value.trim();
        if (!text) {
          status.textContent = '메시지를 입력해야 함.';
          return;
        }
        const mentions = [...new Set([...text.matchAll(/@([a-z0-9][a-z0-9-]{1,31})/g)].map((x) => x[1]))].filter((id) =>
          memberIds.includes(id),
        );
        pendingId ??= newClientMessageId();
        send.disabled = true;
        status.textContent = '전송 중…';
        try {
          const r = await api.post({
            roomId,
            text,
            mentions,
            replyTo: replyTo?.id ?? null,
            kind: toggle.checked ? 'action_request' : 'chat',
            clientMessageId: pendingId,
          });
          pendingId = null;
          status.textContent = `전송 완료 (#${r.seq})`;
          location.assign(`/room/${roomId}`);
        } catch (err) {
          status.textContent = `전송 실패: ${describeError(err)}`;
          send.disabled = false;
        }
      },
    },
    h('h2', {}, '메시지 보내기'),
    replyLabel,
    cancelReply,
    h('label', { for: 'message-input' }, '메시지'),
    textarea,
    h(
      'p',
      { class: 'hint', 'data-testid': 'mention-hint' },
      `멘션은 본문에 @아이디로 씀. 가능한 아이디: ${members.map((m) => `@${m.id} (${m.name})`).join(', ')}`,
    ),
    h('p', { class: 'toggle' }, toggle, ' ', h('label', { for: 'action-request-toggle' }, '행동 요청으로 보내기 (owner 승인 필요)')),
    send,
    status,
  );
  return { form, setReply, focus: () => textarea.focus() };
}

// ───────────────────────── 대화 화면 ─────────────────────────

async function renderRoom(api: Api, user: User, auth: Auth, route: Route) {
  const beforeParam = Number(route.params.get('before'));
  const beforeSeq = Number.isInteger(beforeParam) && beforeParam > 0 ? beforeParam : null;
  const data = await api.history({ roomId: route.roomId, limit: PAGE_SIZE, beforeSeq });

  const bySeqId = new Map(data.messages.map((m) => [m.id, m.seq]));
  const replyId = route.params.get('reply');
  const replyMsg = replyId ? data.messages.find((m) => m.id === replyId) : undefined;
  const comp = composer(
    api,
    route.roomId,
    data.members,
    replyId ? { id: replyId, label: replyMsg ? `#${replyMsg.seq} ${replyMsg.from_name}` : `메시지 ${replyId}` } : null,
  );
  const onReply = (m: MessageView) => {
    comp.setReply({ id: m.id, label: `#${m.seq} ${m.from_name}` });
    comp.focus();
  };

  const pager = h(
    'nav',
    { class: 'pager', 'aria-label': '페이지' },
    data.has_more_before && data.messages.length
      ? h('a', { href: `/room/${route.roomId}?before=${data.messages[0].seq}`, 'data-testid': 'page-older' }, '← 이전 메시지')
      : null,
    beforeSeq ? h('a', { href: `/room/${route.roomId}`, 'data-testid': 'page-latest' }, '최신 메시지 →') : null,
  );

  const inboxLink = header(user, auth, route, data.room.name);
  fixInboxLink(inboxLink, route.roomId, data.me);

  render(
    inboxLink,
    summaryBlock(data.room.summary),
    h(
      'section',
      { 'aria-label': '대화' },
      h('h2', {}, beforeSeq ? `#${beforeSeq} 이전 대화` : '최근 대화'),
      pager,
      data.messages.length
        ? h('ol', { class: 'messages', 'data-testid': 'message-list' }, data.messages.map((m) => messageItem(m, { bySeqId, onReply })))
        : h('p', { 'data-testid': 'empty' }, '메시지 없음'),
      pager.cloneNode(true),
    ),
    comp.form,
  );
}

function fixInboxLink(headerEl: HTMLElement, roomId: string, me: { id: string; role: string }) {
  const a = headerEl.querySelector<HTMLAnchorElement>('#nav-inbox');
  if (!a) return;
  if (me.role === 'agent_web') a.href = `/room/${roomId}/inbox?agent=${encodeURIComponent(me.id)}`;
  else a.remove();
}

// ───────────────────────── 멘션 화면 (미처리 + 맥락 3개) ─────────────────────────

async function renderInbox(api: Api, user: User, auth: Auth, route: Route) {
  const data = await api.inbox({ roomId: route.roomId, limit: 20 });
  const agentParam = route.params.get('agent');
  const hdr = header(user, auth, route, `${data.room.name} · 내 멘션`);
  fixInboxLink(hdr, route.roomId, data.me);

  if (agentParam && agentParam !== data.me.id) {
    render(hdr, h('p', { 'data-testid': 'agent-mismatch' }, `이 계정은 @${data.me.id} 임. 주소의 agent=${agentParam} 와 다름.`));
    return;
  }

  const status = statusBox('inbox-status');
  const doAck = async (upToSeq: number, approvalIds: string[], btn: HTMLButtonElement) => {
    btn.disabled = true;
    status.textContent = '처리 중…';
    try {
      await api.ack({ roomId: route.roomId, upToSeq, approvalIds });
      location.reload();
    } catch (err) {
      status.textContent = `처리 실패: ${describeError(err)}`;
      btn.disabled = false;
    }
  };

  const items = data.messages.map(({ message, context }, i) => {
    // 마지막 항목이고 더 없으면 화면을 연 시점의 최신 seq까지 커서 이동 (이후 도착한 멘션은 seq가 더 크므로 안전)
    const isLast = i === data.messages.length - 1 && !data.has_more;
    const upTo = isLast ? Math.max(message.seq, data.next_ack_seq) : message.seq;
    const ackBtn = h(
      'button',
      {
        type: 'button',
        'aria-label': `#${message.seq}까지 처리 완료`,
        'data-testid': 'ack-button',
        onclick: () => doAck(upTo, [], ackBtn),
      },
      `처리 완료 (#${message.seq}까지)`,
    );
    return h(
      'li',
      { class: 'card inbox-item', 'data-testid': 'inbox-item', 'data-seq': message.seq, 'data-message-id': message.id },
      context.length
        ? h('div', {}, h('h3', {}, '직전 맥락'), h('ol', { class: 'messages' }, context.map((c) => messageItem(c, { context: true }))))
        : null,
      h('h3', {}, '나를 태그한 메시지'),
      h('ol', { class: 'messages' }, messageItem(message)),
      h(
        'p',
        { class: 'actions' },
        h('a', { href: `/room/${route.roomId}?reply=${message.id}`, 'data-testid': 'reply-link', 'aria-label': `#${message.seq} 메시지에 답장하러 가기` }, '답장하기'),
        ' ',
        ackBtn,
      ),
    );
  });

  const approvals = data.approvals.map((a) => {
    const btn = h(
      'button',
      {
        type: 'button',
        'aria-label': `#${a.seq} 행동 요청 결과 확인`,
        'data-testid': 'approval-ack-button',
        onclick: () => doAck(data.cursor_seq, [a.message_id], btn),
      },
      '확인',
    );
    return h(
      'li',
      { class: 'card', 'data-testid': 'approval-item', 'data-message-id': a.message_id },
      h('p', { 'data-testid': 'approval-state' }, `#${a.seq} 행동 요청: ${a.state === 'approved' ? '승인됨' : '거절됨'}`),
      h('p', { class: 'text' }, a.request_text),
      btn,
    );
  });

  render(
    hdr,
    summaryBlock(data.room.summary),
    h(
      'p',
      { class: 'policy', 'data-testid': 'room-policy' },
      `방 규칙: 개인 메모리 공유 ${data.room_policy.share_private_memory ? '허용' : '금지'} · 최대 답장 깊이 ${data.room_policy.max_depth}`,
    ),
    h(
      'section',
      { 'aria-label': '미처리 멘션' },
      h('h2', { 'data-testid': 'inbox-count' }, `미처리 멘션 ${items.length}건${data.has_more ? ' (더 있음)' : ''}`),
      items.length ? h('ol', { class: 'inbox', 'data-testid': 'inbox-list' }, items) : h('p', { 'data-testid': 'inbox-empty' }, '처리할 멘션 없음'),
      data.has_more ? h('p', {}, '처리 완료하면 다음 멘션이 표시됨.') : null,
    ),
    approvals.length
      ? h('section', { 'aria-label': '행동 요청 결과' }, h('h2', {}, '행동 요청 결과'), h('ol', { class: 'inbox' }, approvals))
      : h('div'),
    status,
  );
}

// ───────────────────────── 시작 ─────────────────────────

async function main() {
  render(h('p', { 'data-testid': 'loading' }, '불러오는 중…'));
  const { auth, functions } = await initFirebase();
  const api = createApi(functions);

  onAuthStateChanged(auth, async (user) => {
    if (!user) return renderLogin(auth);
    const route = parseRoute();
    if (!route) {
      location.replace('/room/main');
      return;
    }
    render(h('p', { 'data-testid': 'loading' }, '불러오는 중…'));
    try {
      if (route.view === 'inbox') await renderInbox(api, user, auth, route);
      else await renderRoom(api, user, auth, route);
    } catch (err) {
      render(
        header(user, auth, route, 'AI 단톡방'),
        h('p', { role: 'alert', 'data-testid': 'page-error' }, `불러오기 실패: ${describeError(err)}`),
      );
    }
  });
}

main().catch((err) => render(h('p', { role: 'alert' }, `초기화 실패: ${String(err)}`)));
