// 存在 localStorage 里的小设置，另一个窗口（比如独立的设置窗口）或云同步改了之后让这边重新读。
// 浏览器只在「别的窗口」写入时发 storage 事件；云同步写回时自己补一个（settings/sync/registry.ts）。
// 只读不写：收到事件后别再写回 localStorage，免得两个窗口来回通知。

import { useSyncExternalStore } from 'react'

/** 订阅某个键的变化（key 为 null 是清空了整个存储，也算）；返回取消订阅 */
export function onStoredChange(key: string, callback: () => void): () => void {
  if (typeof window === 'undefined') return () => undefined
  const listener = (event: StorageEvent): void => {
    if (event.storageArea !== localStorage || (event.key !== key && event.key !== null)) return
    callback()
  }
  window.addEventListener('storage', listener)
  return () => window.removeEventListener('storage', listener)
}

/** 读 JSON 值；没有、读不出来、存储不可用都用 initial */
export function readStoredJson<T>(key: string, initial: T): T {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null') ?? initial
  } catch {
    return initial
  }
}

/** 读布尔开关（存的是 'true'）；没有存过用 fallback */
export function readStoredFlag(key: string, fallback = false): boolean {
  try {
    const raw = localStorage.getItem(key)
    return raw === null ? fallback : raw === 'true'
  } catch {
    return fallback
  }
}

/** 多处使用同一开关时，窗口内共享状态，窗口间通过 storage 事件同步。 */
export function storedFlag(key: string, fallback = false) {
  let value = typeof window === 'undefined' ? fallback : readStoredFlag(key, fallback)
  const listeners = new Set<() => void>()
  let stop: (() => void) | undefined
  function update(next: boolean) {
    if (next === value) return
    value = next
    listeners.forEach(listener => listener())
  }
  function subscribe(listener: () => void) {
    if (!stop) {
      stop = onStoredChange(key, () => update(readStoredFlag(key, fallback)))
      value = readStoredFlag(key, value)
    }
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
      if (listeners.size) return
      stop?.()
      stop = undefined
    }
  }
  return {
    useValue() {
      return useSyncExternalStore(
        subscribe,
        () => value,
        () => fallback,
      )
    },
    set(next: boolean) {
      if (next === value) return
      try {
        localStorage.setItem(key, String(next))
      } catch {
        /* 存储不可用时，本次仍然生效 */
      }
      update(next)
    },
  }
}
