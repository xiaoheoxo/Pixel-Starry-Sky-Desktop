// 自定义日期的纯函数（docs/ui/feature-gaps-batch3.md §2）：日期框的值、按钮文字、能不能用
import {
  USAGE_CUSTOM_MAX_DAYS,
  customDays,
  rangeWindow,
  type UsageCustomRange,
  type UsageRange,
} from '@pixelsky/protocol'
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
  return Number.isFinite(t) && dayValue(t) === v ? t : null
}

function clockValue(t: number): string {
  const d = new Date(t)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function rangeFields(range: UsageRange, now: number) {
  const { from, to } = typeof range === 'string' ? rangeWindow(range, now) : range
  const timed = typeof range !== 'string' && range.exact
  return {
    from: dayValue(from),
    to: dayValue(to),
    start: timed ? clockValue(from) : '00:00',
    end: timed ? clockValue(to) : '23:59',
  }
}

/** 只改筛选条件时保留滚动的快捷日期。指定时分时，结束分钟的最后一毫秒也计入。 */
export function parseRange(fields: ReturnType<typeof rangeFields>, preset: UsageRange, now: number): UsageRange | null {
  const { from, to, start, end } = fields
  if (customRangeProblem(from, to) || to > dayValue(now)) return null
  if (start === '00:00' && end === '23:59') {
    if (typeof preset === 'string') {
      const original = rangeFields(preset, now)
      if (from === original.from && to === original.to) return preset
    }
    return { from: dayTime(from)!, to: dayTime(to)! }
  }
  const a = new Date(from + 'T' + start).getTime()
  const b = new Date(to + 'T' + end).getTime()
  if (
    !Number.isFinite(a) ||
    !Number.isFinite(b) ||
    a > b ||
    a > now ||
    clockValue(a) !== start ||
    clockValue(b) !== end
  )
    return null
  return { from: a, to: b + 59999, exact: true }
}

/** 按钮上的「12-01 → 12-12」；同一天只写一个 */
export function customRangeText(r: UsageCustomRange): string {
  const sameDay = dayValue(r.from) === dayValue(r.to)
  const crossYear = new Date(r.from).getFullYear() !== new Date(r.to).getFullYear()
  const short = (t: number): string => dayValue(t).slice(crossYear ? 0 : 5)
  if (r.exact) return `${short(r.from)} ${clockValue(r.from)} → ${sameDay ? '' : short(r.to) + ' '}${clockValue(r.to)}`
  return sameDay ? short(r.from) : `${short(r.from)} → ${short(r.to)}`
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
