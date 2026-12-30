import { afterEach, expect, it, vi } from 'vitest'
import { browserPillVisible, setBrowserPillVisible } from './browserPillVisibility'

afterEach(() => vi.unstubAllGlobals())

it('默认显示，关闭后重启仍隐藏，重新打开后恢复默认', async () => {
  const data = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
  })
  expect(browserPillVisible()).toBe(true)
  setBrowserPillVisible(false)
  vi.resetModules()
  const reloaded = await import('./browserPillVisibility')
  expect(reloaded.browserPillVisible()).toBe(false)
  reloaded.setBrowserPillVisible(true)
  expect(data.size).toBe(0)
  expect(browserPillVisible()).toBe(true)
})

it('保存失败时仍能在当前窗口切换', () => {
  vi.stubGlobal('localStorage', {
    getItem: () => null,
    removeItem: vi.fn(),
    setItem: () => {
      throw new Error('quota')
    },
  })
  setBrowserPillVisible(false)
  expect(browserPillVisible()).toBe(false)
  setBrowserPillVisible(true)
  expect(browserPillVisible()).toBe(true)
})
