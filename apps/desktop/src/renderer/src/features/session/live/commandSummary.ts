// 将原始 Shell 命令提炼成简短的英文摘要短语（供 Claude Code / Antigravity 过程风格使用）

const SEGMENT_SPLIT = /\s*(?:&&|\|\||;|\r?\n)+\s*/
const GIT_OPTS_WITH_VAL = new Set(['-c', '-C', '--git-dir', '--work-tree', '--namespace'])

function stripLeadingAssign(seg: string): string {
  return seg
    .replace(/^\$[A-Za-z_]\w*\s*=\s*(?:'[^']*'|"[^"]*"|\S+)\s*/, '')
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

function classifySegment(rawSeg: string): string | null {
  const seg = unwrapShell(stripLeadingAssign(rawSeg))
  if (!seg || seg.startsWith('#') || /^(?:for|foreach|while|done|fi|\{|\})$/i.test(seg)) return null

  const lower = seg.toLowerCase()
  const tokens = tokenize(seg)
  const head = (tokens[0] ?? '').toLowerCase()

  if (head === 'git') {
    const { sub, restIdx } = parseGitSubcommand(tokens)
    switch (sub) {
      case 'status':
      case 'branch':
        return 'check git status'
      case 'remote':
        return 'check git remotes'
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
      case 'switch':
        return 'switch git branch'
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
    const target = firstArg(tokens, 1, new Set(['-n', '-e', '-c']))
    if (target && !/^\d/.test(target) && !target.includes('$') && !target.includes('{')) {
      return `read ${trimTarget(baseFileName(target), 24)}`
    }
    return 'read files'
  }
  if (head === 'ls' || head === 'dir' || head === 'get-childitem' || head === 'find' || head === 'pwd') {
    return 'inspect directory'
  }
  if (lower.includes('vitest') || lower.includes('jest') || lower.includes('pytest') || /\btest\b/.test(lower)) {
    return 'run unit tests'
  }
  if (lower.includes('typecheck') || head === 'tsc') {
    return 'run typecheck'
  }
  if (lower.includes('electron-builder') || /\bdist\b/.test(lower)) {
    return 'package desktop app'
  }
  if (/\bbuild\b/.test(lower)) {
    return 'build project'
  }
  if (head === 'node' || head === 'python' || head === 'python3' || head === 'pwsh' || head === 'powershell') {
    return `run ${head} script`
  }

  return null
}

/**
 * 将命令提炼为简短英文动宾短语；优先使用工具自带的 description。
 */
export function summarizeCommand(command: string, description?: string | null): string {
  const desc = description?.trim()
  if (desc) return desc

  const segments = command
    .split(SEGMENT_SPLIT)
    .map(s => s.trim())
    .filter(Boolean)

  const actions: string[] = []
  for (const seg of segments) {
    const label = classifySegment(seg)
    if (label && !actions.includes(label)) actions.push(label)
    if (actions.length >= 2) break
  }

  if (actions.length > 0) return actions.join(' and ')

  const first = stripLeadingAssign(segments[0] ?? command).replace(/\s+/g, ' ').trim()
  return first.length > 48 ? `${first.slice(0, 45)}...` : first || 'run command'
}
