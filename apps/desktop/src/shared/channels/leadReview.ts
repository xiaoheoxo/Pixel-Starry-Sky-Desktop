import {
  isChatProject,
  type EngineConfig,
  type EngineId,
  type SessionRecord,
  type SessionSummary,
} from '@pixelsky/protocol'
import type { LeadReviewRules } from '../types/channels'

/** 频道授权只能缩小本机引擎的范围。界面、简报和 MCP 都按同一个上限判断。 */
export function threadSettings(engine: EngineId, config?: EngineConfig | null) {
  if (engine === 'claude' || engine === 'codex' || engine === 'antigravity' || engine === 'omp') return config?.[engine]
}

export function reviewScope(
  rules: LeadReviewRules,
  engine: EngineId,
  config?: EngineConfig | null,
): LeadReviewRules['scope'] {
  const limit = threadSettings(engine, config)?.peekSessions
  if (!limit || limit === 'off' || rules.scope === 'off') return 'off'
  return rules.scope === 'all' && limit === 'all' ? 'all' : 'project'
}

export function inReview(record: SessionRecord, rules: LeadReviewRules, projectId: string, now: number): boolean {
  return (
    rules.scope !== 'off' &&
    !record.archivedAt &&
    record.updatedAt >= now - rules.days * 86_400_000 &&
    !rules.excluded.includes(record.projectId) &&
    (rules.scope === 'all' || (record.projectId === projectId && !isChatProject(projectId)))
  )
}

export function reviewStatus(s: SessionSummary) {
  if (s.state === 'waiting' || s.pending) return 'waiting'
  if (s.state !== 'idle' || s.tuiBusy || s.background) return 'busy'
  if (s.queue?.paused || s.queue?.failed || s.queue?.limitAt) return 'blocked'
  if (s.queue?.queued) return 'queued'
  if (s.record.lastOutcome === 'failed' || s.record.lastOutcome === 'interrupted') return s.record.lastOutcome
  return s.record.planLeft?.left ? 'unfinished' : 'idle'
}
