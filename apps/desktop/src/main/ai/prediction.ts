import {
  estimateCost,
  officialPrice,
  type PlatformSettlement,
  type UsageRecord,
  type SessionRecord,
} from '@pixelsky/protocol'
import type { AiCommitResult, AiPromptRequest } from '../../shared/types/ai'
import type { StoredProvider } from '../core/providers/store'

export function predictionOptions(raw: unknown, req: AiPromptRequest): NonNullable<AiPromptRequest['prediction']> {
  const { kind, sessionId, account, perMinute, turnId } = (raw ?? {}) as Record<string, unknown>
  if (
    (kind !== 'inline' && kind !== 'next') ||
    (sessionId !== null && (typeof sessionId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(sessionId))) ||
    (account !== null && (typeof account !== 'string' || account.length > 320)) ||
    typeof perMinute !== 'number' ||
    !Number.isInteger(perMinute) ||
    perMinute < 1 ||
    perMinute > 30 ||
    !['platform', 'custom', 'codex'].includes(req.source) ||
    (req.source === 'platform' && (req.groups.length !== 1 || !account)) ||
    (req.source === 'custom' && !req.providerId) ||
    (kind === 'next'
      ? !sessionId ||
        typeof turnId !== 'string' ||
        !/^[A-Za-z0-9_-]{1,128}$/.test(turnId) ||
        req.source === 'codex' ||
        !!req.text ||
        !req.context.trim()
      : !req.text.trim() || req.text.length > 2000 || req.text.trimStart().startsWith('/'))
  )
    throw new Error('参数不正确')
  return { kind, sessionId, account, perMinute, ...(kind === 'next' && typeof turnId === 'string' ? { turnId } : {}) }
}

export function predictionRoute(req: AiPromptRequest, record: SessionRecord | null, signedIn: string | null) {
  const p = req.prediction
  if (!p || (p.sessionId && !record)) return false
  if (req.source === 'platform' && (!p.account || signedIn !== p.account)) return false
  if (!record || record.lastOutcome === null) return p.kind === 'inline'
  if (record.engine !== 'codex' || (p.kind === 'next' && record.lastOutcome !== 'completed')) return false
  if (record.platform)
    return (
      req.source === 'platform' && record.platform.account === p.account && record.platform.groupId === req.groups[0]
    )
  if (record.provider) return req.source === 'custom' && record.provider.id === req.providerId
  return (
    req.source === 'codex' && (record.subscription?.engine === 'codex' ? record.subscription.id : null) === p.account
  )
}

/** 所有桌面窗口共享滑动窗口。发出后即使取消，也占一次。 */
export function predictionLimiter() {
  let sent: number[] = []
  return (limit: number, now: number) => {
    sent = sent.filter(t => t > now - 60000)
    if (sent.length >= limit) return false
    sent.push(now)
    return true
  }
}

export function predictionRow(
  req: Pick<AiPromptRequest, 'prediction' | 'model' | 'requestId'>,
  result:
    | Extract<AiCommitResult, { ok: false }>
    | Pick<Extract<AiCommitResult, { ok: true }>, 'ok' | 'usage' | 'model'>,
  startedAt: number,
  provider: StoredProvider | null,
  settlement: PlatformSettlement | undefined,
  codexName?: string,
): UsageRecord {
  const sessionId = req.prediction?.sessionId ?? 'codex-draft'
  const turnId = 'prediction-' + req.requestId
  const model = (result.ok && result.model) || req.model || 'codex'
  const usage = result.ok ? result.usage : null
  const price = officialPrice(model, provider?.models.find(m => m.id === model)?.priceRef)
  const cost = usage && !settlement ? estimateCost(usage, price) : null
  const endedAt = Date.now()
  return {
    v: 1,
    id: [sessionId, turnId, model].join(':'),
    sessionId,
    turnId,
    startedAt,
    endedAt,
    durationMs: endedAt - startedAt,
    sessionTitle: req.prediction?.kind === 'next' ? 'Codex · 下一句预测' : 'Codex · 实时补全',
    project: null,
    engine: 'codex',
    model,
    requests: 1,
    route: settlement ? 'pixelsky' : provider ? 'api-key' : 'cli',
    account: settlement?.account ?? provider?.name ?? codexName,
    ...(usage ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }),
    costUsd: cost == null ? null : cost * (provider?.costMultiplier ?? 1),
    costSource: 'estimate',
    outcome: result.ok ? 'completed' : result.problem === 'cancelled' ? 'interrupted' : 'failed',
  }
}
