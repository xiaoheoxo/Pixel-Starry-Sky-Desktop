import type { Effort } from './types/base'

/** 用户为本会话后续子任务指定的配置。缺省沿用类型；null 跟随主会话。model 只选主会话当前通道。 */
export interface SubagentOverride {
  type: string
  model?: string | null
  effort?: Effort | null
}

/**
 * Claude Code / Codex 会话里派出的子代理：用哪个模型、想多深、让不让派。会话记录里没有这一项时跟随设置里的默认值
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

/** IPC 与读盘共用；不接收路线或密钥，模型能否用由派活时的网关再校验。 */
export function parseSubagentOverrides(value: unknown): SubagentOverride[] {
  if (!Array.isArray(value)) return []
  const result: SubagentOverride[] = []
  for (const raw of value.slice(0, 20)) {
    if (!raw || typeof raw !== 'object' || typeof raw.type !== 'string' || !/^[a-z][a-z0-9-]{0,31}$/.test(raw.type))
      continue
    if (result.some(x => x.type === raw.type)) continue
    const item: SubagentOverride = { type: raw.type }
    if (raw.model === null) item.model = null
    else if (
      typeof raw.model === 'string' &&
      raw.model.length <= 200 &&
      raw.model.trim() &&
      !/\s/.test(raw.model) &&
      ![...raw.model].some(c => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
    )
      item.model = raw.model
    if (raw.effort === null || subagentEffort(raw.effort)) item.effort = subagentEffort(raw.effort)
    if ('model' in item || 'effort' in item) result.push(item)
  }
  return result
}
