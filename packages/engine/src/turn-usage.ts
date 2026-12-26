// 一轮用量按模型累加（子智能体、晚到的用量共用，docs/ui/usage.md §14）
import type { ModelTurnUsage, UsageCall } from '@pixelsky/protocol'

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
