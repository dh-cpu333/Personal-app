import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { collection, doc, getDoc, getDocs, query, setDoc, updateDoc, where } from 'firebase/firestore';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';
import { OWNER_ID } from '../src/config';
import { agentSays, emulatorHost, ownerSays, PROJECT_ID, seed } from './helpers';

let env: RulesTestEnvironment;
let msgId: string;
let approvalByAlpha: string;

beforeAll(async () => {
  const [host, port] = emulatorHost().split(':');
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { host, port: Number(port), rules: readFileSync(resolve(__dirname, '../../firestore.rules'), 'utf8') },
  });
});

afterAll(() => env.cleanup());

beforeEach(async () => {
  await seed();
  msgId = (await ownerSays('main', 'hello', ['alpha'])).messageId;
  approvalByAlpha = (await agentSays('alpha', 'main', 'do it?', { kind: 'action_request', mentions: [OWNER_ID] })).messageId;
});

const owner = () => env.authenticatedContext('owner-uid', { role: 'owner' }).firestore();
const web = (agentId: string) => env.authenticatedContext(`web-${agentId}`, { role: 'agent_web', agentId }).firestore();
const anon = () => env.unauthenticatedContext().firestore();

describe('Security Rules', () => {
  it('owner: 전부 읽기, 메시지·승인 직접 쓰기는 불가', async () => {
    await assertSucceeds(getDoc(doc(owner(), `rooms/main/messages/${msgId}`)));
    await assertSucceeds(getDoc(doc(owner(), `rooms/main/approvals/${approvalByAlpha}`)));
    await assertFails(setDoc(doc(owner(), 'rooms/main/messages/x'), { text: 'forged', seq: 99 }));
    await assertFails(updateDoc(doc(owner(), `rooms/main/approvals/${approvalByAlpha}`), { state: 'approved' }));
  });

  it('owner: 방 이름·정책만 수정 가능, 정책 값 검증', async () => {
    const ref = doc(owner(), 'rooms/main');
    await assertSucceeds(updateDoc(ref, { 'policy.maxDepth': 2 }));
    await assertFails(updateDoc(ref, { 'policy.maxDepth': 'deep' }));
    await assertFails(updateDoc(ref, { 'policy.extra': true }));
    await assertFails(updateDoc(ref, { nextSeq: 1 }));
    await assertFails(updateDoc(ref, { memberIds: ['owner', 'outsider'] }));
  });

  it('agent_web(멤버): 방·메시지 읽기 가능, 쓰기 불가', async () => {
    const db = web('beta');
    await assertSucceeds(getDoc(doc(db, 'rooms/main')));
    await assertSucceeds(getDocs(collection(db, 'rooms/main/messages')));
    await assertFails(setDoc(doc(db, 'rooms/main/messages/x'), { text: 'x' }));
    await assertFails(updateDoc(doc(db, 'rooms/main'), { 'policy.maxDepth': 9 }));
  });

  it('agent_web: 다른 방·비밀 컬렉션 접근 불가', async () => {
    const db = web('beta');
    await assertFails(getDoc(doc(db, 'rooms/other')));
    await assertFails(getDocs(collection(db, 'rooms/other/messages')));
    await assertFails(getDoc(doc(db, 'agentSecrets/beta')));
    await assertFails(getDocs(collection(db, 'idempotency')));
    await assertFails(getDoc(doc(owner(), 'agentSecrets/alpha')));
  });

  it('agent_web: 승인은 본인이 요청한 것만', async () => {
    await assertSucceeds(
      getDocs(query(collection(web('alpha'), 'rooms/main/approvals'), where('requestedBy', '==', 'alpha'))),
    );
    await assertFails(getDoc(doc(web('beta'), `rooms/main/approvals/${approvalByAlpha}`)));
    await assertFails(getDocs(collection(web('beta'), 'rooms/main/approvals')));
  });

  it('agent_web: 자기 커서만 읽기', async () => {
    await assertSucceeds(getDoc(doc(web('beta'), 'agents/beta/rooms/main')));
    await assertFails(getDoc(doc(web('beta'), 'agents/alpha/rooms/main')));
  });

  it('비로그인·역할 없는 사용자는 전부 거부', async () => {
    await assertFails(getDoc(doc(anon(), 'rooms/main')));
    const noRole = env.authenticatedContext('random').firestore();
    await assertFails(getDoc(doc(noRole, 'rooms/main')));
    await assertFails(getDoc(doc(noRole, 'agents/alpha')));
  });
});
