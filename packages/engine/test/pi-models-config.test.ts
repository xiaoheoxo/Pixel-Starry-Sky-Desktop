import { describe, expect, it } from 'vitest'
import { piModelsConfig } from '../src/pi/session'

type Models = { models: Array<Record<string, unknown>> }

describe('oh-my-pi 网关模型配置', () => {
  it('直连时不从用户的环境变量创建网关提供方', () => {
    expect(piModelsConfig({ OPENAI_BASE_URL: 'http://x' }, 'gpt')).toBeNull()
  })

  it('默认协议：推理开、收图片', () => {
    const config = piModelsConfig(
      { PIXELSKY_OMP_BASE_URL: 'http://x', PIXELSKY_OMP_MODELS: '["claude-opus-4-7"]' },
      null,
    )
    expect((config?.providers.pixelsky as Models).models[0]).toEqual({
      id: 'claude-opus-4-7',
      reasoning: true,
      input: ['text', 'image'],
    })
  })
})
