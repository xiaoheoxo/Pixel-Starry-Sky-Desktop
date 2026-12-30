import { afterEach, expect, it, vi } from 'vitest'
vi.mock('@/data', () => ({ isDemo: false }))
afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
})
it('模型分组显示只影响本组，重开仍记得其他组的隐藏项', async () => {
  const data = new Map<string, string>()
  vi.stubGlobal('window', { addEventListener: () => {} })
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => data.set(k, v),
  })
  const store = await import('./platform')
  store.setModelsHidden(['old', 'new', 'another'], true)
  store.setModelsHidden(['old', 'new'], false)
  expect(store.getPlatformState().hiddenModels).toEqual(['another'])
  store.setModelsHidden(['old'], true)
  vi.resetModules()
  const reloaded = await import('./platform')
  expect(reloaded.getPlatformState().hiddenModels).toEqual(['another', 'old'])
})
