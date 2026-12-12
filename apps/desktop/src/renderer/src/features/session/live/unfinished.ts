import { useSyncExternalStore } from 'react'
import type { PlanLeft } from '@pixelsky/protocol'

// 「没做完」点了「算做完了」的记录（docs/ui/session-stall.md §3）：按「会话 id + 那份待办的条目 id」记在本机，
// 对话末尾的卡片和侧栏标记都看它。所有窗口共用，留最近 200 条
export const PLAN_DONE_KEY = 'pixelsky.planDone.v1'
const LIMIT = 200

const listeners = new Set<() => void>()
let cache: { raw: string | null; keys: ReadonlySet<string> } = { raw: null, keys: new Set() }
let fallback: string[] = []

const keyOf = (sessionId: string, itemId: string): string => `${sessionId}\n${itemId}`

function readRaw(): string | null {
  try {
    if (!window.pixelsky?.demo) return localStorage.getItem(PLAN_DONE_KEY)
  } catch {
    // 存储不可用时用本窗口内的记录
  }
  return JSON.stringify(fallback)
}

function snapshot(): ReadonlySet<string> {
  const raw = readRaw()
  if (raw === cache.raw) return cache.keys
  let list: unknown = []
  try {
    list = raw ? JSON.parse(raw) : []
  } catch {
    list = []
  }
  const keys = new Set(Array.isArray(list) ? list.filter((k): k is string => typeof k === 'string') : [])
  cache = { raw, keys }
  return keys
}

/** 记下「算做完了」 */
export function dismissPlan(sessionId: string, itemId: string): void {
  const list = [...snapshot()].filter(k => k !== keyOf(sessionId, itemId))
  list.push(keyOf(sessionId, itemId))
  const kept = list.slice(-LIMIT)
  fallback = kept
  try {
    if (!window.pixelsky?.demo) localStorage.setItem(PLAN_DONE_KEY, JSON.stringify(kept))
  } catch {
    // 本次仍然生效（fallback）
  }
  listeners.forEach(fn => fn())
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn)
  const onStorage = (event: StorageEvent): void => {
    if (event.storageArea === localStorage && (event.key === PLAN_DONE_KEY || event.key === null)) fn()
  }
  window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(fn)
    window.removeEventListener('storage', onStorage)
  }
}

export function useDismissedPlans(): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, snapshot, () => cache.keys)
}

/** 这个会话现在算不算「没做完」：记录里有、没点过「算做完了」 */
export function openPlanLeft(
  sessionId: string,
  planLeft: PlanLeft | null | undefined,
  dismissed: ReadonlySet<string>,
): PlanLeft | null {
  return planLeft && planLeft.left > 0 && !dismissed.has(keyOf(sessionId, planLeft.itemId)) ? planLeft : null
}
