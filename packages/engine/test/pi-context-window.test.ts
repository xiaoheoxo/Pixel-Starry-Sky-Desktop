import { describe, expect, it } from 'vitest'
import { piAutoWindow, piWindow } from '../src/pi/context-window'
import { piModelsConfig } from '../src/pi/session'

const platform = { platform: { groupId: '1', account: 'a@b.c' }, provider: null }
const custom = { platform: null, provider: { id: 'ds', name: 'DeepSeek' } }

describe('oh-my-pi 经网关时的上下文窗口', () => {
  it('按系列自动定：Claude、DeepSeek 1M，Codex（GPT）、Grok 500K，认不出的交给 Pi', () => {
    expect(piAutoWindow('claude-opus-4-7')).toBe(1_000_000)
    expect(piAutoWindow('claude-some-new-model')).toBe(1_000_000)
    expect(piAutoWindow('deepseek-v4.1-flash')).toBe(1_000_000)
    expect(piAutoWindow('gpt-5.9-codex')).toBe(500_000)
    expect(piAutoWindow('grok-4.2')).toBe(500_000)
    expect(piAutoWindow('kimi-k2')).toBeNull()
  })

  it('官方表里更小的老模型取官方值', () => {
    expect(piAutoWindow('claude-haiku-4-5')).toBe(200_000)
    expect(piAutoWindow('claude-sonnet-4-5')).toBe(200_000)
    expect(piAutoWindow('gpt-5.3-codex')).toBe(272_000)
  })

  it('云端线路：设置里填的优先（不算猜的），没填按系列猜', () => {
    const windows = { platform: { 'gpt-5.5': 300_000 }, self: { 'gpt-5.5': 100_000 } }
    expect(piWindow(platform, 'gpt-5.5', windows)).toBe(300_000)
    expect(piWindow(platform, 'grok-4', windows)).toBe(500_000)
    expect(piWindow(platform, 'kimi-k2', windows)).toBeNull()
  })

  it('自定义 API 接口里没写窗口时也按系列猜；本机不管', () => {
    const windows = { platform: { 'deepseek-v4.1-flash': 300_000 }, self: {} }
    // 云端线路的设置不套到自定义 API 上
    expect(piWindow(custom, 'deepseek-v4.1-flash', windows)).toBe(1_000_000)
    expect(piWindow({ platform: null, provider: null }, 'gpt-5.5', windows)).toBeNull()
  })

  it('piModelsConfig：只给没写窗口的模型补上', () => {
    const config = piModelsConfig(
      {
        PIXELSKY_OMP_BASE_URL: 'http://x',
        PIXELSKY_OMP_MODELS: JSON.stringify([{ id: 'own', contextWindow: 64_000, input: ['text'] }]),
      },
      'pixelsky/claude-opus-4-7',
      id => piWindow(platform, id, { platform: {}, self: {} }),
    )
    const models = (config?.providers.pixelsky as { models: Array<{ id: string; contextWindow?: number }> }).models
    expect(models.map(m => [m.id, m.contextWindow])).toEqual([
      ['own', 64_000],
      ['claude-opus-4-7', 1_000_000],
    ])
  })

  it('piModelsConfig：Chat 默认只收文字，名字带 vision / vl 的默认能看图；桌面端写明的 input 不动', () => {
    const config = piModelsConfig(
      {
        PIXELSKY_OMP_BASE_URL: 'http://x',
        PIXELSKY_OMP_API: 'openai-completions',
        PIXELSKY_OMP_MODELS: JSON.stringify([
          { id: 'grok-4' },
          { id: 'qwen3-vl-plus' },
          { id: 'grok-code', input: ['text', 'image'] },
        ]),
      },
      null,
    )
    const models = (config?.providers.pixelsky as { models: Array<{ id: string; input: string[] }> }).models
    expect(models.map(m => [m.id, m.input])).toEqual([
      ['grok-4', ['text']],
      ['qwen3-vl-plus', ['text', 'image']],
      ['grok-code', ['text', 'image']],
    ])
  })
})
