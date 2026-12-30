// 项目文件内容搜索（docs/ui/files-search-terminal-pins.md §2）：Git 仓库用 git grep（快，遵守 .gitignore），
// 其余逐个读文件。两种方式都有结果数、文件大小和时间上限，超出时返回已找到的部分并标 truncated。
// 查询可以是字符串（旧版：忽略大小写的固定字符串），也可以带区分大小写 / 整词 / 正则（docs/ui/coding-tier1.md §3）。
import { spawn } from 'node:child_process'
import { open, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { codedError } from '@pixelsky/protocol'
import type { GrepMatch, GrepResult } from '../../shared/types/workspace'

export const GREP_LIMIT = 200
const DEADLINE_MS = 3000
const FILE_LIMIT = 1024 * 1024
const WALK_FILE_LIMIT = 5000
const TEXT_MAX = 240

export interface GrepQuery {
  text: string
  caseSensitive: boolean
  wholeWord: boolean
  regex: boolean
}

export function grepQuery(value: unknown): GrepQuery {
  const raw = (typeof value === 'string' ? { text: value } : (value ?? {})) as Record<string, unknown>
  const text = raw.text
  if (typeof text !== 'string' || !text.trim() || text.length > 200 || text.includes('\n') || text.includes('\0'))
    throw codedError('files.queryInvalid')
  const query = {
    text,
    caseSensitive: raw.caseSensitive === true,
    wholeWord: raw.wholeWord === true,
    regex: raw.regex === true,
  }
  try {
    grepPattern(query)
  } catch {
    throw codedError('files.queryInvalid')
  }
  return query
}

/** 逐个读文件时用的正则；整词和 git grep -w 一样：前后不是字母数字下划线。和界面 replaceModel 的 searchRegExp 同一套规则 */
export function grepPattern(query: GrepQuery): RegExp {
  let source = query.regex ? query.text : query.text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  if (query.wholeWord) source = `(?<!\\w)(?:${source})(?!\\w)`
  return new RegExp(source, query.caseSensitive ? '' : 'i')
}

const clip = (text: string): string => (text.length > TEXT_MAX ? text.slice(0, TEXT_MAX) + '…' : text)

/** 解析 git grep -n --column 的一行：路径:行:列:内容 */
export function parseGitGrepLine(line: string): GrepMatch | null {
  const match = /^(.+?):(\d+):(\d+):(.*)$/.exec(line)
  if (!match) return null
  // Git 的列按 UTF-8 字节数，编辑器和逐文件搜索按 UTF-16 码元数。先取完整行的匹配前缀，再裁预览。
  const bytes = Number(match[3]) - 1
  const prefix = Buffer.from(match[4].slice(0, bytes)).subarray(0, bytes)
  return {
    path: match[1].replaceAll('\\', '/'),
    line: Number(match[2]),
    column: prefix.toString('utf8').length + 1,
    text: clip(match[4]),
  }
}

const stats = {
  started: 0,
  succeeded: 0,
  failed: 0,
  cancelled: 0,
  timedOut: 0,
  inFlight: 0,
  git: 0,
  fallback: 0,
  files: 0,
  bytesRead: 0,
  unreadable: 0,
  workerErrors: 0,
}

const waiting = new Set<() => void>()
let busy = false
export function grepStats() {
  return { ...stats, queued: waiting.size, workers: Number(busy) }
}

// 只允许一个逐文件扫描占用匹配线程。排队也计入请求时限，被撤销的请求直接出队。
function acquire(signal: AbortSignal): Promise<boolean> {
  return new Promise(resolve => {
    const start = (): void => {
      waiting.delete(start)
      signal.removeEventListener('abort', start)
      if (signal.aborted) return resolve(false)
      busy = true
      resolve(true)
    }
    if (!busy || signal.aborted) start()
    else {
      waiting.add(start)
      signal.addEventListener('abort', start, { once: true })
    }
  })
}
function release(): void {
  busy = false
  waiting.values().next().value?.()
}

// 主进程和远端 helper 都只有一个打包入口。固定代码不插入查询或文件内容，数据经结构化克隆传递。
// 每个命中立即回报，下一行即使回溯到超时也保留已有结果。
const MATCH_LINES = String.raw`
  const { parentPort, workerData: { pattern, textMax } } = require('node:worker_threads')
  parentPort.on('message', ({ bytes, limit }) => {
    const lines = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8').split(/\r?\n/)
    for (let i = 0; i < lines.length && limit; i++) {
      const text = lines[i], match = pattern.exec(text)
      if (!match) continue
      parentPort.postMessage({ line: i + 1, column: match.index + 1, text: text.length > textMax ? text.slice(0, textMax) + '…' : text })
      limit--
    }
    parentPort.postMessage(null)
  })
`

interface Search {
  signal: AbortSignal
  matches: GrepMatch[]
  query: GrepQuery
  examined: number
  partial: boolean
  truncated: boolean
}

function stopped(s: Search): boolean {
  if (s.matches.length >= GREP_LIMIT) s.truncated = true
  return s.truncated || s.signal.aborted
}

function unavailable(s: Search): void {
  stats.unreadable++
  s.partial = true
}

// 不设 cwd、用 -C：Windows 按裸名启动时会先在 cwd 里找，项目里的 git.exe 不能顶替真正的 git。
async function gitGrep(s: Search, cwd: string, prefix: string): Promise<boolean> {
  const { query, signal, matches } = s
  const usable = await new Promise<boolean>(done => {
    const child = spawn('git', ['-C', cwd, 'check-ignore', '-q', '.'], { windowsHide: true, stdio: 'ignore', signal })
    child.on('error', () => done(false))
    child.on('close', code => done(code === 1))
  })
  if (!usable || signal.aborted) return false
  stats.git++
  return new Promise(done => {
    // 正则用 -P（和 JS 正则最接近）。PCRE 拿到的行带 CRLF 的 \r：(*ANYCRLF) 让 $ 停在 \r 前，和逐个读文件一致
    // shortcut: \s 仍会吃掉行尾 \r（\s+$ 会列出 CRLF 行，预览和替换不改它们），真碰到再在这里剥 \r
    const args = [
      '-c',
      'core.quotepath=false',
      'grep',
      '-n',
      '--column',
      '-I',
      query.regex ? '-P' : '-F',
      '--untracked',
    ]
    if (!query.caseSensitive) args.push('-i')
    if (query.wholeWord) args.push('-w')
    const child = spawn(
      'git',
      ['-C', cwd, ...args, '--no-color', '-e', query.regex ? `(*ANYCRLF)${query.text}` : query.text, '--', '.'],
      { windowsHide: true, signal },
    )

    const prior = matches.length
    let buffer = '',
      settled = false
    const finish = (ok: boolean): void => {
      if (settled) return
      settled = true
      if (!ok && !signal.aborted) matches.length = prior
      done(ok)
    }
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      if (settled || signal.aborted) return
      buffer += chunk
      let end: number
      while ((end = buffer.indexOf('\n')) >= 0) {
        const parsed = parseGitGrepLine(buffer.slice(0, end).replace(/\r$/, ''))
        buffer = buffer.slice(end + 1)
        if (parsed) matches.push({ ...parsed, path: prefix + parsed.path })
        if (stopped(s)) {
          child.kill()
          return finish(true)
        }
      }
    })
    child.stderr.resume()
    child.on('error', () => finish(false))
    child.on('close', code => finish(code === 0 || code === 1))
  })
}

