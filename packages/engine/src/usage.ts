// 用量与调用记录（docs/ui/usage.md §2、§6.2）
//
// <dataDir>/usage/usage-YYYY-MM.jsonl：每一轮 × 每个模型一条记录，按月分文件、只追加，保留 400 天（够一年热力图）。
// 汇总、分页、CSV 都用 @pixelsky/protocol 里的纯函数，和界面演示模式的规则一致。
import { appendFileSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fastFactor, fillCallOutcomes, verifiedCalls } from './turn-usage'
import {
  estimateCost,
  officialPrice,
  groupByDay,
  heatmapDays,
  heatmapStart,
  listRecords,
  rangeWindow,
  summarize,
  toCsv,
  usageHttpStatus,
  type UsageBucket,
  type UsageCall,
  type UsageFilter,
  type UsagePage,
  type UsagePaging,
  type UsageRange,
  type UsageRecord,
  type UsageSummary,
} from '@pixelsky/protocol'

/** 保留天数 */
export const USAGE_RETENTION_DAYS = 400
const DAY = 24 * 60 * 60 * 1000
const FILE = /^usage-(\d{4})-(\d{2})\.jsonl$/

export interface UsageQuery {
  detail?: UsagePage['detail']
  range: UsageRange
  filter: UsageFilter
  /** 毫秒时间戳（界面传入，保证和它显示的「今天」一致） */
  now: number
}

