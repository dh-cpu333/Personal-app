/** 셸 명령에서 프로덕션 배포를 찾음. 실수 방지용이며 우회까지 막는 보안 경계는 아님. */
export type Deploy = { label: string; target: string | null }

/** 따옴표 밖의 구분자(&& || ; | & 줄바꿈 괄호)로 나누고, 각 조각을 단어로 쪼갬 */
export function segments(command: string): string[][] {
  const out: string[][] = []
  let words: string[] = []
  let word = ''
  let hasWord = false
  let quote = ''
  const endWord = () => {
    if (hasWord) words.push(word)
    word = ''
    hasWord = false
  }
  const endSegment = () => {
    endWord()
    if (words.length > 0) out.push(words)
    words = []
  }
  for (const c of command) {
    if (quote !== '') {
      if (c === quote) quote = ''
      else word += c
    } else if (c === '"' || c === "'") {
      quote = c
      hasWord = true
    } else if ('&|;\n()'.includes(c)) endSegment()
    else if (/\s/.test(c)) endWord()
    else {
      word += c
      hasWord = true
    }
  }
  endSegment()
  return out
}

const SHELL = /^(bash|sh|zsh|cmd|powershell|pwsh)(\.exe)?$/i
const RUNNER = /^(npx|bunx|pnpx|sudo|env|time|call|exec|node)$/i
const DRY = new Set(['--dry-run', '--help', '-h'])

/** 경로·확장자를 뗀 도구 이름. node로 직접 여는 eas-cli/bin/run 도 eas로 봄 */
const base = (word: string) =>
  /[\\/]eas-cli[\\/]bin[\\/]run(\.js)?$/i.test(word)
    ? 'eas'
    : (word.split(/[\\/]/).pop() ?? '').replace(/\.(cmd|exe|ps1|js)$/i, '')

function optionValue(words: string[], names: string[]): string | null {
  for (const [i, w] of words.entries()) {
    if (names.includes(w)) return words[i + 1] ?? null
    const name = names.find(n => w.startsWith(`${n}=`))
    if (name !== undefined) return w.slice(name.length + 1)
  }
  return null
}

function fromWords(all: string[]): Deploy | null {
  let i = 0
  // VAR=값, npx -y 같은 앞부분은 건너뜀
  while (i < all.length) {
    const w = all[i] ?? ''
    if (/^\w+=/.test(w) || RUNNER.test(base(w))) i += 1
    else if (i > 0 && w.startsWith('-')) i += 1
    else break
  }
  const tool = base(all[i] ?? '')
  const rest = all.slice(i + 1)

  if (SHELL.test(tool)) {
    const at = rest.findIndex(w => /^(-\w*c|\/c|-command)$/i.test(w))
    return at < 0 ? null : findDeploy(rest.slice(at + 1).join(' '))
  }
  if (rest.some(w => DRY.has(w))) return null

  if (/^firebase(-tools)?(@.+)?$/.test(tool)) {
    const isDeploy = rest.some(w => w === 'deploy' || w === 'hosting:clone')
    if (!isDeploy) return null
    const only = optionValue(rest, ['--only'])
    return { label: `firebase deploy (${only ?? '전체'})`, target: optionValue(rest, ['--project', '-P']) }
  }
  if (/^eas(-cli)?(@.+)?$/.test(tool) && rest[0] === 'update') {
    return { label: 'EAS OTA 업데이트', target: optionValue(rest, ['--channel', '--branch']) }
  }
  if (/^(npm|pnpm|yarn|bun)$/.test(tool)) {
    const script = rest.find((w, k) => !w.startsWith('-') && w !== 'run' && w !== 'run-script' && !/^(--prefix|-C|--cwd|--dir)$/.test(rest[k - 1] ?? ''))
    if (script === 'deploy') return { label: `${tool} run deploy`, target: null }
    if (script === 'ota') return { label: `${tool} run ota (EAS OTA 업데이트)`, target: null }
    if (script === 'exec' || script === 'dlx') {
      return fromWords(rest.slice(rest.indexOf(script) + 1).filter(w => w !== '--'))
    }
  }
  return null
}

/** heredoc 본문은 명령이 아니라 데이터라서 뺌 */
const HEREDOC = /<<-?\s*(['"]?)(\w+)\1([^\n]*)\n(?:[\s\S]*?\n)?\s*\2(?=\n|$)/g

export function findDeploy(command: string): Deploy | null {
  for (const words of segments(command.replace(HEREDOC, '$3'))) {
    const found = fromWords(words)
    if (found !== null) return found
  }
  return null
}
