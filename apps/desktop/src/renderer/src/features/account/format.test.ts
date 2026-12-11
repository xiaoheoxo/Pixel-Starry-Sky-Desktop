import { describe, expect, it } from 'vitest'
import { planTimeLeft } from './format'

const DAY = 86_400_000
const now = Date.parse('2026-12-11T08:00:00Z')
const at = (ms: number) => new Date(now + ms).toISOString()

describe('planTimeLeft', () => {
  it('缺省或解析不了：null', () => {
    expect(planTimeLeft(null, now)).toBeNull()
    expect(planTimeLeft('不是日期', now)).toBeNull()
  })
  it('到点或已过：已过期', () => {
    expect(planTimeLeft(at(0), now)).toEqual({ kind: 'expired', soon: true })
    expect(planTimeLeft(at(-DAY), now)).toEqual({ kind: 'expired', soon: true })
  })
  it('只剩几小时：不到 1 天（不写成「还有 1 天」）', () => {
    expect(planTimeLeft(at(3 * 3_600_000), now)).toEqual({ kind: 'underDay', soon: true })
  })
  it('整天向下取整，不到 3 天算快到期', () => {
    expect(planTimeLeft(at(2.9 * DAY), now)).toEqual({ kind: 'days', days: 2, soon: true })
    expect(planTimeLeft(at(3 * DAY), now)).toEqual({ kind: 'days', days: 3, soon: false })
    expect(planTimeLeft(at(20.5 * DAY), now)).toEqual({ kind: 'days', days: 20, soon: false })
  })
})
