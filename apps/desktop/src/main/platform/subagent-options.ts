import type { SessionRecord } from '@pixelsky/protocol'
import {
  OMP_SUBAGENT_TYPES,
  ompRuleOf,
  type OmpSubagentSettings,
  type SubagentSite,
  type SubagentTarget,
} from '../../shared/types/subagents'
import type { OmpSubagentSnapshot } from '@pixelsky/engine'

export const SUBAGENT_OPTIONS_PATH = '/pixelsky/subagent-options'
/** 包含来源种类和账号，换来源后签发新路线不会改掉正在运行的子任务的目标。 */
export const subagentRouteKey = (recordId: string, typeId: string, target: SubagentTarget): string =>
  `${recordId}#subagent:${typeId}@${JSON.stringify(target)}`

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')

export const recordSite = (record: SessionRecord): SubagentSite | null =>
  record.platform
    ? { kind: 'platform', groupId: record.platform.groupId }
    : record.provider
      ? { kind: 'custom', providerId: record.provider.id }
      : null

/**
 * 交给 omp 扩展的强度规则（engine omp/subagent-ext.ts）。会话用输入框上方的「子代理」按钮单独设过的
 * （docs/ui/omp-subagent-button.md）盖过所有类型：设了强度就都用这一档，关了就带 off
 */
export const ompSubagentSnapshot = (
  settings: OmpSubagentSettings,
  own?: SessionRecord['subagent'],
): OmpSubagentSnapshot => ({
  efforts: Object.fromEntries(OMP_SUBAGENT_TYPES.map(t => [t, own?.effort ?? settings.types[t].effort])),
  maxEffort: settings.maxEffort,
  ...(own?.off ? { off: true } : {}),
})

/** 会话单独设的子代理模型：和对话同一条线路；用自己登录的会话、没设、就是对话的模型时没有 */
function ownOmpTarget(record: SessionRecord): SubagentTarget | null {
  const model = record.subagent?.model
  if (!model || model === record.model) return null
  if (record.platform)
    return { kind: 'platform', groupId: record.platform.groupId, account: record.platform.account, model }
  return record.provider ? { kind: 'custom', providerId: record.provider.id, model } : null
}

export interface OmpSubagentReply {
  omp: OmpSubagentSnapshot & {
    /** 这个类型单独的线路；没有就跟随对话 */
    route?: unknown
    secret?: string
    /** 指定的模型现在不能用的原因 */
    problem?: string
  }
}

/** oh-my-pi 的扩展问：派活时（只要强度规则）、子智能体启动时（spawn，另给线路）。用自己登录的会话不给线路 */
export async function answerOmpSubagent(deps: {
  settings: OmpSubagentSettings
  record: SessionRecord
  request: Record<string, unknown>
  /** 能用返回 null，不能用返回原因 */
  problem: (target: SubagentTarget) => Promise<string | null>
  issue: (typeId: string, target: SubagentTarget) => { route: unknown; secret: string } | null
}): Promise<OmpSubagentReply> {
  const { settings, record, request } = deps
  const omp: OmpSubagentReply['omp'] = ompSubagentSnapshot(settings, record.subagent)
  const type = str(request.type)
  // 会话设了模型：所有类型都用它，不看各类型指定的
  const target =
    request.spawn !== true || !type || !recordSite(record)
      ? null
      : record.subagent?.model
        ? ownOmpTarget(record)
        : ompRuleOf(settings, type).target
  if (target) {
    const problem = await deps.problem(target)
    const issued = problem ? null : deps.issue(`omp:${type.replace(/[^\w-]/g, '_').slice(0, 64)}`, target)
    if (issued) Object.assign(omp, issued)
    else omp.problem = problem ?? '模型的通道暂不可用'
  }
  return { omp }
}
