import { useSyncExternalStore } from 'react'
import { storageSubscription } from './storageSubscription'

const KEY = 'pixelsky.browserPill.visible'
// 存储写入失败时，本窗口仍采用刚选的值。
let override: boolean | undefined
const { subscribe, notify } = storageSubscription(event => {
  if (event.storageArea !== localStorage || (event.key !== KEY && event.key !== null)) return
  override = undefined
  notify()
})

export function browserPillVisible(): boolean {
  if (override !== undefined) return override
  try {
    return localStorage.getItem(KEY) !== 'false'
  } catch {
    return true
  }
}

export function setBrowserPillVisible(visible: boolean): void {
  try {
    if (visible) localStorage.removeItem(KEY)
    else localStorage.setItem(KEY, 'false')
    override = undefined
  } catch {
    override = visible
  }
  notify()
}

export function useBrowserPillVisible(): boolean {
  return useSyncExternalStore(subscribe, browserPillVisible, () => true)
}
