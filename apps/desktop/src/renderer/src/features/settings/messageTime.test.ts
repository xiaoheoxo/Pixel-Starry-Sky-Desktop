import { describe, expect, it } from 'vitest'
import { shortDateTime } from './messageTime'

describe('消息和回复的日期时间', () => {
  const now = new Date(2026, 11, 3, 10, 0).getTime()
  const at = (y: number, m: number, d: number, h: number, min: number) => new Date(y, m - 1, d, h, min).getTime()
  it('今天只写时间，昨天写「昨天」，更早写月-日，不是今年带年份', () => {
    expect(shortDateTime(at(2026, 12, 3, 9, 5), now)).toBe('09:05')
    expect(shortDateTime(at(2026, 12, 2, 20, 40), now)).toBe('昨天 20:40')
    expect(shortDateTime(at(2026, 11, 18, 15, 3), now)).toBe('11-18 15:03')
    expect(shortDateTime(at(2025, 12, 31, 23, 59), now)).toBe('2025-12-31 23:59')
  })
  it('跨月的昨天也认', () => {
    expect(shortDateTime(at(2026, 11, 30, 8, 0), new Date(2026, 11, 1, 1, 0).getTime())).toBe('昨天 08:00')
  })
})
