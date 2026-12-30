import { afterEach, expect, it, vi } from 'vitest'
import { storageSubscription } from './storageSubscription'
import { predictionSettings, setPrediction } from './prediction'
import { requestSubagentsPlace, takeSubagentsPlace, SUBAGENTS_PLACE_EVENT } from '../session/subagentButtonPrefs'

afterEach(() => vi.unstubAllGlobals())

it('输入框卸载期间另一窗口关掉补全，重挂或调整延迟时不会重新开启', () => {
  let value = JSON.stringify({ inline: true, next: true })
  vi.stubGlobal('localStorage', {
    getItem: () => value,
    setItem: (_key: string, raw: string) => {
      value = raw
    },
  })
  const active = predictionSettings()
  expect(active.inline).toBe(true)
  expect(predictionSettings()).toBe(active)
  value = JSON.stringify({ inline: false, next: true })
  expect(predictionSettings()).not.toBe(active)
  expect(predictionSettings().inline).toBe(false)
  value = JSON.stringify({ inline: false, next: false })
  setPrediction({ delay: 800 })
  expect(JSON.parse(value)).toMatchObject({ inline: false, next: false, delay: 800 })
})

it('一项设置只挂一个跨窗监听，支持离开后重订', () => {
  const target = new EventTarget()
  vi.stubGlobal('window', target)
  const attach = vi.spyOn(target, 'addEventListener'),
    detach = vi.spyOn(target, 'removeEventListener')
  const onStorage = vi.fn(),
    first = vi.fn(),
    second = vi.fn()
  const { subscribe, notify } = storageSubscription(onStorage)
  const offA = subscribe(first),
    offB = subscribe(second)
  expect(attach).toHaveBeenCalledTimes(1)
  target.dispatchEvent(new Event('storage'))
  expect(onStorage).toHaveBeenCalledTimes(1)
  offA()
  notify()
  expect(first).not.toHaveBeenCalled()
  expect(second).toHaveBeenCalledTimes(1)
  offB()
  offB()
  expect(detach).toHaveBeenCalledTimes(1)
  target.dispatchEvent(new Event('storage'))
  expect(onStorage).toHaveBeenCalledTimes(1)
  const stop = subscribe(first)
  expect(attach).toHaveBeenCalledTimes(2)
  stop()
})

it.each(['chat', 'omp', 'pixel'] as const)('子智能体入口 %s 同窗通知、独立窗口只读一次', place => {
  const data = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => data.set(k, v),
    removeItem: (k: string) => data.delete(k),
  })
  const target = new EventTarget()
  vi.stubGlobal('window', target)
  const moved = vi.fn()
  target.addEventListener(SUBAGENTS_PLACE_EVENT, moved)
  requestSubagentsPlace(place)
  expect(moved).toHaveBeenCalledOnce()
  expect(takeSubagentsPlace()).toBe(place)
  expect(takeSubagentsPlace()).toBeNull()
})
