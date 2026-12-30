import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { I18nProvider } from '@/i18n/I18nProvider'
import { setCurrentLocale } from '@/i18n/core'

type Advisor = {
  evaluator: string | null
  dispatchMode?: 'suggest' | 'force'
  evaluatorPicksModel?: true
  extraModels?: string[]
  models: [string | null, string | null, string | null, (string | null)?]
}
const defaultAdvisor: Advisor = {
  evaluator: 'gpt-6.2-luna',
  dispatchMode: 'suggest',
  evaluatorPicksModel: true,
  extraModels: ['gpt-6.1-terra'],
  models: ['gpt-6.2-luna', 'gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6.2-astra'],
}
let mockAdvisor: Advisor | null = defaultAdvisor

vi.mock('@/features/engine', () => ({
  bridge: { setConfig: vi.fn() },
  useEngineState: (sel: (s: unknown) => unknown) =>
    sel({
      config: { codex: { subagentAdvisor: mockAdvisor } },
      modelDetails: {},
      snapshots: {},
    }),
}))

// 平台线路、自定义接口（docs/ui/codex-subagent-model.md §10）：这里没登录、没有接口
vi.mock('@/features/account/platform', async importOriginal => ({
  ...(await importOriginal<object>()),
  usePlatformCatalog: () => ({ email: null, groups: [], loaded: true, error: null }),
}))
vi.mock('@/features/account/providers', async importOriginal => ({
  ...(await importOriginal<object>()),
  useProviders: () => ({ providers: [], loaded: true }),
}))

vi.mock('@/features/engine/catalog', () => ({
  useEngineCatalog: () => ({
    models: [
      {
        id: 'gpt-6.2-luna',
        label: 'GPT-6.2 Luna',
        efforts: ['low'],
        defaultEffort: 'low',
        inputModalities: ['text'],
        isDefault: false,
      },
      {
        id: 'gpt-6.2-sol',
        label: 'GPT-6.2 Sol',
        efforts: ['medium'],
        defaultEffort: 'medium',
        inputModalities: ['text'],
        isDefault: false,
      },
      {
        id: 'gpt-6.1-terra',
        label: 'GPT-6.1 Terra',
        efforts: ['high'],
        defaultEffort: 'high',
        inputModalities: ['text'],
        isDefault: false,
      },
      {
        id: 'gpt-6.2-astra',
        label: 'GPT-6.2 Astra',
        efforts: ['xhigh'],
        defaultEffort: 'xhigh',
        inputModalities: ['text'],
        isDefault: true,
      },
    ],
    outputStyles: [],
    currentOutputStyle: null,
  }),
}))

import { AgnesAdvisorCard } from './AgnesAdvisorCard'

afterEach(() => {
  mockAdvisor = defaultAdvisor
  vi.unstubAllGlobals()
  setCurrentLocale('zh-CN')
})

function renderCard(): string {
  vi.stubGlobal('localStorage', { getItem: () => 'zh-CN', setItem: () => undefined })
  return renderToStaticMarkup(
    <I18nProvider>
      <AgnesAdvisorCard />
    </I18nProvider>,
  )
}

describe('AgnesAdvisorCard', () => {
  it('renders a responsive card with 2 dispatch modes, 4 tiers and collapsed advanced settings', () => {
    const html = renderCard()
    expect(html).toContain('rounded-xl bg-surface shadow-sm')
    expect(html).toContain('Agnes 子智能体模型建议')
    expect(html).toContain('建议')
    expect(html).toContain('强制')
    expect(html).not.toContain('旧版')
    expect(html).toContain('轻量任务')
    expect(html).toContain('常规任务')
    expect(html).toContain('困难任务')
    expect(html).toContain('极难任务')
    expect(html).toContain('进阶：让评估模型自主选型与额外候选池')
    expect(html).toContain('已添 1 个')
  })

  it('目录暂时缺少评估模型时仍显示已保存的模型名', () => {
    mockAdvisor = { ...defaultAdvisor, evaluator: 'custom-evaluator-long-id' }
    expect(renderCard()).toContain('>custom-evaluator-long-id</span>')
  })

  it('未配置模型时显示本机规则和四个不发送建议的选项', () => {
    mockAdvisor = { evaluator: null, models: [null, null, null, null] }
    const html = renderCard()
    expect(html).toContain('本机规则')
    expect(html.match(/>不发送建议<\/span>/g)).toHaveLength(4)
  })

  it('hides tier configuration when Agnes is disabled', () => {
    mockAdvisor = null
    const html = renderCard()
    expect(html).toContain('Agnes 子智能体模型建议')
    expect(html).not.toContain('派遣执行方式')
    expect(html).not.toContain('轻量任务')
  })
})
