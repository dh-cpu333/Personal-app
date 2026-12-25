import type { EngineInterface, Register } from 'claude-code'

import { findDeploy } from './detect'
import type { Deploy } from './detect'

const GO = '배포 진행'
const STOP = '취소'

async function git($: EngineInterface, ...args: string[]): Promise<string | null> {
  try {
    const { exitCode, stdout } = await $.process.run(['git', ...args], { timeoutMs: 5000 })
    return exitCode === 0 ? stdout.trim() : null
  } catch {
    return null
  }
}

async function repoState($: EngineInterface): Promise<string> {
  const head = await git($, 'log', '-1', '--format=%h %s')
  if (head === null) return 'git 상태 확인 불가'
  const branch = (await git($, 'rev-parse', '--abbrev-ref', 'HEAD')) ?? '?'
  const dirty = await git($, 'status', '--porcelain')
  const ahead = await git($, 'rev-list', '--count', '@{u}..HEAD')
  const notes = [`브랜치 ${branch}`, `최신 커밋 ${head.slice(0, 60)}`]
  if (dirty === null) notes.push('미커밋 확인 불가')
  else if (dirty !== '') notes.push(`⚠ 미커밋 파일 ${dirty.split('\n').length}개`)
  if (ahead === null) notes.push('푸시 여부 확인 불가')
  else if (ahead !== '0') notes.push(`⚠ 푸시 안 된 커밋 ${ahead}개`)
  return notes.join(' · ')
}

/** 막아야 하면 이유, 진행해도 되면 null */
async function judge($: EngineInterface, deploy: Deploy, allowUnattended: boolean, host?: string): Promise<string | null> {
  const where = deploy.target === null ? '' : ` → ${deploy.target}`
  if ((await $.session.surfaces()).length === 0) {
    return allowUnattended
      ? null
      : `deploy-guard: 물어볼 화면이 없는 실행이라 ${deploy.label}을 막음. 다시 시도하지 말고, 사용자가 직접 배포하거나 allowUnattended를 켜야 한다고 알릴 것.`
  }
  // 연결된 다른 컴퓨터에서 도는 명령이면 이쪽 git 상태는 의미 없음
  const state = host === undefined ? await repoState($) : `실행 위치 ${host} (git 상태 확인 안 함)`
  let answer: string
  try {
    answer = await $.ui.ask(`프로덕션 배포: ${deploy.label}${where}\n${state}\n진행할까?`, [GO, STOP])
  } catch {
    return 'deploy-guard: 사용자가 확인 창을 닫아서 배포하지 않음. 사용자가 다시 요청하기 전에는 재시도하지 말 것.'
  }
  if (answer === GO) return null
  return answer === STOP
    ? 'deploy-guard: 사용자가 배포를 취소함. 사용자가 다시 요청하기 전에는 재시도하지 말 것.'
    : `deploy-guard: 배포하지 않음. 사용자 답변: ${answer}`
}

const FAILED = 'deploy-guard: 배포 확인 중 오류가 나서 막음.'

export const register: Register = (on, options) => {
  const allowUnattended = options['allowUnattended'] === true

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const deploy = findDeploy(e.command)
    const deny = deploy === null ? null : await judge($, deploy, allowUnattended, (e as { _host?: string })._host)
    return deny === null ? next(e) : { deny }
  }).catch(($, e, next) => (next.called ? next(e) : { deny: FAILED }))

  // Windows에만 있는 도구라 이 빌드의 타입에는 없을 수 있음
  on('tool.call', { tool: /^PowerShell$/ }, async ($, e, next) => {
    const command = (e as unknown as { command?: unknown }).command
    const deploy = typeof command === 'string' ? findDeploy(command) : null
    const deny = deploy === null ? null : await judge($, deploy, allowUnattended)
    return deny === null ? next(e) : { deny }
  }).catch(($, e, next) => (next.called ? next(e) : { deny: FAILED }))
}
