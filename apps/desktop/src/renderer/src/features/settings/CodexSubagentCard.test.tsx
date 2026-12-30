import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { I18nProvider } from '@/i18n/I18nProvider'
import { setCurrentLocale } from '@/i18n/core'

let subagentModel: string | null = 'gpt-6-sol'

vi.mock('@/features/engine', () => ({
  bridge: { setConfig: vi.fn() },
  useEngineState: (sel: (s: unknown) => unknown) =>
    sel({
      config: {
        codex: { subagentModel, subagentEffort: null, subagentAdvisor: null, args: ['-c', 'agents.max_threads=7'] },
      },
    }),
}))
vi.mock('@/features/engine/catalog', () => ({
  useEngineCatalog: () => ({
    models: [{ id: 'gpt-6-sol', label: 'Sol', efforts: ['low'], inputModalities: ['text'], isDefault: false }],
    outputStyles: [],
    currentOutputStyle: null,
  }),
}))
// 登录了平台、有一条 Codex 能用的线路（没有 sol），还有一个自定义接口（有 sol）
vi.mock('@/features/account/platform', async importOriginal => ({
  ...(await importOriginal<object>()),
  usePlatformCatalog: () => ({
    email: 'me@example.com',
    groups: [
      {
        id: '1',
        name: '默认分组',
        models: ['gpt-6-terra'],
        supported_engines: ['codex'],
        rate_multiplier: 1,
        modelsError: null,
      },
    ],
    loaded: true,
    error: null,
  }),
}))
vi.mock('@/features/account/providers', async importOriginal => ({
  ...(await importOriginal<object>()),
  useProviders: () => ({
    providers: [{ id: 'p1', name: '公司网关', protocol: 'responses', models: [{ id: 'gpt-6-sol' }] }],
    loaded: true,
  }),
}))

import { CodexSubagentCard } from './CodexSubagentCard'

afterEach(() => {
  vi.unstubAllGlobals()
  setCurrentLocale('zh-CN')
  subagentModel = 'gpt-6-sol'
})

const render = (): string => {
  vi.stubGlobal('localStorage', { getItem: () => 'zh-CN', setItem: () => undefined })
  return renderToStaticMarkup(
    <I18nProvider>
      <CodexSubagentCard onError={() => {}} />
    </I18nProvider>,
  )
}

describe('Codex 子智能体卡：各来源用不用得上（docs/ui/codex-subagent-model.md §10）', () => {
  it('选了模型：自有、平台、每个接口各一行，没有的写跟着主会话', () => {
    const html = render()
    expect(html).toContain('现在用 gpt-6-sol 时')
    expect(html).toContain('自有账号')
    expect(html).toContain('像素星空平台')
    expect(html).toContain('自定义接口「公司网关」')
    expect(html.match(/data-reach="all"/g)).toHaveLength(2)
    expect(html.match(/data-reach="none"/g)).toHaveLength(1)
    expect(html).toContain('这里没有这个模型，子智能体跟着主会话')
  })

  it('跟随主会话：不列各来源', () => {
    subagentModel = null
    const html = render()
    expect(html).not.toContain('data-source-reach')
    expect(html).toContain('子代理最大并发数')
    expect(html).toContain('value="7"')
  })
})
