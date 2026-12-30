import { useSyncExternalStore } from 'react'
import { storageSubscription } from './storageSubscription'

const KEY = 'pixelsky.codex.prediction.v1'
export const delays = [300, 500, 800, 1200, 2000]
export const minimums = [2, 4, 6, 10, 20]
export const limits = [3, 5, 10, 20, 30]

function parse(raw: string | null) {
  let stored: Record<string, unknown> = {}
  try {
    stored = JSON.parse(raw ?? '{}') ?? {}
  } catch {
    /* 默认不开启 */
  }
  return {
    next: stored.next === true,
    inline: stored.inline === true,
    model: typeof stored.model === 'string' && stored.model.length <= 200 ? stored.model : '',
    delay: delays.find(n => n === stored.delay) ?? 500,
    minimum: minimums.find(n => n === stored.minimum) ?? 4,
    perMinute: limits.find(n => n === stored.perMinute) ?? 10,
  }
}
let cached: string | null = null
let settings = parse(null)
// 没有输入框或设置页挂载时不监听 storage，重订和真正发出草稿前都从本机核对。
export function predictionSettings() {
  let raw: string | null = null
  try {
    raw = localStorage.getItem(KEY)
  } catch {
    /* 无法核对时按关闭处理 */
  }
  if (raw !== cached) {
    cached = raw
    settings = parse(raw)
  }
  return settings
}

const { subscribe, notify } = storageSubscription(event => {
  if (event.storageArea === localStorage && (event.key === KEY || event.key === null)) {
    notify()
  }
})

export function setPrediction(patch: Partial<typeof settings>) {
  const next = { ...predictionSettings(), ...patch }
  try {
    localStorage.setItem(KEY, JSON.stringify(next))
  } catch {
    // 写入失败仍允许本窗口关闭，不在未保存的情况下开启。
    settings = { ...next, inline: false, next: false }
  }
  notify()
}

export function usePredictionSettings() {
  return useSyncExternalStore(subscribe, predictionSettings, predictionSettings)
}
