// 概况 › 后台任务（docs/ui/overview-tasks.md）：任务数据里没有开始时间，也不留已结束的任务，这里补两样：
// ① 每个任务第一次出现在会话快照里的时间（应用开着时和真正的开始时间差不了多少），算「跑了多久」用；
// ② 从对话里的结束提示数出这个会话已结束、失败的后台任务。
import type { Item, NoticeTask } from '@pixelsky/protocol'
import { getEngineState, subscribeEngine } from '@/features/engine/store'
import { tr } from '@/i18n/core'

const seen = new Map<string, number>()
const key = (sessionId: string, taskId: string): string => `${sessionId}:${taskId}`

/**
 * 按现在各会话的任务更新记录：新出现的记下时间，不在了的清掉。now 只给测试用。
 * 只清「快照还在、任务没了」的：切走的会话快照会被回收（D123），那时任务多半还在跑，记录要留到快照回来
 */
export function scanTasks(now = Date.now()): void {
  const { snapshots } = getEngineState()
  const alive = new Set<string>()
  for (const [sessionId, snapshot] of Object.entries(snapshots)) {
    for (const task of snapshot?.tasks ?? []) {
      const k = key(sessionId, task.id)
      alive.add(k)
      if (!seen.has(k)) seen.set(k, now)
    }
  }
  for (const k of seen.keys()) if (!alive.has(k) && snapshots[k.slice(0, k.lastIndexOf(':'))]) seen.delete(k)
}
// 模块一加载就跟着快照记，不等概况打开：打开得晚也不会把时间算短
subscribeEngine(() => scanTasks())

/** 这个任务第一次出现的时间；没记到（刚出现还没轮到）时是 null */
export const taskSeenAt = (sessionId: string, taskId: string): number | null => seen.get(key(sessionId, taskId)) ?? null

/** 只到分钟的用时：这一行半分钟刷新一次，不显示跳动的秒数 */
export function coarseDuration(ms: number): string {
  const minutes = Math.floor(ms / 60_000)
  if (minutes < 1) return tr('overview.tasks.underMinute')
  const hours = Math.floor(minutes / 60)
  return hours > 0
    ? tr('overview.tasks.hours', { h: hours, m: minutes % 60 })
    : tr('overview.tasks.minutes', { m: minutes })
}

export interface FinishedTask extends NoticeTask {
  id: string
}

/** 子智能体、编排在概况 › 智能体和智能体追踪里，不算后台任务（docs/ui/overview-agents.md） */
const TASK_KINDS = new Set<NoticeTask['kind']>(['bash', 'monitor'])

/** 这个会话已结束的后台任务（后台命令、监视任务），最新的在前 */
export function finishedTasks(items: readonly Item[] | undefined): FinishedTask[] {
  const out: FinishedTask[] = []
  for (const item of items ?? [])
    if (item.kind === 'notice' && item.task && TASK_KINDS.has(item.task.kind)) out.push({ id: item.id, ...item.task })
  return out.reverse()
}
