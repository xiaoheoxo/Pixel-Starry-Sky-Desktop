// 像素星空的旁聊（docs/ui/rewind-fork-sidechat.md §3）：带着这个会话的上下文单独问一次，不改原会话；没有工具，或只给只读工具（SideLook）。
// Pi 的引擎会话 id 就是会话文件路径：复制一份到临时目录，`-p --session <副本> --no-tools --no-skills` 从 stdin 读问题、
// 回答印在 stdout，问完把副本删掉。主会话可能正在写这个文件，复制时截到最后一个完整的行。
import { spawn } from 'node:child_process'
import { closeSync, ftruncateSync, mkdtempSync, openSync, readSync, writeFileSync, writeSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { viaGateway, type SessionRecord } from '@pixelsky/protocol'
import type { Launcher, SideLook } from '../adapter'
import { IS_WINDOWS, killTree, removeTree } from '../exec'
import { sideToolStep } from '../side-steps'
import { array, object, string, type Message } from './process'
import { GATEWAY_PROVIDER } from './session'

/** 旁聊最长等多久（和 Claude 的一样） */
export const SIDE_TIMEOUT_MS = 5 * 60_000

/**
 * 把会话文件复制成 dest，截到最后一个完整的行；一个完整的行都没有时返回 false。
 * 按字节分块复制，不读成字符串（长会话的文件会超过 V8 字符串上限 512 MB）；
 * 不用 copyFileSync：Windows 上它复制期间独占源文件，主会话这时追加会 EBUSY、丢条目
 */
export function copyCompleteLines(src: string, dest: string): boolean {
  const from = openSync(src, 'r')
  try {
    const to = openSync(dest, 'w')
    try {
      const chunk = Buffer.allocUnsafe(1024 * 1024)
      let size = 0,
        complete = 0
      for (let n; (n = readSync(from, chunk, 0, chunk.length, null)) > 0; size += n) {
        writeSync(to, chunk, 0, n)
        const at = chunk.subarray(0, n).lastIndexOf(10)
        if (at >= 0) complete = size + at + 1
      }
      ftruncateSync(to, complete)
      return complete > 0
    } finally {
      closeSync(to)
    }
  } finally {
    closeSync(from)
  }
}

/**
 * 旁聊用的模型，规则同会话进程的 pickModel：经网关的是 pixelsky/<id>，本机的照记录（provider/id）。
 * 一定要明确指定：Pi 恢复不了会话里的模型时会悄悄换成默认模型、甚至用本机别的密钥（sdk.js findInitialModel）；
 * 指定了找不到就报错。没选过模型时不指定，按会话文件恢复
 */
export function pixelSideModel(record: Pick<SessionRecord, 'model' | 'platform' | 'provider'>): string | null {
  const model = record.model?.trim()
  if (!model) return null
  return viaGateway(record) ? `${GATEWAY_PROVIDER}/${model.replace(/^pixelsky\//, '')}` : model
}

/** 带值的：选工具、加技能；不带值的：关工具。旁聊不能有工具，用户追加的这些去掉 */
const VALUE_ARGS = ['--tools', '-t', '--skill']
const FLAG_ARGS = ['--no-tools', '-nt', '--no-builtin-tools', '-nbt']

/** 用户在设置里追加的启动参数（比如 -e 加的自定义提供方）照带，去掉选工具 / 加技能的 */
export function sideUserArgs(args: readonly string[]): string[] {
  const kept: string[] = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (VALUE_ARGS.includes(arg)) i++
    else if (FLAG_ARGS.includes(arg) || VALUE_ARGS.some(name => arg.startsWith(name + '='))) continue
    else kept.push(arg)
  }
  return kept
}

/** 查网页的两个工具平时要问，旁聊里没人答：放进不用问的名单（approval.ts 的 ALLOW_TOOLS_ENV） */
export const SIDE_WEB_TOOLS = 'web_fetch,web_search'

/**
 * 用户的参数放前面，旁聊自己的放后面（Pi 同一个参数以后面的为准）。
 * images 给了（哪怕是空的）就是能查东西的：--tools 是白名单，写文件、跑命令的不存在；--mode json 才看得到用了哪些工具
 */
export function pixelSideArgs(
  sessionCopy: string,
  model: string | null,
  userArgs: readonly string[] = [],
  images?: readonly string[],
): string[] {
  return [
    ...sideUserArgs(userArgs),
    '-p',
    '--session',
    sessionCopy,
    ...(images
      ? ['--mode', 'json', '--tools', `read,grep,find,ls,${SIDE_WEB_TOOLS}`, '--no-mcp', '--permission-mode', 'default']
      : ['--no-tools']),
    '--no-skills',
    ...(model ? ['--model', model] : []),
    ...(images ?? []).map(path => `@${path}`),
  ]
}

