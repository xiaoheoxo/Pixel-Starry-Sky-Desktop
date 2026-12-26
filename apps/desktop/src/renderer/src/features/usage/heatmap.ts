// 热力图的纯函数（docs/ui/usage-learn.md §2）：分档、月份标签、记录少时只画最近几周。周一开头，一列 7 格。
import type { UsageBucket } from './types'

/** 记录还少时只画最近这么多周，右边空出来的地方放统计 */
export const COMPACT_WEEKS = 18

/**
 * 从第几天开始画：最早的记录落在最近 COMPACT_WEEKS 周里就只画这几周（返回的下标是 7 的倍数，还是周一开头），
 * 否则、或者一条记录都没有时画全部（返回 0）
 */
export function compactStart(days: UsageBucket[]): number {
  const start = (Math.ceil(days.length / 7) - COMPACT_WEEKS) * 7
  const first = days.findIndex(d => d.records > 0)
  return start > 0 && first >= start ? start : 0
}

/** 有记录的天数、最长连续几天有记录、数值最高的是哪一天（下标；没有时为 -1） */
export function heatStats(
  days: UsageBucket[],
  value: (d: UsageBucket) => number | null,
): { active: number; streak: number; best: number } {
  let active = 0,
    streak = 0,
    run = 0,
    best = -1,
    top = 0
  days.forEach((d, i) => {
    run = d.records > 0 ? run + 1 : 0
    if (d.records > 0) active++
    streak = Math.max(streak, run)
    const v = value(d)
    if (d.records > 0 && v !== null && v > top) {
      top = v
      best = i
    }
  })
  return { active, streak, best }
}

/** 一格的深浅：0 = 没有数据，1～4 按有数据的日子的四分位分档（有一天特别多时其余不至于全贴底） */
export function heatLevels(values: Array<number | null>): number[] {
  const sorted = values.filter((v): v is number => v !== null && v > 0).sort((a, b) => a - b)
  const quantile = (p: number) => sorted[Math.floor((sorted.length - 1) * p)]
  const cuts = sorted.length ? [quantile(0.25), quantile(0.5), quantile(0.75)] : []
  return values.map(v => (v === null || v <= 0 ? 0 : 1 + cuts.filter(c => v > c).length))
}

/** 每一列的月份标签：一列里有 1 号就标；第一列太靠近下一个标签时不标 */
export function monthLabels(days: UsageBucket[], format: (start: number) => string, offset = 0): Array<string | null> {
  const columns = Math.ceil((days.length + offset) / 7)
  const labels: Array<string | null> = new Array(columns).fill(null)
  days.forEach((d, i) => {
    if (new Date(d.start).getDate() === 1) labels[Math.floor((i + offset) / 7)] = format(d.start)
  })
  if (days.length && !labels.slice(0, 3).some(Boolean)) labels[0] = format(days[0].start)
  return labels
}
