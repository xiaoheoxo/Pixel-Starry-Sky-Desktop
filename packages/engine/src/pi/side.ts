// 旁聊只复制会话文件中已经写完的行，不修改主会话。
import { closeSync, ftruncateSync, openSync, readSync, writeSync } from 'node:fs'
import type { SideLook } from '../adapter'
import { sideToolStep } from '../side-steps'
import { array, object, string, type Message } from './process'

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

/** 一条助手消息：说了什么；出错时是原因（omp 的同一种格式，omp/side.ts 也用） */
export function sideMessage(event: Message): { text: string; error: string } | null {
  const message = object(event.message)
  if (event.type !== 'message_end' || message.role !== 'assistant') return null
  const text = array(message.content)
    .map(object)
    .flatMap(part => (part.type === 'text' ? [string(part.text)] : []))
    .join('')
    .trim()
  return { text, error: message.stopReason === 'error' ? string(message.errorMessage) || 'oh-my-pi 没有回答' : '' }
}

/** --mode json 的一行：工具报一步，助手消息交给调用方记（最后一条是回答，中途出错重试过的不算） */
export function sideEvent(event: Message, look: SideLook): ReturnType<typeof sideMessage> {
  if (event.type === 'tool_execution_start') {
    const step = sideToolStep(string(event.toolName), object(event.args))
    if (step) look.step(step)
  }
  return sideMessage(event)
}
