import { describe, expect, it } from 'vitest'
import {
  isProviderDraftDirty,
  parseDialogBox,
  splitModelIds,
  mergeLatest,
  parseMultiplierText,
  shouldConfirmClose,
  type ProviderDraft,
} from './providerDraft'

const base = (): ProviderDraft => ({
  template: 'custom',
  name: 'A',
  protocol: 'anthropic',
  baseUrl: 'https://x',
  apiKey: '',
  auth: 'x-api-key',
  models: [{ id: 'm1' }],
  smallModel: null,
  fallback: true,
  multiplier: '',
  headersText: '',
})

describe('自定义 API 对话框的改动检测', () => {
  it('没动过不算改动', () => {
    expect(isProviderDraftDirty(base(), base())).toBe(false)
  })
  it('新填的 Key、模型、请求头都算改动', () => {
    expect(isProviderDraftDirty(base(), { ...base(), apiKey: 'sk-1' })).toBe(true)
    expect(isProviderDraftDirty(base(), { ...base(), models: [{ id: 'm1' }, { id: 'm2' }] })).toBe(true)
    expect(isProviderDraftDirty(base(), { ...base(), models: [{ id: 'm1', contextWindow: 200000 }] })).toBe(true)
    expect(isProviderDraftDirty(base(), { ...base(), headersText: 'X-A: 1' })).toBe(true)
    expect(isProviderDraftDirty(base(), { ...base(), fallback: false })).toBe(true)
  })
  it('只有空白的 Key 不算改动；改回原样也不算', () => {
    expect(isProviderDraftDirty(base(), { ...base(), apiKey: '  ' })).toBe(false)
    const edited = { ...base(), name: 'B' }
    expect(isProviderDraftDirty(base(), edited)).toBe(true)
    expect(isProviderDraftDirty(base(), { ...edited, name: 'A' })).toBe(false)
  })
  it('模型里值为 null / undefined 的字段不算改动', () => {
    const nulled = {
      ...base(),
      models: [{ id: 'm1', contextWindow: null } as unknown as ProviderDraft['models'][number]],
    }
    expect(isProviderDraftDirty(base(), nulled)).toBe(false)
    expect(isProviderDraftDirty(nulled, base())).toBe(false)
  })
})

describe('shouldConfirmClose', () => {
  const run = (o: Partial<Parameters<typeof shouldConfirmClose>[0]> = {}) =>
    shouldConfirmClose({
      initial: base(),
      current: base(),
      newModel: '',
      contextInvalid: false,
      contextDirty: false,
      ...o,
    })
  it('什么都没改：直接关', () => {
    expect(run()).toBe(false)
  })
  it('上下文长度改成无效的 200x 并离开输入框：要确认', () => {
    expect(run({ contextInvalid: true })).toBe(true)
  })
  it('打完 200x 还没离开输入框（Esc）：要确认', () => {
    expect(run({ contextDirty: true })).toBe(true)
  })
  it('上下文长度改成有效的 1M：要确认', () => {
    expect(run({ current: { ...base(), models: [{ id: 'm1', contextWindow: 1_000_000 }] } })).toBe(true)
  })
  it('「新增模型」框里有字：要确认', () => {
    expect(run({ newModel: 'm2' })).toBe(true)
  })
})

describe('费用倍率输入框', () => {
  it('空 = 按 1（null），合法的数照存（0 是免费分组），填错的不收', () => {
    expect(parseMultiplierText('')).toBeNull()
    expect(parseMultiplierText('0')).toBe(0)
    expect(parseMultiplierText(' 0.3 ')).toBe(0.3)
    expect(parseMultiplierText('10')).toBe(10)
    for (const bad of ['-1', '11', 'abc', '0.3x']) expect(parseMultiplierText(bad)).toBeUndefined()
  })
})

describe('mergeLatest：保存前合上别处的改动', () => {
  it('这边没动的字段用最新的，动过的用这边的', () => {
    const initial = base()
    const latest = { ...base(), name: '别处改的名字', fallback: !initial.fallback }
    const current = { ...base(), baseUrl: 'https://example.com/v1' }
    expect(mergeLatest(initial, current, latest)).toEqual({ ...latest, baseUrl: 'https://example.com/v1' })
  })
  it('模型列表：这边没动就用最新的；Key 只看这边填的', () => {
    const initial = base()
    const latest = { ...base(), models: [{ id: 'new-model' }], apiKey: '' }
    const current = { ...base(), apiKey: 'sk-new' }
    const merged = mergeLatest(initial, current, latest)
    expect(merged.models).toEqual([{ id: 'new-model' }])
    expect(merged.apiKey).toBe('sk-new')
  })
})

describe('splitModelIds', () => {
  it('splits on commas, spaces and lines, drops duplicates and existing ones', () => {
    expect(splitModelIds('gpt-5, gpt-5-mini\nqwen3，gpt-5  o3', [{ id: 'o3' }])).toEqual([
      'gpt-5',
      'gpt-5-mini',
      'qwen3',
    ])
    expect(splitModelIds('  ', [])).toEqual([])
  })
})

describe('parseDialogBox', () => {
  it('uses defaults for missing, bad or too small values', () => {
    expect(parseDialogBox(null)).toEqual({ w: 1040, h: 760, max: false })
    expect(parseDialogBox('{"w":600,"h":"x","max":1}')).toEqual({ w: 1040, h: 760, max: false })
    expect(parseDialogBox('{"w":900,"h":500,"max":true}')).toEqual({ w: 900, h: 500, max: true })
  })
})
