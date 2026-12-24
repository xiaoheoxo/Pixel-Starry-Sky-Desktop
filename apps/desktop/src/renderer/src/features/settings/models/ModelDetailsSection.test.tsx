import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { I18nProvider } from '@/i18n/I18nProvider'
import { setCurrentLocale } from '@/i18n/core'
import { modelDetailKey } from '@pixelsky/protocol'

let cloudCatalogState = true
let hiddenModels: string[] = []
let customPrice = true

vi.mock('@/features/model-channels/loginStore', () => ({
  useChannelEngines: () => [{ id: 'codex', status: 'ready' }],
}))

vi.mock('@/features/engine', () => ({
  bridge: {
    setModelDetail: vi.fn(),
    setCloudModelCatalog: vi.fn(),
    modelDisplayReferences: vi.fn(),
  },
  useEngineState: (sel: (s: unknown) => unknown) =>
    sel({
      modelDetails: {
        [modelDetailKey({ channel: 'custom', sourceId: 'relay-1', model: 'gpt-6.2-sol' })]: {
          main: '公司中转主力',
          price: customPrice ? { currency: 'CNY', input: 8, output: 24 } : undefined,
        },
      },
      cloudModelCatalog: cloudCatalogState,
    }),
}))

vi.mock('@/features/engine/catalog', () => ({
  useEngineCatalog: (engine: string) =>
    engine === 'codex'
      ? {
          models: [
            {
              id: 'gpt-6.2-sol',
              label: 'GPT-6.2 Sol',
              efforts: ['low', 'medium', 'high'],
              defaultEffort: 'medium',
              inputModalities: ['text'],
              isDefault: false,
              cloudReference: {
                description: 'Balanced coding model',
                price: { currency: 'USD', input: 2, output: 10 },
              },
            },
          ],
          outputStyles: [],
          currentOutputStyle: null,
        }
      : null,
}))

vi.mock('@/features/account/providers', () => ({
  useProviders: () => ({
    loaded: true,
    providers: [
      {
        id: 'relay-1',
        name: 'MyRelay',
        models: [{ id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', priceRef: 'openai/gpt-6.2-sol' }],
      },
    ],
  }),
}))

vi.mock('@/features/account/platform', () => ({
  usePlatformCatalog: () => ({ groups: [], email: null, loading: false, hiddenModels }),
  platformModels: () => [],
}))

import { ModelDetailsSection } from './ModelDetailsSection'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  setCurrentLocale('zh-CN')
  cloudCatalogState = true
  hiddenModels = []
  customPrice = true
})

function renderSection(): string {
  vi.stubGlobal('localStorage', { getItem: () => 'zh-CN', setItem: () => undefined })
  return renderToStaticMarkup(
    <I18nProvider>
      <ModelDetailsSection />
    </I18nProvider>,
  )
}

describe('ModelDetailsSection', () => {
  it('merges the same model across channels and prioritizes the custom price', () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-11-25T00:00:00Z'))
    const html = renderSection()
    expect(html).toContain('rounded-xl bg-surface shadow-sm')
    expect(html).toContain('自动拉取公开模型说明与参考价')
    expect(html).toContain('模型明细与参考价格')
    expect(html).toContain('已自定义 1 个模型')
    expect(html).toContain('MyRelay')
    expect(html).toContain('ChatGPT')
    expect(html).toContain('gpt-6.2-sol')
    expect(html.match(/data-model-id=/g)).toHaveLength(1)
    expect(html).toContain('公司中转主力')
    expect(html).toContain('¥8')
    expect(html).toContain('¥24')
  })

  it('hides matching subscription and custom models, including the custom count and filter options', () => {
    hiddenModels = ['gpt-6.2-sol']
    const html = renderSection()
    expect(html).not.toContain('data-model-id=')
    expect(html).not.toContain('MyRelay')
    expect(html).not.toContain('ChatGPT')
    expect(html).not.toContain('已自定义')
    expect(html).toContain('均已隐藏')
  })

  it('shows an unexpired offline reference for the selected custom API', () => {
    customPrice = false
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-11-25T00:00:00Z'))
    const html = renderSection()
    expect(html).toContain('$2')
    expect(html).toContain('$10')
  })

  it('does not offer an expired fallback price for the selected custom API', () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-24T00:00:00Z'))
    customPrice = false
    expect(renderSection()).toContain('暂无参考价')
  })

  it('shows offline notice when cloudModelCatalog is disabled', () => {
    cloudCatalogState = false
    const html = renderSection()
    expect(html).toContain('已关闭联网目录拉取')
  })
})
