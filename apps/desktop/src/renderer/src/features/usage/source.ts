// 用量数据来源（docs/ui/usage.md §6）：
// - 演示模式：mock/usage.ts 生成的假数据，在界面里现场汇总；
// - 真实模式：引擎层提供 usage* 接口后从主进程读取；接口还没有时显示空状态。
import { useCallback, useEffect, useState } from 'react'
import { isDemo } from '@/data'
import { groupByDay, heatmapDays, listRecords, summarize, toCsv } from './aggregate'
import type { UsageBucket, UsageFilter, UsagePage, UsageRange, UsageRecord, UsageSummary, UsageTotals } from './types'
import { demo } from '@/data/demo'
import type { UsagePaging, UsageRecordView } from '@pixelsky/protocol'

export interface UsageQuery {
  detail?: UsagePage['detail']
  range: UsageRange
  filter: UsageFilter
}

/** 引擎层约定的接口（§6.3）；实现前这些方法不存在 */
interface UsageBridge {
  usageSummary?: (q: UsageQuery & { now: number; tzOffset: number }) => Promise<UsageSummary>
  usageList?: (q: UsageQuery & { now: number } & UsagePaging) => Promise<UsagePage>
  /** 旧版远端辅助进程没有这个通道：调用会报错，页面不显示热力图 */
  usageDaily?: (q: { filter: UsageFilter; now: number }) => Promise<UsageBucket[]>
  usageExport?: (q: UsageQuery & { now: number }) => Promise<boolean>
  usageClear?: () => Promise<void>
  /** 主进程事件；写入新记录或清空后是 { kind: 'usage_recorded' } */
  onEvent?: (cb: (e: { kind: string }) => void) => () => void
}

function bridge(): UsageBridge | null {
  if (isDemo) return null
  const engine = (window.pixelsky as unknown as { engine?: UsageBridge } | undefined)?.engine
  return engine?.usageSummary ? engine : null
}

// 本地记录：演示模式是假数据；真实模式在引擎接口实现前为空
let localRecords: UsageRecord[] = isDemo ? demo().usageRecords(Date.now()) : []
const listeners = new Set<() => void>()
const notify = () => listeners.forEach(l => l())

export const PAGE_SIZE = 50

export async function readUsageSummary(
  range: UsageRange,
  filter: UsageFilter = {},
  now = Date.now(),
): Promise<UsageSummary> {
  const b = bridge()
  if (!b?.usageSummary) return summarize(localRecords, range, filter, now)
  return b.usageSummary({ range, filter, now, tzOffset: new Date().getTimezoneOffset() })
}

/** 读取汇总和一页明细；记录变化（新的一轮结束、清空）时自动刷新 */
export function useUsage(query: UsageQuery, offset: number, view: UsageRecordView) {
  const [summary, setSummary] = useState<UsageSummary | null>(null)
  const [page, setPage] = useState<UsagePage | null>(null)
  const [version, setVersion] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [models, setModels] = useState<string[]>([])

  useEffect(() => {
    const bump = () => setVersion(v => v + 1)
    listeners.add(bump)
    const off = bridge()?.onEvent?.(e => {
      if (e.kind === 'usage_recorded') bump()
    })
    return () => {
      listeners.delete(bump)
      off?.()
    }
  }, [])

  const { range, filter, detail } = query
  const filterKey = JSON.stringify(filter)

  useEffect(() => {
    let cancelled = false
    const now = Date.now()
    const b = bridge()
    setError(null)
    function finish(s: UsageSummary, p: UsagePage) {
      if (cancelled) return
      if (!filter.model) setModels(s.groups.model.map(row => row.key))
      setSummary(s)
      setPage(p)
      setLoading(false)
    }
    if (b?.usageSummary && b.usageList) {
      setLoading(true)
      b.usageList({ range, filter, now, offset, limit: PAGE_SIZE, view, detail })
        .then(async p => {
          if (cancelled) return
          // 旧版远端只返回轮次列表，需要另取汇总。
          finish(p.summary ?? (await readUsageSummary(range, filter, now)), p)
        })
        .catch((e: unknown) => {
          if (cancelled) return
          setLoading(false)
          setError(String((e as Error)?.message ?? e))
        })
    } else {
      finish(
        summarize(localRecords, range, filter, now),
        listRecords(localRecords, range, filter, now, offset, PAGE_SIZE, view),
      )
    }
    return () => {
      cancelled = true
    }
    // filterKey 代替 filter 对象做依赖
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [range, filterKey, offset, version, view, detail])

  return { summary, page, error, loading, models }
}

/** 热力图：最近 53 周每天的合计；读不到时为 null，页面不显示这一块 */
export function useUsageDaily(filter: UsageFilter, enabled: boolean): UsageBucket[] | null {
  const [days, setDays] = useState<UsageBucket[] | null>(null)
  const [version, setVersion] = useState(0)
  const filterKey = JSON.stringify(filter)

  useEffect(() => {
    if (!enabled) return
    const bump = () => setVersion(v => v + 1)
    listeners.add(bump)
    const off = bridge()?.onEvent?.(e => {
      if (e.kind === 'usage_recorded') bump()
    })
    return () => {
      listeners.delete(bump)
      off?.()
    }
  }, [enabled])

  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    const now = Date.now()
    const b = bridge()
    if (!b) {
      setDays(heatmapDays(groupByDay(localRecords, filter), now))
      return
    }
    if (!b.usageDaily) {
      setDays(null)
      return
    }
    b.usageDaily({ filter, now })
      .then(d => !cancelled && setDays(d))
      .catch(() => !cancelled && setDays(null))
    return () => {
      cancelled = true
    }
    // filterKey 代替 filter 对象做依赖
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, filterKey, version])

  return days
}

/** 今天的合计（悬停用量图标时读一次）；读不到时为 null */
export async function readTodayUsage(): Promise<UsageTotals | null> {
  try {
    return (await readUsageSummary('today')).totals
  } catch {
    return null
  }
}

/** 导出当前筛选范围的全部记录为 CSV */
export function useUsageActions() {
  const exportCsv = useCallback(async (query: UsageQuery): Promise<void> => {
    const now = Date.now()
    const b = bridge()
    if (b?.usageExport) {
      await b.usageExport({ ...query, now })
      return
    }
    const all = listRecords(localRecords, query.range, query.filter, now, 0, Number.MAX_SAFE_INTEGER).records
    const url = URL.createObjectURL(new Blob([toCsv(all)], { type: 'text/csv;charset=utf-8' }))
    const a = document.createElement('a')
    const d = new Date(now)
    a.href = url
    a.download = `pixelsky-usage-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}.csv`
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }, [])

  const clear = useCallback(async (): Promise<void> => {
    const b = bridge()
    if (b?.usageClear) await b.usageClear()
    else localRecords = []
    notify()
  }, [])

  return { exportCsv, clear }
}

/** 本机 API 等价值只读 30 天模型汇总，不再为额度节奏逐页拉取历史记录。 */
export async function readQuotaMonth(filter: UsageFilter): Promise<UsageSummary['groups']['model']> {
  return (await readUsageSummary('30d', filter)).groups.model
}

/** 新的一轮记下来、清空后回调 */
export function onUsageChange(cb: () => void): () => void {
  listeners.add(cb)
  const off = bridge()?.onEvent?.(e => {
    if (e.kind === 'usage_recorded') cb()
  })
  return () => {
    listeners.delete(cb)
    off?.()
  }
}
