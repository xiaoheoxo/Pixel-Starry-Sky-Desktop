import { useSyncExternalStore } from 'react'

// 设置 › 对话 › 输入框「自动高度」：开着（默认）没点进去时收成一行、点进去跟着内容长；
// 关掉后高度固定，用拖出来的高度，没拖过就是默认三行
export const COMPOSER_AUTO_HEIGHT_KEY = 'pixelsky.composer-auto-height'

function read(): boolean {
  try {
    return localStorage.getItem(COMPOSER_AUTO_HEIGHT_KEY) !== 'off'
  } catch {
    return true
  }
}
let on = read()
const listeners = new Set<() => void>()
export function setComposerAutoHeight(next: boolean): void {
  const changed = on !== next
  on = next
  try {
    if (next) localStorage.removeItem(COMPOSER_AUTO_HEIGHT_KEY)
    else localStorage.setItem(COMPOSER_AUTO_HEIGHT_KEY, 'off')
  } catch {
    /* 本次仍然生效 */
  }
  if (changed) listeners.forEach(fn => fn())
}
function onStorage(event: StorageEvent): void {
  if (event.storageArea !== localStorage || (event.key !== COMPOSER_AUTO_HEIGHT_KEY && event.key !== null)) return
  const next = read()
  if (next === on) return
  on = next
  listeners.forEach(fn => fn())
}
function subscribe(fn: () => void): () => void {
  if (!listeners.size) window.addEventListener('storage', onStorage)
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
    if (!listeners.size) window.removeEventListener('storage', onStorage)
  }
}
export function useComposerAutoHeight(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => on,
    () => true,
  )
}
