// 自定义日期的纯函数（docs/ui/feature-gaps-batch3.md §2）：日期框的值、按钮文字、能不能用
import { USAGE_CUSTOM_MAX_DAYS, customDays, type UsageCustomRange } from '@pixelsky/protocol'
import { tr } from '@/i18n/core'

const pad = (n: number): string => String(n).padStart(2, '0')
/** 日期框的值：2026-12-01（本地日期） */
export const dayValue = (t: number): string => {
  const d = new Date(t)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}
/** 日期框的值 → 那天中午（本地时间，离夏令时切换远）；填得不对为 null */
export const dayTime = (v: string): number | null => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v)
  if (!m) return null
  const t = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12).getTime()
  return Number.isFinite(t) ? t : null
}
/** 按钮上的「12-01 → 12-12」；同一天只写一个 */
export function customRangeText(r: UsageCustomRange): string {
  const short = (t: number): string => dayValue(t).slice(5)
  return dayValue(r.from) === dayValue(r.to) ? short(r.from) : `${short(r.from)} → ${short(r.to)}`
}

/** 填的两天有什么问题：没填全、开始晚于结束（null 表示可以用） */
export function customRangeProblem(from: string, to: string): string | null {
  const a = dayTime(from),
    b = dayTime(to)
  if (a === null || b === null || a > b) return tr('usage.range.invalid')
  if (customDays({ from: a, to: b }) > USAGE_CUSTOM_MAX_DAYS)
    return tr('usage.range.tooLong', { p0: USAGE_CUSTOM_MAX_DAYS })
  return null
}
