// 用户改 AI 的任务清单（docs/ui/feature-gaps-batch1.md §2）：勾完成、跳过、加一条，先攒着，点「告诉 AI」才发。
// 按「会话 + 计划条目 id」记在内存里；AI 换了计划（步骤文字变了）攒着的就作废，以 AI 的为准
import { useSyncExternalStore } from 'react'
import type { TodoStep } from '@pixelsky/protocol'
import { tr } from '../../../i18n/core'

export interface PlanEdits {
  /** 改的时候计划的样子（步骤文字）；对不上就作废 */
  sig: string
  done: number[]
  skipped: number[]
  added: string[]
  /** 已经告诉 AI 了：标记留着直到 AI 换计划，底部不再催 */
  sent?: boolean
}

export const planSig = (steps: readonly TodoStep[]): string => steps.map(s => s.text).join('\n')
export const planEditKey = (sessionId: string, planId: string): string => `${sessionId}\n${planId}`

const store = new Map<string, PlanEdits>()
const listeners = new Set<() => void>()
const MAX = 50

export function setPlanEdits(key: string, edits: PlanEdits | null): void {
  store.delete(key)
  if (edits && editCount(edits) > 0) store.set(key, edits)
  while (store.size > MAX) store.delete(store.keys().next().value!)
  listeners.forEach(fn => fn())
}

/** 发完（await 之后）标「已告诉 AI」：期间又改过就不标，新改的还没告诉 AI */
export function markSent(key: string, told: PlanEdits): void {
  if (store.get(key) === told) setPlanEdits(key, { ...told, sent: true })
}

const subscribe = (fn: () => void): (() => void) => {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/** 这份计划攒着的改动；AI 改过步骤文字的不算 */
export function usePlanEdits(key: string | null, steps: readonly TodoStep[]): PlanEdits | null {
  const read = (): PlanEdits | null => (key ? (store.get(key) ?? null) : null)
  const edits = useSyncExternalStore(subscribe, read, read)
  return edits && edits.sig === planSig(steps) ? edits : null
}

export const emptyEdits = (steps: readonly TodoStep[]): PlanEdits => ({
  sig: planSig(steps),
  done: [],
  skipped: [],
  added: [],
})

export const editCount = (e: PlanEdits): number => e.done.length + e.skipped.length + e.added.length

const without = (list: number[], i: number): number[] => list.filter(x => x !== i)

/** 勾完成 / 跳过：再点一次取消；两者互斥 */
export function toggleMark(e: PlanEdits, i: number, mark: 'done' | 'skipped'): PlanEdits {
  const other = mark === 'done' ? 'skipped' : 'done'
  const on = e[mark].includes(i)
  return {
    ...e,
    sent: false,
    [mark]: on ? without(e[mark], i) : [...e[mark], i].sort((a, b) => a - b),
    [other]: without(e[other], i),
  }
}

export const addStep = (e: PlanEdits, text: string): PlanEdits => ({ ...e, sent: false, added: [...e.added, text] })

export const removeAdded = (e: PlanEdits, j: number): PlanEdits => ({
  ...e,
  sent: false,
  added: e.added.filter((_, k) => k !== j),
})

/** 发给 AI 的那条消息 */
export function planEditMessage(steps: readonly TodoStep[], e: PlanEdits): string {
  const lines = [tr('session.planEdit.msg.head')]
  for (const i of e.done) if (steps[i]) lines.push(tr('session.planEdit.msg.done', { text: steps[i].text }))
  for (const i of e.skipped) if (steps[i]) lines.push(tr('session.planEdit.msg.skip', { text: steps[i].text }))
  for (const text of e.added) lines.push(tr('session.planEdit.msg.add', { text }))
  return lines.join('\n')
}
