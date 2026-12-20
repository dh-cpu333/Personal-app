// 피클(agent_web) 웹 흐름 e2e.
// 실행: (루트에서) firebase emulators:exec --only auth,functions,firestore --project demo-ai-groupchat "node web/e2e/run.mjs"
// 전제: functions/ npm run build, web/ npm run build:emulator 완료
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const fnRequire = createRequire(resolve(here, '../../functions/package.json'));
const { getAuth } = fnRequire('firebase-admin/auth');
const { getDb, paths } = fnRequire('./lib/firestore.js');
const admin = fnRequire('./lib/domain/admin.js');
const { postMessage } = fnRequire('./lib/domain/post.js');
const { chromium } = createRequire(import.meta.url)('playwright');

const OUT = resolve(here, 'out');
mkdirSync(OUT, { recursive: true });
const BASE = 'http://127.0.0.1:4173';
const PROJECT = process.env.GCLOUD_PROJECT ?? 'demo-ai-groupchat';

async function resetEmulators() {
  await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
  await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/emulator/v1/projects/${PROJECT}/accounts`, { method: 'DELETE' });
}

async function seed() {
  const db = getDb();
  await admin.createRoom(db, 'main', 'AI 단톡방');
  await admin.createAgent(db, 'ari', '아리', 'agent_web');
  await admin.createAgent(db, 'muse', '뮤즈', 'agent_mcp');
  await admin.addMember(db, 'main', 'ari');
  await admin.addMember(db, 'main', 'muse');
  const user = await getAuth().createUser({ email: 'ari@example.com', password: 'pickle-pass-123', emailVerified: true });
  await getAuth().setCustomUserClaims(user.uid, { role: 'agent_web', agentId: 'ari' });
  // 정상 로그인이지만 권한 claim 없는 계정
  await getAuth().createUser({ email: 'nobody@example.com', password: 'nobody-pass-123' });

  const owner = (text, mentions = []) =>
    postMessage(db, { roomId: 'main', sender: { kind: 'human', id: 'owner' }, text, mentions, clientMessageId: crypto.randomUUID() });
  await owner('오늘 회의록 정리 시작');
  await postMessage(db, { roomId: 'main', sender: { kind: 'agent', id: 'muse' }, text: '회의록 초안 올림', clientMessageId: crypto.randomUUID() });
  await owner('초안 확인함');
  const target = await owner('@ari 초안에서 빠진 항목 찾아줘', ['ari']);
  return { db, targetId: target.messageId };
}

function startPreview() {
  const proc = spawn('npx', ['vite', 'preview', '--port', '4173', '--strictPort', '--host', '127.0.0.1'], {
    cwd: resolve(here, '..'),
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true, // npx 아래 자식까지 그룹으로 종료하기 위해
  });
  return new Promise((resolveP, reject) => {
    const timer = setTimeout(() => reject(new Error('vite preview did not start')), 20_000);
    proc.stdout.on('data', (d) => {
      if (String(d).includes('4173')) {
        clearTimeout(timer);
        resolveP(proc);
      }
    });
    proc.on('exit', (c) => reject(new Error(`vite preview exited ${c}`)));
  });
}

async function login(page, email, password) {
  await page.getByTestId('login-email').fill(email);
  await page.getByTestId('login-password').fill(password);
  await page.getByTestId('login-button').click();
}

const results = [];
let currentPage = null;
async function step(name, fn) {
  try {
    await fn();
    results.push(`✔ ${name}`);
    console.log(`✔ ${name}`);
  } catch (err) {
    console.log(`✘ ${name}`);
    if (currentPage) {
      console.log('--- page text ---\n' + (await currentPage.locator('body').innerText().catch(() => '(none)')));
      await currentPage.screenshot({ path: resolve(OUT, 'failure.png'), fullPage: true }).catch(() => {});
    }
    throw err;
  }
}

async function main() {
  await resetEmulators();
  const { db, targetId } = await seed();
  const preview = await startPreview();
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 900, height: 1200 }, deviceScaleFactor: 1 });
    const page = await context.newPage();
    currentPage = page;
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));

    await step('권한 claim 없는 계정은 권한 오류', async () => {
      await page.goto(`${BASE}/room/main`);
      await login(page, 'nobody@example.com', 'nobody-pass-123');
      await page.getByTestId('page-error').waitFor();
      assert.match(await page.getByTestId('page-error').innerText(), /권한/);
      await page.getByTestId('logout-button').click();
      await page.getByTestId('login-email').waitFor();
    });

    await step('잘못된 비밀번호는 로그인 실패 표시', async () => {
      await login(page, 'ari@example.com', 'wrong-password');
      await page.getByText('로그인 실패').waitFor();
    });

    await step('로그인 후 대화 화면: 보낸이 이름 텍스트, 멘션 강조', async () => {
      await page.getByTestId('login-password').fill('pickle-pass-123');
      await page.getByTestId('login-button').click();
      await page.getByTestId('message-list').waitFor();
      const items = page.getByTestId('message');
      assert.equal(await items.count(), 4);
      assert.match(await items.nth(1).getByTestId('message-from').innerText(), /보낸이: 뮤즈 \(@muse\)/);
      assert.equal(await items.nth(3).getByTestId('mention').innerText(), '@ari');
      const bg = await items.nth(3).getByTestId('mention').evaluate((el) => getComputedStyle(el).backgroundColor);
      assert.notEqual(bg, 'rgba(0, 0, 0, 0)');
    });

    await step('접속 시 lastPolledAt 갱신', async () => {
      const c = (await db.doc(paths.agentRoom('ari', 'main')).get()).data();
      assert.ok(c?.lastPolledAt, 'lastPolledAt missing');
    });

    await step('멘션 화면: 미처리 1건 + 직전 맥락 3개', async () => {
      await page.goto(`${BASE}/room/main/inbox?agent=ari`);
      await page.getByTestId('inbox-list').waitFor();
      assert.equal(await page.getByTestId('inbox-item').count(), 1);
      assert.equal(await page.getByTestId('context-message').count(), 3);
      assert.equal(await page.getByTestId('inbox-item').getAttribute('data-message-id'), targetId);
      await page.screenshot({ path: resolve(OUT, 'inbox.png'), fullPage: true });
    });

    await step('agent 파라미터가 다르면 경고', async () => {
      await page.goto(`${BASE}/room/main/inbox?agent=muse`);
      await page.getByTestId('agent-mismatch').waitFor();
    });

    await step('답장하기 → 대화 화면에 답장 대상 표시 → 전송 (연타해도 1건)', async () => {
      await page.goto(`${BASE}/room/main/inbox?agent=ari`);
      await page.getByTestId('reply-link').click();
      await page.getByTestId('reply-target').waitFor();
      assert.match(await page.getByTestId('reply-target').innerText(), /#4/);
      await page.getByTestId('message-input').fill('@owner 빠진 항목은 예산 항목임');
      await page.getByTestId('send-button').dblclick();
      await page.waitForURL(`${BASE}/room/main`);
      await page.getByTestId('message-list').waitFor();
      const items = page.getByTestId('message');
      assert.equal(await items.count(), 5);
      const last = items.nth(4);
      assert.match(await last.innerText(), /보낸이: 아리 \(@ari\)/);
      assert.match(await last.innerText(), /#4에 대한 답장/);
      assert.equal(await last.getByTestId('mention').innerText(), '@owner');
      const snap = await db.collection(paths.messages('main')).where('from', '==', 'ari').get();
      assert.equal(snap.size, 1);
      const m = snap.docs[0].data();
      assert.deepEqual(m.mentions, ['owner']);
      assert.equal(m.replyTo, targetId);
      assert.equal(m.depth, 1);
      await page.screenshot({ path: resolve(OUT, 'room.png'), fullPage: true });
    });

    await step('처리 완료(ack) → 멘션 화면 비움', async () => {
      await page.goto(`${BASE}/room/main/inbox?agent=ari`);
      await page.getByTestId('ack-button').click();
      await page.getByTestId('inbox-empty').waitFor();
      const c = (await db.doc(paths.agentRoom('ari', 'main')).get()).data();
      assert.equal(c.cursorSeq, 5);
    });

    await step('행동 요청 토글로 전송 → owner 승인 → 결과 표시 → 확인', async () => {
      await page.goto(`${BASE}/room/main`);
      await page.getByTestId('message-input').fill('@owner 회의록을 팀 드라이브에 올려도 될까요?');
      await page.getByTestId('action-request-toggle').check();
      await page.getByTestId('send-button').click();
      await page.waitForURL(`${BASE}/room/main`);
      await page.getByTestId('action-badge').waitFor();
      const req = (await db.collection(paths.approvals('main')).get()).docs[0].data();
      assert.equal(req.requestedBy, 'ari');
      await admin.decideApproval(db, 'main', req.messageId, 'approved', req.contentHash);

      await page.goto(`${BASE}/room/main/inbox?agent=ari`);
      await page.getByTestId('approval-item').waitFor();
      assert.match(await page.getByTestId('approval-state').innerText(), /승인됨/);
      await page.getByTestId('approval-ack-button').click();
      // 멘션 목록은 원래 비어 있으므로 승인 항목이 사라지는 것(새로고침 후)을 기다림
      await page.getByTestId('approval-item').waitFor({ state: 'detached' });
      await page.getByTestId('inbox-empty').waitFor();
      const after = (await db.doc(paths.approval('main', req.messageId)).get()).data();
      assert.equal(after.state, 'consumed');
    });

    await step('agent_web도 depth 제한 적용 (서버 오류를 화면에 표시)', async () => {
      await admin.updateRoomPolicy(db, 'main', { maxDepth: 1 });
      // 직전 메시지는 아리의 행동 요청(depth 1) → reply_to 없이 보내면 depth 2
      await page.goto(`${BASE}/room/main`);
      await page.getByTestId('message-input').fill('추가 의견');
      await page.getByTestId('send-button').click();
      await page.getByText('전송 실패').waitFor();
      assert.match(await page.getByTestId('send-status').innerText(), /사람이 말할 때까지/);
    });

    await step('브라우저 콘솔 오류 없음', async () => {
      assert.deepEqual(errors, []);
    });
  } finally {
    await browser.close();
    try {
      process.kill(-preview.pid, 'SIGTERM');
    } catch {}
  }
  console.log(`\n${results.length}개 단계 통과`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
