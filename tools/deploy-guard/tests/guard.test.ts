import { describe, expect, test } from 'claude-code/testing'

import { findDeploy } from '../hooks/detect'

const HIT = [
  'firebase deploy',
  'cd functions && npm run deploy',
  'npx -y firebase-tools@16 deploy --only hosting --project aimerge-dh',
  'npm --prefix functions run deploy',
  'cd mobile && npm run ota -- "메시지"',
  'set EAS_NO_VCS=1&& npx eas-cli update --channel preview',
  "bash -c 'cd web && npm run build && firebase deploy --only hosting'",
  'powershell -Command "firebase deploy"',
  'cmd /c "npm run deploy"',
  '(cd x; FOO=1 firebase --project p deploy)',
  'C:\\tools\\firebase.cmd deploy',
  'cd /d/App_Dev/Personal-app && node functions/node_modules/firebase-tools/lib/bin/firebase.js deploy --only hosting --project aimerge-dh',
  'node --no-warnings "D:\\a b\\firebase-tools\\lib\\bin\\firebase.js" deploy',
  'node node_modules/eas-cli/bin/run update --channel preview',
  'cat <<EOF && firebase deploy\nx\nEOF',
]
const MISS = [
  'git commit -m "firebase deploy 수정"',
  'grep -rn "npm run deploy" README.md',
  'echo firebase deploy',
  'firebase deploy --dry-run',
  'firebase emulators:start',
  'firebase hosting:channel:deploy test',
  'npm run build',
  'node functions/node_modules/firebase-tools/lib/bin/firebase.js functions:log --project aimerge-dh -n 60',
  'node tools/duet-watch/watch.mjs',
  'node scripts/check.js deploy',
  'eas build --profile preview',
  "cat > a.md <<'EOF'\nfirebase deploy\nEOF",
  'npm test -- deploy',
]

describe('findDeploy', () => {
  for (const c of HIT) test(`잡음: ${c}`, () => { expect(findDeploy(c)).not.toBe(null) })
  for (const c of MISS) test(`지나감: ${c}`, () => { expect(findDeploy(c)).toBe(null) })
})

type World = { surfaces: string[]; answer?: string | null; dirty?: string }

/** 엔진 대신 답하는 세계. ran: 실제로 실행된 명령, asked: 물어본 질문 */
function world(on: any, w: World) {
  const seen = { ran: [] as string[], asked: [] as string[] }
  on('session.surfaces', () => ({ value: w.surfaces }))
  on('process.run', (_: unknown, e: { argv: string[] }) => {
    const verb = e.argv[1]
    const stdout =
      verb === 'log' ? 'abc1234 커밋' : verb === 'rev-parse' ? 'main' : verb === 'status' ? (w.dirty ?? '') : '0'
    return { value: { exitCode: 0, stdout, stderr: '' } }
  })
  on('tool.call', (_: unknown, e: any) => {
    if (e.tool === 'AskUserQuestion') {
      const q = e.questions[0].question
      seen.asked.push(q)
      return w.answer == null ? { deny: 'dismissed' } : { result: { questions: e.questions, answers: { [q]: w.answer } } }
    }
    seen.ran.push(e.command)
    return { result: { stdout: '', stderr: '', interrupted: false } }
  })
  return seen
}

test('진행을 고르면 실행하고 git 상태를 보여줌', async ($, on) => {
  const seen = world(on, { surfaces: ['terminal'], answer: '배포 진행', dirty: ' M a.ts\n?? b.ts' })
  const r = await $.tool.call({ tool: 'Bash', command: 'firebase deploy --project aimerge-dh' })
  expect(r.deny).toBe(undefined)
  expect(seen.ran.length).toBe(1)
  expect(seen.asked[0]).toMatch(/aimerge-dh/)
  expect(seen.asked[0]).toMatch(/미커밋 파일 2개/)
})

test('취소, 창 닫기, 직접 입력은 모두 막음', async ($, on) => {
  const w: World = { surfaces: ['terminal'], answer: '취소' }
  const seen = world(on, w)
  for (const answer of ['취소', null, '내일 하자']) {
    w.answer = answer
    const r = await $.tool.call({ tool: 'Bash', command: 'npm run deploy' })
    expect(r.deny).toMatch(/deploy-guard/)
  }
  expect(seen.ran.length).toBe(0)
})

test('PowerShell도 막음', async ($, on) => {
  const seen = world(on, { surfaces: ['terminal'], answer: '취소' })
  const r = await $.tool.call({ tool: 'PowerShell', command: 'firebase deploy' } as any)
  expect(r.deny).toMatch(/취소/)
  expect(seen.ran.length).toBe(0)
})

test('배포가 아니면 묻지 않음', async ($, on) => {
  const seen = world(on, { surfaces: ['terminal'], answer: '취소' })
  await $.tool.call({ tool: 'Bash', command: 'git status' })
  expect(seen.asked.length).toBe(0)
  expect(seen.ran.length).toBe(1)
})

test('화면이 없으면 기본으로 막음', async ($, on) => {
  const seen = world(on, { surfaces: [], answer: '배포 진행' })
  const r = await $.tool.call({ tool: 'Bash', command: 'npm run deploy' })
  expect(r.deny).toMatch(/allowUnattended/)
  expect(seen.ran.length).toBe(0)
})

test('allowUnattended를 켜면 무인 실행 통과', { options: { allowUnattended: true } }, async ($, on) => {
  const seen = world(on, { surfaces: [] })
  await $.tool.call({ tool: 'Bash', command: 'npm run deploy' })
  expect(seen.ran.length).toBe(1)
})
