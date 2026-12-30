import { isSubagentWork, type Item } from '@pixelsky/protocol'
import { turnRevisions } from '@/features/coding/ai/turnChangesModel'
import { historyVersion } from '@/features/engine/itemStream'
import { repeatedModels } from '../turnStatsData'
import { turnWindow, type TurnWindow } from './currentStep'
import { turnStarts } from './transcriptWindow'

// 按整段历史算的四项只依赖用户消息、统计和已完成的改动。保持和编辑器里的 turnRevisions 同源。
export function buildHistory(items: readonly Item[]) {
  const ends = new Map<string, number>()
  let start: number | null = null
  const stats: Extract<Item, { kind: 'turn_stats' }>[] = []
  for (const it of items) {
    if (it.kind === 'user' && it.mode !== 'guidance') start = it.createdAt
    else if (it.kind === 'turn_stats') {
      stats.push(it)
      if (start) ends.set(it.id, start + (it.usage.durationMs || 0))
    }
  }
  return { starts: turnStarts(items), ends, repeats: repeatedModels(stats), revisions: turnRevisions(items) }
}

const history = new WeakMap<object, ReturnType<typeof buildHistory>>()
export function transcriptHistory(items: readonly Item[]) {
  const version = historyVersion(items)
  let result = history.get(version)
  if (!result) {
    result = buildHistory(items)
    history.set(version, result)
  }
  return result
}

// 子代理的工具不可能是轮次边界。只为压缩状态找最后一条，为状态行过滤当前轮。
export function lastVisible(items: readonly Item[], box: boolean): Item | undefined {
  return box ? items.findLast(it => !isSubagentWork(it)) : items.at(-1)
}
export function visibleTurn(items: readonly Item[], turnId: string | null, box: boolean): TurnWindow {
  const turn = turnWindow(items, turnId)
  return box ? { ...turn, items: turn.items.filter(it => !isSubagentWork(it)) } : turn
}
