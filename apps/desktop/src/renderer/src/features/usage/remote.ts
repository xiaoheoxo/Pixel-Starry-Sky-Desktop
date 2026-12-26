// 账号远端调用记录的数据来源（docs/ui/usage.md §9.3）：
// - 演示模式：mock/remoteCalls.ts 的假数据；
// - 真实模式：通过主进程读取已上线的用户调用接口；
//   不存在时返回 NOT_IMPLEMENTED，页面显示「需认证服务提供接口」的占位说明。
import { useEffect, useState } from 'react'
import { isDemo } from '@/data'
import type { RemoteCall, RemoteCallPage } from './remote-types'
import type { RemoteUsageQuery, RemoteUsageSummary } from '@pixelsky/protocol'
import { callTiming, remoteDays, statTotals, summarizeCalls, toUsageSummary, type CallTiming } from './remoteSummary'
import { heatmapDays, mergeTotals, emptyTotals } from './aggregate'
import type { UsageBucket, UsageSummary } from './types'
import type { UsageRange } from './types'
import { rangeWindow } from './aggregate'
import { demo } from '@/data/demo'

export const NOT_IMPLEMENTED = 'not_implemented'

export interface RemoteCallsQuery {
  range: UsageRange
  /** 按模型筛选；null 表示不筛选。远端现在只支持模型和时间，传输更简单 */
  model: string | null
  offset: number
  limit: number
}

/** 兼容旧 preload；新版本通过 AccountBridge.listCalls 读取。 */
interface RemoteCallsBridge {
  listCalls?: (q: RemoteCallsQuery & { now: number }) => Promise<RemoteCallPage>
  /** 旧 preload 没有；云端没有这个接口时会报错，页面只显示明细 */
  summary?: (q: RemoteUsageQuery) => Promise<RemoteUsageSummary>
}

function bridge(): RemoteCallsBridge | null {
  const account = (window.pixelsky as unknown as { account?: RemoteCallsBridge } | undefined)?.account
  return account?.listCalls ? account : null
}

/** 远端接口是否已经可用（用于提示） */
export function remoteCallsAvailable(): boolean {
  return isDemo || bridge() !== null
}

export interface RemoteCallsResult {
  page: RemoteCallPage | null
  loading: boolean
  /** NOT_IMPLEMENTED = 服务端还没这个接口；其他字符串是错误信息 */
  error: string | null
  status: 'ready' | 'not-implemented' | 'error' | 'loading'
}

/** 本地筛选 + 分页：演示数据，将来也可以在接口只给「整段数据」时用 */
function queryLocal(query: RemoteCallsQuery, now: number): RemoteCallPage {
  const w = rangeWindow(query.range, now)
  const all = demo()
    .remoteCalls(now)
    .filter(c => c.createdAt >= w.from && c.createdAt <= w.to && (query.model === null || c.model === query.model))
    .sort((a, b) => b.createdAt - a.createdAt)
  return {
    calls: all.slice(query.offset, query.offset + query.limit),
    total: all.length,
    offset: query.offset,
    nextCursor: null,
  }
}

/** 平台每页最多 100 条。普通翻页仍只取一页，选择状态或重新排序时才按需读取整个范围。 */
async function readCalls(
  query: Pick<RemoteCallsQuery, 'range' | 'model'>,
  now: number,
  cancelled: () => boolean,
  maxPages = Infinity,
): Promise<RemoteCall[]> {
  if (isDemo) return queryLocal({ ...query, offset: 0, limit: maxPages * 100 }, now).calls
  const calls: RemoteCall[] = []
  const api = bridge()!
  for (let i = 0; i < maxPages && !cancelled(); i++) {
    const page = await api.listCalls!({ ...query, now, offset: calls.length, limit: 100 })
    calls.push(...page.calls)
    if (page.calls.length === 0 || calls.length >= page.total) break
  }
  return calls
}

