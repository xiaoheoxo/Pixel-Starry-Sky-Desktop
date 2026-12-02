// 将原始 Shell 命令提炼成简短的英文摘要短语（供 Claude Code / Antigravity 过程风格使用）

const SEGMENT_SPLIT = /\s*(?:&&|\|\||;|\r?\n)+\s*/
const GIT_OPTS_WITH_VAL = new Set(['-c', '-C', '--git-dir', '--work-tree', '--namespace'])
/** 只换目录、打印、等待的段：不算一个动作，也不算没认出来 */
const NOISE_HEADS = new Set([
  'cd',
  'pushd',
  'popd',
  'set-location',
  'echo',
  'write-host',
  'write-output',
  'export',
  'sleep',
  'start-sleep',
  'true',
])
/** 管道后面只筛选、截取、统计的命令：不改变这一段在做什么 */
const PIPE_FILTERS = new Set([
  'select-object',
  'select-string',
  'sort-object',
  'measure-object',
  'format-table',
  'format-list',
  'out-string',
  'head',
  'tail',
  'sort',
  'uniq',
  'wc',
  'grep',
  'rg',
  'findstr',
  'cut',
  'tr',
  'more',
  'less',
  'jq',
  'cat',
])
const RUNNER_HEADS = new Set([
  'pnpm',
  'npm',
  'yarn',
  'bun',
  'npx',
  'bunx',
  'turbo',
  'nx',
  'vitest',
  'jest',
  'pytest',
  'tsc',
  'electron-builder',
  'cargo',
  'go',
  'dotnet',
  'make',
  'mvn',
  'gradle',
  'gradlew',
  'uv',
  'poetry',
  'python',
  'python3',
  'node',
])
const GIT_BRANCH_LIST_FLAGS = new Set([
  '-v',
  '-vv',
  '-a',
  '-r',
  '-l',
  '--list',
  '--all',
  '--remotes',
  '--show-current',
  '--no-color',
])
const GIT_CHECKOUT_DISCARD_FLAGS = new Set(['--', '.', '-f', '--force', '-p', '--patch', '--discard-changes', '-C'])
const INLINE_CODE_FLAGS = new Set(['-e', '--eval', '-p', '--print', '-c', '-command', '-encodedcommand', '-enc'])
/** classifySegment 的返回：这一段不用写进摘要 */
const SKIP = ''

function stripLeadingAssign(seg: string): string {
  return seg
    .replace(/^\$(?:env:)?[A-Za-z_]\w*\s*=\s*(?:'[^']*'|"[^"]*"|\S+)\s*/, '')
    .replace(/^[A-Za-z_]\w*=(?:'[^']*'|"[^"]*"|\S+)\s+/, '')
    .trim()
}

function unwrapShell(seg: string): string {
  const ifBlock = seg.match(/^if\s*\([^)]*\)\s*\{\s*([\s\S]+?)\s*\}$/)
  if (ifBlock) return ifBlock[1]!.trim()
  const doMatch = seg.match(/^(?:do|then|else)\s+([\s\S]+)$/i)
  if (doMatch) return doMatch[1]!.trim()
  const braceMatch = seg.match(/^foreach\s*\([^)]*\)\s*\{\s*([\s\S]+?)\s*\}$/i)
  if (braceMatch) return braceMatch[1]!.trim()
  return seg
}

function tokenize(seg: string): string[] {
  const out: string[] = []
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(seg)) !== null) {
    out.push(m[1] ?? m[2] ?? m[3]!)
  }
  return out
}