async function walk(s: Search, root: string, prefix: string): Promise<void> {
  stats.fallback++
  if (!(await acquire(s.signal))) return
  let matcher: Worker
  try {
    if (s.signal.aborted) return release()
    matcher = new Worker(MATCH_LINES, {
      eval: true,
      workerData: { pattern: grepPattern(s.query), textMax: TEXT_MAX },
    })
  } catch (error) {
    release()
    stats.workerErrors++
    throw error
  }
  // 慢盘上一个尚未完成的 open/stat 不应继续占用匹配槽。
  matcher.once('exit', release)
  let broken = false
  const fail = (): void => {
    if (!broken && !s.signal.aborted) {
      broken = true
      stats.workerErrors++
      s.truncated = true
      s.partial = true
    }
  }
  matcher.on('error', fail)
  const stop = (): void => {
    void matcher.terminate()
  }
  s.signal.addEventListener('abort', stop, { once: true })
  try {
    const queue = ['']
    for (const dir of queue) {
      if (stopped(s)) return
      let entries
      try {
        entries = await readdir(join(root, dir), { withFileTypes: true })
      } catch {
        unavailable(s)
        continue
      }
      for (const entry of entries) {
        if (stopped(s)) return
        if (entry.name === '.git' || entry.name === 'node_modules') continue
        const path = dir ? dir + '/' + entry.name : entry.name
        if (entry.isDirectory()) queue.push(path)
        if (!entry.isFile()) continue
        if (++s.examined > WALK_FILE_LIMIT) {
          s.truncated = true
          return
        }
        let bytes: Buffer
        try {
          const handle = await open(join(root, path), 'r')
          try {
            const info = await handle.stat()
            if (!info.isFile() || info.size > FILE_LIMIT || stopped(s)) continue
            bytes = Buffer.allocUnsafeSlow(info.size)
            let offset = 0
            while (offset < info.size && !stopped(s)) {
              const n = (await handle.read(bytes, offset, info.size - offset, offset)).bytesRead
              if (!n) break
              offset += n
            }
            stats.bytesRead += offset
            stats.files++
            bytes = bytes.subarray(0, offset)
          } finally {
            await handle.close()
          }
        } catch {
          unavailable(s)
          continue
        }
        if (stopped(s) || bytes.subarray(0, 8000).includes(0)) continue
        await new Promise<void>(resolve => {
          const end = (): void => {
            matcher.off('message', receive)
            matcher.off('exit', end)
            resolve()
          }
          const receive = (hit: Omit<GrepMatch, 'path'> | null): void => {
            if (!hit) return end()
            if (!stopped(s)) s.matches.push({ ...hit, path: prefix + path })
          }
          matcher.on('message', receive)
          matcher.once('exit', end)
          matcher.postMessage({ bytes, limit: GREP_LIMIT - s.matches.length }, [bytes.buffer as ArrayBuffer])
        })
      }
    }
  } finally {
    s.signal.removeEventListener('abort', stop)
    await matcher.terminate()
  }
}

