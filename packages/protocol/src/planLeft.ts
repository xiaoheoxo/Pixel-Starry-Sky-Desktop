// 一轮正常结束时计划还剩几步没做（docs/ui/session-stall.md §3）：宿主写进 turn_completed 事件和会话记录，界面的卡片也用它
import type { Item } from './types/item'

export interface PlanLeft {
  /** 那份待办的条目 id（「算做完了」按它记） */
  itemId: string
  /** 没勾完的步数 */
  left: number
  total: number
  /** 进行中的那一步；没有进行中的就是第一条没做的 */
  next: string | null
}

/** 开始新一轮的用户消息：引导、断线重连 / 额度恢复后自动发的「继续」、没送达的都不算（和 progressData 的 isTurnStart 同一个规则） */
const isTurnStart = (item: Item): boolean =>
  item.kind === 'user' && item.mode !== 'guidance' && item.reconnect === undefined && !item.dismissed

/** 最近一轮里最新的待办还有没勾完的步骤（上一轮带过来的 carried 不算）；这一轮没有待办或都勾完了为 null */
export function turnPlanLeft(items: readonly Item[]): PlanLeft | null {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]
    if (isTurnStart(item)) return null
    if (item.kind !== 'todo' || item.steps.length === 0) continue
    const rest = item.steps.filter(s => s.status !== 'completed')
    if (!rest.length) return null
    const next = rest.find(s => s.status === 'in_progress') ?? rest[0]
    return { itemId: item.id, left: rest.length, total: item.steps.length, next: next.text.trim() || null }
  }
  return null
}
