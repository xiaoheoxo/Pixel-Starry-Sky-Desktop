// 一轮用量按模型累加（子智能体、晚到的用量共用，docs/ui/usage.md §14）
import { usageHttpStatus, type ModelTurnUsage, type PlatformRequest, type UsageCall } from '@pixelsky/protocol'
import { limitKind } from './retry'

export function failedRequestOutcome(error: string): 'failed' | 'rate_limited' {
  return limitKind(error) === 'rate' ? 'rate_limited' : 'failed'
}

/** Codex 的 Fast 档按标准价格的两倍估算。 */
export const fastFactor = (record: { engine: string; fast?: boolean }): number =>
  record.engine === 'codex' && record.fast ? 2 : 1

export interface TokenCounts {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

export function sameTokens(a: TokenCounts, b: TokenCounts): boolean {
  return a.input === b.input && a.output === b.output && a.cacheRead === b.cacheRead && a.cacheWrite === b.cacheWrite
}

/** 漏报、重发或混入历史时不能把差额当成一次请求。 */
export function verifiedCalls(total: TokenCounts, calls: UsageCall[] | undefined): UsageCall[] | undefined {
  if (!Array.isArray(calls) || !calls.length) return
  const sum = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
  for (const call of calls) {
    if (!call || !Number.isFinite(call.at) || call.at <= 0) return
    for (const key of ['input', 'output', 'cacheRead', 'cacheWrite'] as const) {
      if (!Number.isSafeInteger(call[key]) || call[key] < 0) return
      sum[key] += call[key]
    }
  }
  return sameTokens(total, sum) ? calls : undefined
}

/** 逐次用量和顺序都一致才补充请求状态。计时和费用仍以原记录为准。 */
export function fillCallOutcomes(calls: UsageCall[], source: UsageCall[] | undefined): void {
  // Codex 拒绝请求后可能只发 HTTP 错误，没有相应的 token_usage_record。
  if (source && source.length < calls.length)
    calls = calls.filter(
      c => !(c.httpStatus && c.httpStatus >= 400 && !c.input && !c.output && !c.cacheRead && !c.cacheWrite),
    )
  if (source?.length !== calls.length || !calls.every((c, i) => sameTokens(c, source[i]))) return
  for (const [i, call] of calls.entries()) {
    const outcome = source[i].outcome
    if (outcome && outcome !== 'unknown' && (!call.outcome || call.outcome === 'unknown')) call.outcome = outcome
    if (!call.httpStatus && source[i].httpStatus) call.httpStatus = source[i].httpStatus
  }
}

/** 上游明确拒绝且未报告用量的请求，单独保留状态码，不从上一条已返回的请求中扣量。 */
export function rejectedCall(at: number, httpStatus: number): UsageCall {
  return { at, httpStatus, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
}

/** 没有逐笔账单时，只在网关响应和引擎用量能逐次对应时补码。被拒请求可能没有 Token 通知。 */
export function gatewayCalls(
  usage: ModelTurnUsage,
  requests: Pick<PlatformRequest, 'at' | 'httpStatus'>[],
): UsageCall[] | undefined {
  if (!requests.length) return
  const responses: { at: number; httpStatus: number }[] = []
  for (const request of requests) {
    const httpStatus = usageHttpStatus(request.httpStatus)
    if (!request.at || !httpStatus) return
    responses.push({ at: request.at, httpStatus })
  }
  const reported = verifiedCalls(usage, usage.calls)
  const { input, output, cacheRead, cacheWrite } = usage
  if (!reported && usage.calls) return
  const hasTokens = input + output + cacheRead + cacheWrite > 0
  if (!reported && hasTokens && (usage.requests ?? 0) > 1) return
  const calls: UsageCall[] =
    reported ??
    (hasTokens || responses.length === 1 ? [{ at: responses[0].at, input, output, cacheRead, cacheWrite }] : [])
  const omitted = calls.length !== responses.length
  if (omitted && responses.filter(r => r.httpStatus < 400).length !== calls.length) return
  let i = 0
  const result: UsageCall[] = []
  for (const { at, httpStatus } of responses) {
    if (omitted && httpStatus >= 400) {
      result.push(rejectedCall(at, httpStatus))
      continue
    }
    const call = calls[i++]
    if (!call || (call.httpStatus && call.httpStatus !== httpStatus)) return
    if (reported && call.at < at) return
    result.push({ ...call, at: reported ? call.at : at, httpStatus })
  }
  return result
}

/** 加进 models[model]；cost 为 null 是不知道费用（加上后整个模型的费用也记成不知道） */
export function addModelUsage(
  models: Record<string, ModelTurnUsage>,
  model: string,
  counts: TokenCounts,
  cost: number | null,
  requests?: number,
): ModelTurnUsage {
  const m = (models[model] ??= { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, costUsd: cost === null ? null : 0 })
  m.input += counts.input
  m.cacheRead += counts.cacheRead
  m.cacheWrite += counts.cacheWrite
  m.output += counts.output
  m.costUsd = cost === null || m.costUsd === null ? null : (m.costUsd ?? 0) + cost
  if (requests !== undefined) m.requests = (m.requests ?? 0) + requests
  return m
}

/** 两份按模型的用量合在一起（late 加进 into，返回 into） */
export function mergeModelUsage(
  into: Record<string, ModelTurnUsage>,
  late: Record<string, ModelTurnUsage>,
): Record<string, ModelTurnUsage> {
  for (const [model, m] of Object.entries(late)) {
    const merged = addModelUsage(into, model, m, m.costUsd ?? null, m.requests)
    if (m.calls) merged.calls = [...(merged.calls ?? []), ...m.calls].sort((a, b) => a.at - b.at)
  }
  return into
}
