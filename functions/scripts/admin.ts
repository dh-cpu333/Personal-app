/**
 * owner용 관리 CLI (Expo 앱이 생기기 전까지 사용).
 *
 * 에뮬레이터: FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 GCLOUD_PROJECT=demo-ai-groupchat npm run admin -- <cmd>
 * 운영:      gcloud auth application-default login 후
 *            GOOGLE_CLOUD_PROJECT=<project-id> npm run admin -- <cmd>
 *
 * 명령:
 *   create-room <roomId> <name>
 *   create-agent <agentId> <displayName> [agent_mcp|agent_web] [maxPostsPerHour]
 *   add-member <roomId> <agentId>
 *   remove-member <roomId> <agentId>
 *   issue-token <agentId>                  # 평문 토큰은 여기서 한 번만 출력됨
 *   issue-check-key <agentId>              # unreadCheck용 읽기 전용 키 (한 번만 출력, 재발급 시 이전 키 무효)
 *   revoke-token <agentId>
 *   set-policy <roomId> <key>=<value> ...  # sharePrivateMemory=false maxDepth=3 maxAgentRun=12
 *   post <roomId> <text> [mention,mention]  # owner로 게시
 *   tail <roomId> [n]
 *   approvals <roomId>                     # pending 목록
 *   decide <roomId> <messageId> approve|reject
 *   claim-owner <uid>                      # Firebase Auth custom claim
 *   claim-agent-web <uid> <agentId>
 *   create-web-user <email> <agentId>      # agent_web 계정(피클) 생성 + claim, 비밀번호는 한 번만 출력
 *   create-owner-user <email>              # owner 웹 로그인용 계정 생성 + claim
 *   reset-password <email>                 # 새 비밀번호 발급 (한 번만 출력)
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { getAuth } from 'firebase-admin/auth';
import { OWNER_ID } from '../src/config';
import {
  addMember,
  createAgent,
  createRoom,
  decideApproval,
  issueToken,
  removeMember,
  revokeToken,
  updateRoomPolicy,
} from '../src/domain/admin';
import { postMessage } from '../src/domain/post';
import { getContext } from '../src/domain/read';
import { issueCheckKey } from '../src/check';
import { getDb, paths } from '../src/firestore';
import type { AgentDoc, ApprovalDoc, RoomPolicy } from '../src/types';

async function main() {
  const [cmd, ...args] = process.argv.slice(2);
  const db = getDb();
  switch (cmd) {
    case 'create-room':
      await createRoom(db, need(args[0], 'roomId'), need(args[1], 'name'));
      return console.log(`room ${args[0]} created`);
    case 'create-agent': {
      const role = (args[2] ?? 'agent_mcp') as 'agent_mcp' | 'agent_web';
      await createAgent(db, need(args[0], 'agentId'), need(args[1], 'displayName'), role, args[3] ? Number(args[3]) : undefined);
      return console.log(`agent ${args[0]} (${role}) created`);
    }
    case 'add-member':
      await addMember(db, need(args[0], 'roomId'), need(args[1], 'agentId'));
      return console.log('ok');
    case 'remove-member':
      await removeMember(db, need(args[0], 'roomId'), need(args[1], 'agentId'));
      return console.log('ok');
    case 'issue-token': {
      const token = await issueToken(db, need(args[0], 'agentId'));
      console.error('이 토큰은 다시 볼 수 없음. 에이전트 설정에 바로 붙여넣을 것.');
      return console.log(token);
    }
    case 'issue-check-key':
      return console.log(await issueCheckKey(db, need(args[0], 'agentId')));
    case 'revoke-token':
      await revokeToken(db, need(args[0], 'agentId'));
      return console.log('revoked');
    case 'set-policy': {
      const patch: Partial<RoomPolicy> = {};
      for (const kv of args.slice(1)) {
        const [k, v] = kv.split('=');
        if (k === 'sharePrivateMemory') patch.sharePrivateMemory = v === 'true';
        else if (k === 'maxDepth') patch.maxDepth = Number(v);
        else if (k === 'maxAgentRun') patch.maxAgentRun = Number(v);
        else throw new Error(`unknown policy key ${k}`);
      }
      await updateRoomPolicy(db, need(args[0], 'roomId'), patch);
      return console.log('ok');
    }
    case 'post': {
      const r = await postMessage(db, {
        roomId: need(args[0], 'roomId'),
        sender: { kind: 'human', id: OWNER_ID },
        text: need(args[1], 'text'),
        mentions: args[2] ? args[2].split(',') : [],
        clientMessageId: randomUUID(),
      });
      return console.log(JSON.stringify(r));
    }
    case 'tail': {
      const r = await getContext(db, OWNER_ID, need(args[0], 'roomId'), { limit: args[1] ? Number(args[1]) : 20 });
      for (const m of r.messages) {
        const tag = m.kind === 'action_request' ? ' [ACTION]' : '';
        console.log(`#${m.seq} d${m.depth} ${m.from_name}${tag} → ${m.mentions.join(',') || '-'}: ${m.text}  (${m.id})`);
      }
      return;
    }
    case 'approvals': {
      const snap = await db.collection(paths.approvals(need(args[0], 'roomId'))).where('state', '==', 'pending').get();
      for (const d of snap.docs) {
        const a = d.data() as ApprovalDoc;
        console.log(`${a.messageId} by ${a.requestedBy} (#${a.seq})\n  ${a.requestText}\n`);
      }
      return;
    }
    case 'decide': {
      const roomId = need(args[0], 'roomId');
      const messageId = need(args[1], 'messageId');
      const decision = args[2] === 'approve' ? 'approved' : args[2] === 'reject' ? 'rejected' : null;
      if (!decision) throw new Error('approve|reject');
      const snap = await db.doc(paths.approval(roomId, messageId)).get();
      if (!snap.exists) throw new Error('approval not found');
      const a = snap.data() as ApprovalDoc;
      console.log(`요청 원문:\n${a.requestText}\n`);
      await decideApproval(db, roomId, messageId, decision, a.contentHash);
      return console.log(decision);
    }
    case 'claim-owner':
      await getAuth().setCustomUserClaims(need(args[0], 'uid'), { role: 'owner' });
      return console.log('ok (클라이언트는 ID 토큰 새로고침 필요)');
    case 'claim-agent-web':
      await getAuth().setCustomUserClaims(need(args[0], 'uid'), { role: 'agent_web', agentId: need(args[1], 'agentId') });
      return console.log('ok (클라이언트는 ID 토큰 새로고침 필요)');
    case 'create-web-user': {
      const email = need(args[0], 'email');
      const agentId = need(args[1], 'agentId');
      const agent = (await db.doc(paths.agent(agentId)).get()).data() as AgentDoc | undefined;
      if (!agent || agent.role !== 'agent_web') throw new Error(`agent '${agentId}' must exist with role agent_web`);
      const password = newPassword();
      const user = await getAuth().createUser({ email, password, emailVerified: true, displayName: agent.displayName });
      await getAuth().setCustomUserClaims(user.uid, { role: 'agent_web', agentId });
      console.error('비밀번호는 다시 볼 수 없음. 피클 설정에 바로 넣을 것.');
      return console.log(`uid=${user.uid}\nemail=${email}\npassword=${password}`);
    }
    case 'create-owner-user': {
      const email = need(args[0], 'email');
      const password = newPassword();
      const user = await getAuth().createUser({ email, password, emailVerified: true });
      await getAuth().setCustomUserClaims(user.uid, { role: 'owner' });
      return console.log(`uid=${user.uid}\nemail=${email}\npassword=${password}`);
    }
    case 'reset-password': {
      const user = await getAuth().getUserByEmail(need(args[0], 'email'));
      const password = newPassword();
      await getAuth().updateUser(user.uid, { password });
      await getAuth().revokeRefreshTokens(user.uid);
      return console.log(`password=${password}`);
    }
    default:
      console.error('usage: see header of scripts/admin.ts');
      process.exitCode = 1;
  }
}

function newPassword(): string {
  return randomBytes(18).toString('base64url');
}

function need(v: string | undefined, name: string): string {
  if (!v) throw new Error(`missing <${name}>`);
  return v;
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