/**
 * 去掉回答前后的空白；没回答时报 stderr 的第一行（Pi 的报错第一行是原因，后面是文档路径之类，
 * 例如「No API key found for the selected model.」）
 */
export function answerOf(stdout: string, stderr: string): string {
  const text = stdout.trim()
  if (text) return text
  const first = stderr.split(/\r?\n/).find(l => l.trim())
  throw new Error(first?.trim().replace(/^Error:\s*/, '') || 'Pixel 没有回答')
}

/** 一条助手消息：说了什么；出错时是原因（omp 的同一种格式，omp/side.ts 也用） */
export function sideMessage(event: Message): { text: string; error: string } | null {
  const message = object(event.message)
  if (event.type !== 'message_end' || message.role !== 'assistant') return null
  const text = array(message.content)
    .map(object)
    .flatMap(part => (part.type === 'text' ? [string(part.text)] : []))
    .join('')
    .trim()
  return { text, error: message.stopReason === 'error' ? string(message.errorMessage) || 'Pixel 没有回答' : '' }
}

/** --mode json 的一行：工具报一步，助手消息交给调用方记（最后一条是回答，中途出错重试过的不算） */
export function sideEvent(event: Message, look: SideLook): ReturnType<typeof sideMessage> {
  if (event.type === 'tool_execution_start') {
    const step = sideToolStep(string(event.toolName), object(event.args))
    if (step) look.step(step)
  }
  return sideMessage(event)
}

export function pixelSideQuestion(opts: {
  launcher: Launcher
  sessionFile: string
  cwd: string
  env: NodeJS.ProcessEnv
  model: string | null
  userArgs?: readonly string[]
  prompt: string
  signal: AbortSignal
  timeoutMs?: number
  look?: SideLook
}): Promise<string> {
  const { signal } = opts
  if (signal.aborted) return Promise.reject(new Error('已停止'))
  const dir = mkdtempSync(join(tmpdir(), 'pixelsky-pixel-side-'))
  const copy = join(dir, 'session.jsonl')
  const cleanup = (): void => {
    // Windows 上进程刚退出时文件可能还被占着：删不掉就留给系统清
    try {
      removeTree(dir)
    } catch {
      // 留下的临时副本无害
    }
  }
  let complete: boolean
  try {
    complete = copyCompleteLines(opts.sessionFile, copy)
  } catch (error) {
    cleanup()
    return Promise.reject(
      new Error(
        (error as NodeJS.ErrnoException).code === 'ENOENT'
          ? '找不到这个对话的会话文件，先在主对话里发一条消息'
          : `复制会话文件失败：${(error as Error).message}`,
      ),
    )
  }
  if (!complete) {
    cleanup()
    return Promise.reject(new Error('先在主对话里发一条消息'))
  }
  const { look } = opts
  let images: string[] | undefined
  try {
    images = look?.images.map((image, i) => {
      const path = join(dir, `image-${i + 1}.${image.mediaType.slice('image/'.length)}`)
      writeFileSync(path, Buffer.from(image.dataBase64, 'base64'))
      return path
    })
  } catch (error) {
    cleanup()
    return Promise.reject(error as Error)
  }
  return new Promise<string>((resolve, reject) => {
    const child = spawn(
      opts.launcher.command,
      [...opts.launcher.args, ...pixelSideArgs(copy, opts.model, opts.userArgs, images)],
      {
        cwd: opts.cwd,
        env: opts.env,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        detached: !IS_WINDOWS,
      },
    )
    let out = '',
      err = '',
      settled = false
    const done = (fn: () => void): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      fn()
    }
    const onAbort = (): void => {
      killTree(child)
      done(() => reject(new Error('已停止')))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    const timer = setTimeout(() => {
      killTree(child)
      done(() => reject(new Error('旁聊超时（5 分钟）')))
    }, opts.timeoutMs ?? SIDE_TIMEOUT_MS)
    child.stdout.setEncoding('utf8')
    let last: ReturnType<typeof sideMessage> = null
    child.stdout.on('data', (d: string) => {
      out += d
      if (!look) return
      const lines = out.split('\n')
      out = lines.pop()!
      for (const line of lines)
        try {
          last = sideEvent(object(JSON.parse(line)), look) ?? last
        } catch {
          // 不是 JSON 的输出（扩展打印的）不管
        }
    })
    child.stderr.on('data', (d: Buffer) => (err = (err + d.toString('utf8')).slice(-4000)))
    child.stdin.on('error', () => undefined)
    child.on('error', e => {
      cleanup()
      done(() => reject(e))
    })
    child.on('close', () => {
      cleanup()
      done(() => {
        try {
          if (last?.error) throw new Error(last.error)
          resolve(answerOf(look ? (last?.text ?? '') : out, err))
        } catch (e) {
          reject(e)
        }
      })
    })
    child.stdin.end(opts.prompt)
  })
}
