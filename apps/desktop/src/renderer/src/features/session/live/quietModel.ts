// 运行中「为什么没动静」（docs/ui/session-stall.md §2）：纯函数，LiveStatusLine 和测试共用。
// 只看对话里已有的条目：引擎没给「进程活着」这类信号，不猜
import type { Item } from '@pixelsky/protocol'
import { currentStep } from './currentStep'

/** 这么久没动静才说 */
export const QUIET_SHOW_MS = 30_000
/** 等模型 / 模型在思考超过这么久变橙（工具跑得久很常见，不变橙） */
export const QUIET_WARN_MS = 120_000

export type QuietReason = 'command' | 'agent' | 'tool' | 'thinking' | 'model'

/** 条目有多少内容（文字、输出变长都算动静） */
function sizeOf(item: Item): number {
  switch (item.kind) {
    case 'assistant':
    case 'reasoning':
      return item.text.length
    case 'command':
    case 'tool':
      return item.output.length
    case 'todo':
      return item.steps.filter(s => s.status === 'completed').length
    default:
      return 0
  }
}

const statusOf = (item: Item): string => ('status' in item ? String(item.status) : '')

/**
 * 这一轮现在的样子：新条目、最后几条的内容变长或状态变化、在跑的个数变化都会变。
 * 用它当计时的 key：key 一变就从 0 重新数。带上轮次 id：一轮刚开始还没有条目时各轮的样子一样，
 * 不带就会接着很久以前那一轮的起点数
 */
export function activityKey(items: readonly Item[], turnId: string | null = null): string {
  let running = 0
  for (const item of items) if (statusOf(item) === 'running') running++
  const tail = items
    .slice(-3)
    .map(item => `${item.id}:${statusOf(item)}:${sizeOf(item)}`)
    .join(',')
  return `${turnId ?? ''}|${items.length}|${running}|${tail}`
}

/** 没动静时在等什么：有在跑的一步按它说；在思考说思考；都没有就是在等模型回复 */
export function quietReason(items: readonly Item[]): QuietReason {
  const step = currentStep(items)?.item
  if (!step) return 'model'
  if (step.kind === 'reasoning') return 'thinking'
  if (step.kind === 'command') return 'command'
  if (step.kind === 'tool' && step.tool === 'task') return 'agent'
  return 'tool'
}

export const quietWarn = (reason: QuietReason, ms: number): boolean =>
  (reason === 'model' || reason === 'thinking') && ms >= QUIET_WARN_MS
