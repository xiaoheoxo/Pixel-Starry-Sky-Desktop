import { describe, expect, it } from 'vitest'
import { customRangeProblem, customRangeText, dayTime, dayValue } from './customRangeText'

describe('自定义日期（docs/ui/feature-gaps-batch3.md §2）', () => {
  it('日期框的值和时间互转，落在那天中午', () => {
    const t = dayTime('2026-12-01')!
    expect(new Date(t).getHours()).toBe(12)
    expect(dayValue(t)).toBe('2026-12-01')
    expect(dayTime('2026-1-1')).toBeNull()
  })

  it('按钮文字：两天写「12-01 → 12-12」，同一天只写一个', () => {
    expect(customRangeText({ from: dayTime('2026-12-01')!, to: dayTime('2026-12-12')! })).toBe('12-01 → 12-12')
    expect(customRangeText({ from: dayTime('2026-12-05')!, to: dayTime('2026-12-05')! })).toBe('12-05')
  })

  it('没填全、开始晚于结束、超过 366 天都不能用', () => {
    expect(customRangeProblem('2026-12-01', '2026-12-12')).toBeNull()
    expect(customRangeProblem('', '2026-12-12')).not.toBeNull()
    expect(customRangeProblem('2026-12-12', '2026-12-01')).not.toBeNull()
    expect(customRangeProblem('2025-12-12', '2026-12-13')).not.toBeNull()
    expect(customRangeProblem('2025-12-13', '2026-12-13')).toBeNull()
  })
})
