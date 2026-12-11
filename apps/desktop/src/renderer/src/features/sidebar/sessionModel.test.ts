import { describe, expect, it } from 'vitest'
import { sessionModelText } from './sessionModel'

describe('会话行的模型名', () => {
  it('跟随默认时不写', () => {
    expect(sessionModelText('claude', null)).toBeNull()
    expect(sessionModelText('codex', undefined)).toBeNull()
    expect(sessionModelText('claude', '  ')).toBeNull()
  })

  it('内置简称用简称', () => {
    expect(sessionModelText('claude', 'opus')).toBe('Opus')
  })

  it('完整 id 去掉厂商前缀、claude- 和 [1m]', () => {
    expect(sessionModelText('claude', 'claude-opus-5-5[1m]')).toBe('opus-5-5')
    expect(sessionModelText('codex', 'openrouter/moonshotai/kimi-k3')).toBe('kimi-k3')
  })
})
