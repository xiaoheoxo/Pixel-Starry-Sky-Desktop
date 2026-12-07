import { describe, expect, it } from 'vitest'
import { fastFactor } from '../src/host/usage'

describe('Fast 计费倍数', () => {
  it('只有 Codex 开了 Fast 按 2 倍估算；别的引擎、没开的不变', () => {
    expect(fastFactor({ engine: 'codex', fast: true })).toBe(2)
    expect(fastFactor({ engine: 'codex', fast: false })).toBe(1)
    expect(fastFactor({ engine: 'claude', fast: true })).toBe(1)
  })
})
