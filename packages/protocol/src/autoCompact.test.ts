// 自动压缩触发点的取值（docs/ui/compact-threshold-custom.md §1）
import { describe, expect, it } from 'vitest'
import { autoCompactError } from './util'

describe('autoCompactError', () => {
  it('比例 10–95 的整数、token 数 10K–10M 的整数；Claude Code 的 token 数最少 100K；null 是默认', () => {
    expect(autoCompactError({ pct: null, tokens: null })).toBeNull()
    expect(autoCompactError({ pct: 10 })).toBeNull()
    expect(autoCompactError({ pct: 95 })).toBeNull()
    expect(autoCompactError({ pct: 9 })).toBe('pct')
    expect(autoCompactError({ pct: 96 })).toBe('pct')
    expect(autoCompactError({ pct: 70.5 })).toBe('pct')
    expect(autoCompactError({ tokens: 10_000 })).toBeNull()
    expect(autoCompactError({ tokens: 9_999 })).toBe('tokens')
    expect(autoCompactError({ tokens: 10_000_001 })).toBe('tokens')
    expect(autoCompactError({ tokens: 50_000 }, 'codex')).toBeNull()
    expect(autoCompactError({ tokens: 50_000 }, 'claude')).toBe('claudeTokens')
    expect(autoCompactError({ tokens: 100_000 }, 'claude')).toBeNull()
  })
})