export function useRemoteCalls(query: RemoteCallsQuery, all = false, account?: string): RemoteCallsResult {
  const { range, model } = query
  const key = account ?? ''
  const scope = JSON.stringify([range, model])
  const idle: RemoteCallsResult = { page: null, status: 'loading', loading: true, error: null }
  const [state, setState] = useState<{ key: string; result: RemoteCallsResult }>()
  const offset = all ? 0 : query.offset
  const limit = all ? 0 : query.limit
  useEffect(() => {
    if (!account) {
      setState(undefined)
      return
    }
    let cancelled = false
    const now = Date.now()
    const api = bridge()
    const finish = (result: RemoteCallsResult) => {
      if (!cancelled) setState({ key, result })
    }
    if (!isDemo && !api) {
      finish({ page: null, status: 'not-implemented', loading: false, error: null })
      return
    }
    const fetchPage = async (): Promise<RemoteCallPage> => {
      if (all) {
        const calls = await readCalls({ range, model }, now, () => cancelled)
        return { calls, total: calls.length, offset: 0, nextCursor: null }
      }
      const q = { range, model, offset, limit }
      return isDemo ? queryLocal(q, now) : api!.listCalls!({ ...q, now })
    }
    setState(prev => {
      const page = prev?.key === key ? prev.result.page : null
      if (!page) return { key, result: idle }
      return {
        key,
        result: {
          status: 'ready',
          loading: true,
          error: null,
          page: page.calls.length > query.limit ? { ...page, calls: page.calls.slice(0, query.limit) } : page,
        },
      }
    })
    fetchPage()
      .then(page => finish({ page, loading: false, status: 'ready', error: null }))
      .catch((e: unknown) =>
        finish({ page: null, loading: false, status: 'error', error: String((e as Error)?.message ?? e) }),
      )
    return () => {
      cancelled = true
    }
    // key 包含账号、日期和模型，完整数据复用到后续的筛选、排序与翻页。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, scope, all, offset, limit])
  return state && state.key === key ? state.result : idle
}

export interface RemoteSummaryResult {
  summary: UsageSummary | null
  status: 'ready' | 'unavailable' | 'loading'
}

/** 读取账号调用的合计（卡片、图表、按模型分布）；读不到时不挡住明细表 */
export function useRemoteSummary(query: { range: UsageRange; model: string | null }): RemoteSummaryResult {
  const [result, setResult] = useState<RemoteSummaryResult>({ summary: null, status: 'loading' })
  const key = JSON.stringify(query)

  useEffect(() => {
    let cancelled = false
    const now = Date.now()
    if (isDemo) {
      const remote = summarizeCalls(demo().remoteCalls(now), query.range, query.model, now)
      setResult({ summary: toUsageSummary(remote, query.range, now), status: 'ready' })
      return
    }
    const summary = bridge()?.summary
    if (!summary) {
      setResult({ summary: null, status: 'unavailable' })
      return
    }
    setResult(r => ({ summary: r.summary, status: 'loading' }))
    summary({ ...query, now })
      .then(s => !cancelled && setResult({ summary: toUsageSummary(s, query.range, now), status: 'ready' }))
      .catch(() => !cancelled && setResult({ summary: null, status: 'unavailable' }))
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])

  return result
}

/** 账号调用的热力图：最近 53 周每天；读不到（云端查不了这么久）时为 null，页面不显示这一块 */
export function useRemoteDaily(model: string | null, enabled: boolean): UsageBucket[] | null {
  const [days, setDays] = useState<UsageBucket[] | null>(null)

  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    const now = Date.now()
    if (isDemo) {
      const parts = demo()
        .remoteCalls(now)
        .filter(c => model === null || c.model === model)
        .map(c => {
          const t = emptyTotals()
          mergeTotals(
            t,
            statTotals({
              requests: 1,
              input: c.input,
              output: c.output,
              cacheRead: c.cacheRead,
              cacheWrite: c.cacheWrite,
              costUsd: c.costUsd ?? 0,
            }),
          )
          return { ...t, start: c.createdAt }
        })
      setDays(heatmapDays(parts, now))
      return
    }
    const summary = bridge()?.summary
    if (!summary) {
      setDays(null)
      return
    }
    summary({ range: 'year', model, now })
      .then(s => !cancelled && setDays(remoteDays(s, now)))
      .catch(() => !cancelled && setDays(null))
    return () => {
      cancelled = true
    }
  }, [model, enabled])

  return days
}

/** 速度和首字按最近这么多次调用算；一页最多 100 条 */
const TIMING_PAGES = 10

/** 账号调用的速度和首字（云端没有合计，docs/ui/usage-learn.md §1.3）；读不到时为 null，这两列显示「—」 */
export function useRemoteCallTiming(
  query: { range: UsageRange; model: string | null },
  enabled: boolean,
): { total: CallTiming; models: Map<string, CallTiming> } | null {
  const [timing, setTiming] = useState<ReturnType<typeof callTiming> | null>(null)
  const key = JSON.stringify(query)

  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    const now = Date.now()
    // 新范围读完之前不显示上一个范围的数字
    setTiming(null)
    if (!isDemo && !bridge()) return
    readCalls(query, now, () => cancelled, TIMING_PAGES)
      .then(callTiming)
      .then(t => !cancelled && setTiming(t))
      .catch(() => !cancelled && setTiming(null))
    return () => {
      cancelled = true
    }
    // key 代替 query 对象做依赖
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, enabled])

  return timing
}

export type { CallClient, CallStatus, RemoteCall, RemoteCallPage } from './remote-types'
