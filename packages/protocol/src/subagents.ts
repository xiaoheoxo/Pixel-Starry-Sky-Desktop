import type { Effort } from './types/base'

/**
 * Claude Code / Codex / oh-my-pi 会话里派出的子代理：用哪个模型、想多深、让不让派。会话记录里没有这一项时跟随设置里的默认值
 * （引擎设置的 subagentModel / subagentEffort / subagentOff）；派不派、派给谁仍由命令行自己决定。
 */
export interface SessionSubagent {
  /** null：跟随主模型 */
  model: string | null
  /** null：跟随主模型 */
  effort: Effort | null
  /** 不让这个会话派子代理 */
  off: boolean
}

export const SUBAGENT_EFFORTS: readonly Effort[] = ['low', 'medium', 'high', 'xhigh', 'max']
export const subagentEffort = (value: unknown): Effort | null =>
  SUBAGENT_EFFORTS.includes(value as Effort) ? (value as Effort) : null

/** 模型名：不含空白和控制字符，最长 200 */
const modelName = (value: unknown): string | null =>
  typeof value === 'string' &&
  value.length <= 200 &&
  value.trim() !== '' &&
  !/s/.test(value) &&
  ![...value].some(c => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
    ? value
    : null

/** IPC 与读盘共用；读不懂的回 null（跟随默认值） */
export function parseSessionSubagent(value: unknown): SessionSubagent | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  return { model: modelName(raw.model), effort: subagentEffort(raw.effort), off: raw.off === true }
}

/** 这个会话实际用的：会话自己设过就用它的，没有就用设置里的默认值 */
export function effectiveSubagent(
  own: SessionSubagent | null | undefined,
  defaults: { subagentModel?: string | null; subagentEffort?: Effort | null; subagentOff?: boolean } | null | undefined,
): SessionSubagent {
  return (
    own ?? {
      model: defaults?.subagentModel ?? null,
      effort: defaults?.subagentEffort ?? null,
      off: defaults?.subagentOff === true,
    }
  )
}