function trimTarget(raw: string, max = 32): string {
  const clean = raw
    .replace(/\\([|\[\]()."'$])/g, '$1')
    .replace(/"/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean
}

const isDynamicRef = (s: string | null): boolean => !s || /[$%{}]/.test(s)

function firstArg(tokens: string[], startIdx: number, optsWithVal: Set<string> = new Set()): string | null {
  for (let i = startIdx; i < tokens.length; i++) {
    const t = tokens[i]!
    if (t === '|' || t === '>' || t === '2>&1') break
    if (optsWithVal.has(t)) {
      i++
      continue
    }
    if (t.startsWith('-')) continue
    return t
  }
  return null
}

function parseGitSubcommand(tokens: string[]): { sub: string; restIdx: number } {
  let i = 1
  while (i < tokens.length) {
    const t = tokens[i]!
    if (GIT_OPTS_WITH_VAL.has(t)) {
      i += 2
      continue
    }
    if (t.startsWith('-')) {
      i++
      continue
    }
    return { sub: t.toLowerCase(), restIdx: i + 1 }
  }
  return { sub: '', restIdx: i }
}

function baseFileName(p: string): string {
  const norm = p.replace(/\\/g, '/')
  const idx = norm.lastIndexOf('/')
  return idx >= 0 ? norm.slice(idx + 1) : norm
}

/** 引号里的内容换成等长空格：找管道和重定向时不被字符串里的 | > 干扰 */
function maskQuoted(seg: string): string {
  return seg.replace(/"[^"]*"|'[^']*'/g, m => ' '.repeat(m.length))
}

function splitPipes(seg: string): string[] {
  const mask = maskQuoted(seg)
  const out: string[] = []
  let from = 0
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] !== '|') continue
    out.push(seg.slice(from, i).trim())
    from = i + 1
  }
  out.push(seg.slice(from).trim())
  return out
}

const headOf = (tokens: string[]): string =>
  (tokens[0] ?? '')
    .toLowerCase()
    .replace(/^\.[\\/]/, '')
    .replace(/\.(?:cmd|exe|bat|ps1)$/, '')

const hasSubstitution = (seg: string): boolean => seg.includes('$(') || seg.includes('`')

/**
 * 一段命令的摘要短语。SKIP 是不用写的段（赋值、循环头、cd），null 是没认出来：
 * 没认出来的段在摘要里照原样写，不能丢，也不能套一个看着无害的短语（rm -rf dist 不是「打包」）
 */
function classifySegment(rawSeg: string): string | null {
  // 命令替换里的那条命令照样会跑，赋值的右边也一样
  if (hasSubstitution(rawSeg)) return null
  const seg = unwrapShell(stripLeadingAssign(rawSeg))
  if (!seg || seg.startsWith('#') || /^(?:done|fi|esac|\{|\})$/i.test(seg) || /^for\s+\w+\s+in\b/i.test(seg)) {
    return SKIP
  }

  // 写文件的重定向（丢到空设备、合并输出流的不算）
  const mask = maskQuoted(seg).replace(/\d?>&\d|\d?>\s*(?:\/dev\/null|\$null|nul)\b/gi, '')
  if (mask.includes('>')) return null

  const [first, ...piped] = splitPipes(seg)
  if (piped.some(stage => !PIPE_FILTERS.has(headOf(tokenize(stage))))) return null

  const tokens = tokenize(first ?? '')
  const head = headOf(tokens)
  if (NOISE_HEADS.has(head)) return SKIP

  if (head === 'git') {
    const { sub, restIdx } = parseGitSubcommand(tokens)
    const rest = tokens.slice(restIdx)
    switch (sub) {
      case 'status':
        return 'check git status'
      case 'branch':
        // 带分支名或 -d / -D / -m 的是在建、删、改分支
        return rest.every(t => GIT_BRANCH_LIST_FLAGS.has(t)) ? 'check git status' : 'run git branch'
      case 'remote':
        return rest.every(t => t.startsWith('-')) || rest[0] === 'show' || rest[0] === 'get-url'
          ? 'check git remotes'
          : 'run git remote'
      case 'ls-remote':
        return 'check remote heads'
      case 'fetch':
        return 'fetch remote updates'
      case 'rev-list':
        return 'compare commits'
      case 'diff':
        return 'check git diff'
      case 'log':
        return 'check commit history'
      case 'show': {
        const ref = firstArg(tokens, restIdx)
        return !isDynamicRef(ref) ? `show commit ${trimTarget(ref!, 18)}` : 'inspect commit'
      }
      case 'cat-file': {
        const ref = firstArg(tokens, restIdx)
        return !isDynamicRef(ref) ? `read git object ${trimTarget(ref!, 18)}` : 'read git object'
      }
      case 'ls-tree': {
        const ref = firstArg(tokens, restIdx)
        return !isDynamicRef(ref) ? `list tree ${trimTarget(ref!, 18)}` : 'list repo tree'
      }
      case 'grep': {
        const kw = firstArg(tokens, restIdx, new Set(['-e', '-f', '-A', '-B', '-C']))
        return kw ? `search "${trimTarget(kw)}"` : 'search repo'
      }
      case 'pull':
      case 'merge':
      case 'rebase':
        return 'sync git branch'
      case 'add':
      case 'commit':
        return 'create git commit'
      case 'checkout':
      case 'switch': {
        // checkout -- 文件 / checkout . / -f 是丢掉改动，不是换分支
        const discards =
          rest.some(t => GIT_CHECKOUT_DISCARD_FLAGS.has(t)) || rest.filter(t => !t.startsWith('-')).length > 1
        return discards ? `run git ${sub}` : 'switch git branch'
      }
      default:
        return sub ? `run git ${sub}` : 'run git command'
    }
  }

  if (head === 'rg' || head === 'grep' || head === 'select-string') {
    if (tokens.includes('--files')) return 'list repo files'
    const kw = firstArg(tokens, 1, new Set(['-e', '-f', '-g', '--glob', '-t', '--type', '-A', '-B', '-C', '-m']))
    return kw ? `search "${trimTarget(kw)}"` : 'search files'
  }
  if (head === 'cat' || head === 'get-content' || head === 'head' || head === 'tail' || head === 'sed') {
    // sed -i 是原地改文件
    if (head === 'sed' && tokens.some(t => /^-[a-zA-Z]*i/.test(t) || t.startsWith('--in-place'))) return null
    const target = firstArg(tokens, 1, new Set(['-n', '-e', '-c']))
    if (target && !/^\d/.test(target) && !target.includes('$') && !target.includes('{')) {
      return `read ${trimTarget(baseFileName(target), 24)}`
    }
    return 'read files'
  }
  if (head === 'ls' || head === 'dir' || head === 'get-childitem' || head === 'find' || head === 'pwd') {
    if (head === 'find' && tokens.some(t => /^-(?:delete|exec|execdir|ok|okdir|fprint\w*|fls)$/.test(t))) return null
    return 'inspect directory'
  }
  // 下面几类只看命令本身是不是在跑脚本，不看参数里有没有 test / dist / build 这些字（rm -rf dist）
  if (RUNNER_HEADS.has(head)) {
    const words = tokens.map(t => t.toLowerCase())
    if (words.some(t => /^(?:vitest|jest|pytest|test(?::.*)?)$/.test(t))) return 'run unit tests'
    if (words.some(t => /^(?:typecheck|type-check|tsc)$/.test(t))) return 'run typecheck'
    if (words.some(t => /^(?:electron-builder|dist(?::.*)?)$/.test(t))) return 'package desktop app'
    if (words.some(t => /^build(?::.*)?$/.test(t))) return 'build project'
  }
  if (head === 'node' || head === 'python' || head === 'python3' || head === 'pwsh' || head === 'powershell') {
    // 内联代码（node -e、powershell -Command）照原样写
    if (tokens.some(t => INLINE_CODE_FLAGS.has(t.toLowerCase()))) return null
    return `run ${head} script`
  }

  return null
}

const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 3)}...` : text)

/**
 * 将命令提炼为简短英文动宾短语；优先使用工具自带的 description。
 * 没认出来的段照原样写进摘要；多于两段时先留没认出来的，后面写 and more
 */
export function summarizeCommand(command: string, description?: string | null): string {
  const desc = description?.trim()
  if (desc) return desc

  const segments = command
    .split(SEGMENT_SPLIT)
    .map(s => s.trim())
    .filter(Boolean)

  const parts: { text: string; known: boolean }[] = []
  for (const seg of segments) {
    const label = classifySegment(seg)
    if (label === SKIP) continue
    const text = label ?? seg.replace(/\s+/g, ' ')
    if (!parts.some(p => p.text === text)) parts.push({ text, known: label !== null })
  }

  if (parts.length === 0) {
    const first = stripLeadingAssign(segments[0] ?? command)
      .replace(/\s+/g, ' ')
      .trim()
    return clip(first, 48) || 'run command'
  }
  if (parts.length === 1) return clip(parts[0]!.text, 48)

  const picked = new Set([...parts.filter(p => !p.known), ...parts.filter(p => p.known)].slice(0, 2))
  const shown = parts.filter(p => picked.has(p)).map(p => (p.known ? p.text : clip(p.text, 32)))
  return shown.join(' and ') + (parts.length > 2 ? ' and more' : '')
}