function monthKey(t: number): string {
  const d = new Date(t)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

/** 按天合计的缓存最多留多少份（文件 × 筛选条件） */
const DAILY_CACHE_MAX = 128

const missingOutcome = (call: UsageCall) => !call.outcome || call.outcome === 'unknown'

function requestOutcome(call: UsageCall, status: number | undefined): UsageCall['outcome'] {
  if (status === 499) return 'interrupted'
  if (status === 429) return 'rate_limited'
  if (status && status >= 400) return 'failed'
  // HTTP 200 之后仍可能收到流式错误或中断。
  if (!missingOutcome(call)) return call.outcome
  if (status && status < 300) return 'completed'
}

/** 不把整轮的费用、计时和额度变化复制到每个请求。旧估算必须能按原价复算。 */
function requestRows(row: UsageRecord, calls: UsageCall[]): UsageRecord[] {
  const price = row.costSource === 'estimate' ? officialPrice(row.model) : null
  const factor = fastFactor({ engine: row.engine, fast: row.tier?.endsWith('+fast') })
  const estimate = estimateCost(row, price)
  const canPrice = estimate !== null && row.costUsd !== null && Math.abs(estimate * factor - row.costUsd) < 1e-8
  return calls.map((call, i) => {
    const httpStatus = usageHttpStatus(call.httpStatus)
    const cost = canPrice ? estimateCost(call, price) : null
    const costUsd =
      calls.length === 1 || row.costUsd === null
        ? row.costUsd
        : (call.costUsd ?? (cost === null ? null : cost * factor))
    return {
      ...row,
      id: row.id + '#' + (i + 1),
      requestIndex: i + 1,
      requests: 1,
      input: call.input,
      output: call.output,
      cacheRead: call.cacheRead,
      cacheWrite: call.cacheWrite,
      costUsd,
      billing: call.billing ?? row.billing,
      quotaChanges: undefined,
      startedAt: call.at - (call.durationMs ?? 0),
      endedAt: call.at,
      durationMs: call.durationMs ?? 0,
      firstTokenMs: call.firstTokenMs,
      genMs: call.genMs,
      genOutput: call.genMs ? call.output : undefined,
      httpStatus,
      outcome: requestOutcome(call, httpStatus) ?? 'unknown',
      turnOutcome: row.outcome,
    }
  })
}

export class UsageStore {
  readonly dir: string
  /** 一年的记录不能每次都读一遍：文件没变就用上次的按天合计（主进程，读文件是同步的） */
  private dailyCache = new Map<string, { stamp: string; days: UsageBucket[] }>()

  constructor(dataDir: string) {
    this.dir = join(dataDir, 'usage')
    mkdirSync(this.dir, { recursive: true })
  }

  /** 追加记录（按结束时间所在的月份分文件） */
  append(records: UsageRecord[]): void {
    const byMonth = new Map<string, string[]>()
    for (const r of records) {
      const key = monthKey(r.endedAt)
      byMonth.set(key, [...(byMonth.get(key) ?? []), JSON.stringify(r)])
    }
    for (const [key, lines] of byMonth)
      appendFileSync(join(this.dir, `usage-${key}.jsonl`), lines.join('\n') + '\n', 'utf8')
  }

  private files(): Array<{ name: string; year: number; month: number }> {
    let names: string[]
    try {
      names = readdirSync(this.dir)
    } catch {
      return []
    }
    return names.flatMap(name => {
      const m = FILE.exec(name)
      return m ? [{ name, year: Number(m[1]), month: Number(m[2]) }] : []
    })
  }

  /** 读出结束时间不早于 from 的记录；同一个 id 只保留最后一条 */
  load(from: number): UsageRecord[] {
    const start = new Date(from)
    const startKey = start.getFullYear() * 12 + start.getMonth()
    const byId = new Map<string, UsageRecord>()
    for (const f of this.files()) {
      if (f.year * 12 + (f.month - 1) < startKey) continue
      this.readInto(f.name, from, byId)
    }
    return [...byId.values()]
  }

  private readInto(name: string, from: number, byId: Map<string, UsageRecord>): void {
    let text: string
    try {
      text = readFileSync(join(this.dir, name), 'utf8')
    } catch {
      return
    }
    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      try {
        const r = JSON.parse(line) as UsageRecord
        if (r && typeof r.id === 'string' && r.endedAt >= from)
          byId.set(
            r.id,
            r.route === 'pixelsky' && !r.costSource ? { ...r, costUsd: null, costSource: 'unavailable' } : r,
          )
      } catch {
        // 跳过写坏的行
      }
    }
  }

  /** 热力图：最近 53 周每天的合计 */
  daily(q: { filter: UsageFilter; now: number }): UsageBucket[] {
    const from = heatmapStart(q.now)
    const start = new Date(from)
    const startKey = start.getFullYear() * 12 + start.getMonth()
    const filterKey = JSON.stringify(q.filter)
    const parts: UsageBucket[] = []
    for (const f of this.files()) {
      if (f.year * 12 + (f.month - 1) < startKey) continue
      let stamp: string
      try {
        const s = statSync(join(this.dir, f.name))
        stamp = `${s.mtimeMs}:${s.size}`
      } catch {
        continue
      }
      const key = `${f.name}\n${filterKey}`
      let cached = this.dailyCache.get(key)
      if (cached?.stamp !== stamp) {
        const byId = new Map<string, UsageRecord>()
        this.readInto(f.name, 0, byId)
        if (this.dailyCache.size >= DAILY_CACHE_MAX) this.dailyCache.clear()
        cached = { stamp, days: groupByDay([...byId.values()], q.filter) }
        this.dailyCache.set(key, cached)
      }
      parts.push(...cached.days)
    }
    return heatmapDays(parts, q.now)
  }

  summary(q: UsageQuery): UsageSummary {
    const w = rangeWindow(q.range, q.now)
    return summarize(this.load(w.prevFrom), q.range, q.filter, q.now)
  }

  list(q: UsageQuery & UsagePaging): UsagePage {
    const w = rangeWindow(q.range, q.now)
    const page = listRecords(this.load(w.from), q.range, q.filter, q.now, q.offset, q.limit, q.view)
    for (const row of page.records) delete row.calls
    return page
  }

  /** 只供用量页和导出。先展开所有匹配的轮次再按请求时间、状态、排序和页码取明细。 */
  async details(
    q: UsageQuery & UsagePaging,
    recover: (row: UsageRecord) => Promise<UsageCall[] | undefined>,
  ): Promise<UsagePage> {
    const w = rangeWindow(q.range, q.now)
    const requests = q.detail === 'requests'
    // 导出使用无限页长，只需要明细，不读上一统计周期。
    const withSummary = Number.isFinite(q.limit)
    const stored = this.load(withSummary ? w.prevFrom : w.from)
    const candidates = listRecords(
      stored,
      { from: w.from, to: q.now, exact: true },
      requests ? { ...q.filter, cost: undefined } : q.filter,
      q.now,
      0,
      Infinity,
    )
    const rows: UsageRecord[] = []
    const totals = withSummary ? stored.filter(r => r.endedAt < w.from) : []
    const missing: UsageRecord[] = []
    for (const row of candidates.records) {
      if (row.endedAt > w.to && (!requests || (!row.calls && row.startedAt > w.to))) continue
      let calls = verifiedCalls(row, row.calls)
      if (row.requests === 1 && !row.calls) {
        const { input, output, cacheRead, cacheWrite, endedAt, genMs } = row
        calls = [{ at: endedAt, input, output, cacheRead, cacheWrite, genMs }]
      }
      delete row.calls
      if (row.engine === 'codex') {
        if (!calls && row.requests !== 1) calls = verifiedCalls(row, await recover(row))
        else if (requests && calls && calls.some(c => !c.httpStatus && missingOutcome(c)))
          fillCallOutcomes(calls, verifiedCalls(row, await recover(row)))
      }
      if (calls && row.requests !== undefined && calls.length !== row.requests) calls = undefined
      if (calls) row.requests = calls.length
      if (!calls) missing.push(row)
      if (requests && calls) {
        const expanded = requestRows(row, calls)
        rows.push(...expanded)
        // 整轮均在范围内时保留轮次的首字、费用和结果。跨界时只统计选中的请求。
        if (row.endedAt > w.to || expanded.some(r => r.endedAt < w.from || r.endedAt > w.to) || q.filter.cost) {
          totals.push(...expanded)
          continue
        }
      }
      if (!requests) rows.push(row)
      totals.push(row)
    }
    const page = listRecords(rows, q.range, q.filter, q.now, q.offset, q.limit, q.view)
    if (!withSummary) return { ...page, detail: q.detail }
    const unavailable = listRecords(missing, q.range, q.filter, q.now, 0, Infinity)
    return {
      ...page,
      detail: q.detail,
      omitted: requests ? unavailable.total : 0,
      unknownRequests: unavailable.records.some(r => r.requests === undefined),
      summary: summarize(totals, q.range, q.filter, q.now),
    }
  }

  csv(q: UsageQuery): string {
    const w = rangeWindow(q.range, q.now)
    return toCsv(listRecords(this.load(w.from), q.range, q.filter, q.now, 0, Number.MAX_SAFE_INTEGER).records)
  }

  clear(): void {
    this.dailyCache.clear()
    for (const f of this.files()) rmSync(join(this.dir, f.name), { force: true })
  }

  /** 删掉整个月都在保留期之前的文件（启动时调用） */
  prune(now = Date.now()): void {
    const cutoff = now - USAGE_RETENTION_DAYS * DAY
    for (const f of this.files()) {
      const monthEnd = new Date(f.year, f.month, 1).getTime() // 下个月 1 号零点
      if (monthEnd <= cutoff) rmSync(join(this.dir, f.name), { force: true })
    }
  }
}