export async function grepFolders(
  folders: [string, string][],
  value: unknown,
  resolveRoot: (path: string) => Promise<string>,
  signal?: AbortSignal,
): Promise<GrepResult> {
  const query = grepQuery(value)
  const controller = new AbortController()
  const s: Search = { signal: controller.signal, matches: [], query, examined: 0, truncated: false, partial: false }
  const cancel = (): void => controller.abort()
  const timer = setTimeout(cancel, DEADLINE_MS)
  stats.started++
  stats.inFlight++
  try {
    const done = new Promise<void>(resolve => s.signal.addEventListener('abort', () => resolve(), { once: true }))
    if (signal?.aborted) cancel()
    else signal?.addEventListener('abort', cancel, { once: true })
    const run = async (): Promise<void> => {
      for (const [path, prefix] of folders) {
        if (stopped(s)) break
        const root = prefix ? await resolveRoot(path).catch(() => null) : await resolveRoot(path)
        if (!root) {
          unavailable(s)
          continue
        }
        if (stopped(s)) break
        if (!(await gitGrep(s, root, prefix)) && !stopped(s)) await walk(s, root, prefix)
      }
    }
    // 慢盘上已发出的系统调用可能还未完成。先停止交付，返回截止前收到的命中。
    await Promise.race([run(), done])
    if (signal?.aborted) {
      stats.cancelled++
      return { matches: [], cancelled: true, truncated: false }
    }
    if (s.signal.aborted) stats.timedOut++
    else stats.succeeded++
    return {
      matches: s.matches.slice(),
      truncated: stopped(s) || s.partial,
      ...(s.partial ? { partial: true } : {}),
    }
  } catch (error) {
    stats.failed++
    throw error
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', cancel)
    stats.inFlight--
  }
}

export function grepWorkspace(root: string, value: unknown, signal?: AbortSignal): Promise<GrepResult> {
  return grepFolders([[root, '']], value, async path => path, signal)
}
