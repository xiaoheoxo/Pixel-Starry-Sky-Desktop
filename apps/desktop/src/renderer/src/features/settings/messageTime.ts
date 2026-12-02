// 消息时间（docs/ui/message-time-mockup.html）：鼠标移到你发的消息上时显示发送的日期时间。默认关，保存在本机，多窗口同步。
// 回复下方统计里的「日期时间」是另一项（replyStats.ts 的 time）；两处共用这里的写法
import { useSyncExternalStore } from 'react'
import { getLocale, tr } from '../../i18n/core'
import { onStoredChange, readStoredFlag } from './storedValue'

export const MESSAGE_TIME_KEY = 'pixelsky.message-time'

let shown = typeof window === 'undefined' ? false : readStoredFlag(MESSAGE_TIME_KEY)
const listeners = new Set<() => void>()
const notify = (): void => listeners.forEach(listener => listener())

export function setMessageTime(next: boolean): void {
  if (next === shown) return
  shown = next
  try {
    localStorage.setItem(MESSAGE_TIME_KEY, String(shown))
  } catch {
    /* 存储不可用时，本次仍然生效 */
  }
  notify()
}

let stop: (() => void) | null = null
function subscribe(listener: () => void): () => void {
  stop ??= onStoredChange(MESSAGE_TIME_KEY, () => {
    const next = readStoredFlag(MESSAGE_TIME_KEY)
    if (next === shown) return
    shown = next
    notify()
  })
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size) return
    stop?.()
    stop = null
  }
}

export function useMessageTime(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => shown,
    () => false,
  )
}

const two = (n: number): string => String(n).padStart(2, '0')
const dayOf = (d: Date): number => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()

/** 今天只写时间「09:12」，昨天「昨天 20:40」，更早「11-18 15:03」，不是今年的带年份「2025-11-18 15:03」 */
export function shortDateTime(at: number, now = Date.now()): string {
  const d = new Date(at),
    n = new Date(now)
  const clock = `${two(d.getHours())}:${two(d.getMinutes())}`
  if (dayOf(d) === dayOf(n)) return clock
  if (dayOf(d) === dayOf(new Date(n.getFullYear(), n.getMonth(), n.getDate() - 1)))
    return `${tr('channels.yesterday')} ${clock}`
  const date = `${two(d.getMonth() + 1)}-${two(d.getDate())}`
  return `${d.getFullYear() === n.getFullYear() ? '' : `${d.getFullYear()}-`}${date} ${clock}`
}

/** 悬停提示里的完整写法：2026年12月2日星期三 20:40:39 */
export function fullDateTime(at: number): string {
  return new Intl.DateTimeFormat(getLocale(), { dateStyle: 'full', timeStyle: 'medium' }).format(new Date(at))
}
