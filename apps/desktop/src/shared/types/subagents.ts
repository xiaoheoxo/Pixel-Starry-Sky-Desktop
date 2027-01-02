// oh-my-pi 的子智能体只管模型和思考深度（omp 字段，docs/omp-engine.md §18），类型、工具、提示词归它自己。

import { SUBAGENT_EFFORTS, subagentEffort, type Effort } from '@pixelsky/protocol'

/** 子智能体单独走的站点：自定义接口，或像素星空平台的一条线路（account 是选的时候登录的账号） */
export type SubagentTarget =
  | { kind: 'custom'; providerId: string; model: string }
  | { kind: 'platform'; groupId: string; account: string; model: string }

/** 分组：平台的一条线路，或一个自定义接口 */
export type SubagentSite = { kind: 'custom'; providerId: string } | { kind: 'platform'; groupId: string }

export interface SubagentSettings {
  omp: OmpSubagentSettings
}

/** omp 自带的类型；* 是没列出来的（用户自己在 omp 里写的） */
export const OMP_SUBAGENT_TYPES = ['task', 'scout', 'sonic', 'reviewer', 'security-reviewer', '*'] as const
export type OmpSubagentType = (typeof OMP_SUBAGENT_TYPES)[number]
/** follow 跟随对话；pick 主模型派活时按任务选；omp 照 omp 自己的；其余是固定的档位 */
export type OmpSubagentEffort = 'follow' | 'pick' | 'omp' | Effort
export interface OmpSubagentRule {
  /** null：跟随对话；只在走平台线路 / 自定义 API 的会话里起作用 */
  target: SubagentTarget | null
  effort: OmpSubagentEffort
}
export interface OmpSubagentSettings {
  types: Record<OmpSubagentType, OmpSubagentRule>
  /** pick 时主模型最高能选到的档 */
  maxEffort: Effort
}

export const OMP_SUBAGENT_PRESETS = {
  mix: {
    task: 'pick',
    scout: 'medium',
    sonic: 'low',
    reviewer: 'xhigh',
    'security-reviewer': 'max',
    '*': 'follow',
  },
  follow: 'follow',
  pick: 'pick',
  omp: 'omp',
} as const satisfies Record<string, OmpSubagentEffort | Record<OmpSubagentType, OmpSubagentEffort>>
export type OmpSubagentPreset = keyof typeof OMP_SUBAGENT_PRESETS
const presetEffort = (preset: OmpSubagentPreset, type: OmpSubagentType): OmpSubagentEffort => {
  const p = OMP_SUBAGENT_PRESETS[preset]
  return typeof p === 'string' ? p : p[type]
}
/** 一键设置：只换强度，模型不动 */
export const withOmpPreset = (settings: OmpSubagentSettings, preset: OmpSubagentPreset): OmpSubagentSettings => ({
  ...settings,
  types: ompTypes(type => ({ ...settings.types[type], effort: presetEffort(preset, type) })),
})
/** 现在的强度正好是哪一个一键设置；都不是返回 null */
export const ompPresetOf = (settings: OmpSubagentSettings): OmpSubagentPreset | null =>
  (Object.keys(OMP_SUBAGENT_PRESETS) as OmpSubagentPreset[]).find(p =>
    OMP_SUBAGENT_TYPES.every(t => settings.types[t].effort === presetEffort(p, t)),
  ) ?? null
const ompTypes = (rule: (type: OmpSubagentType) => OmpSubagentRule): Record<OmpSubagentType, OmpSubagentRule> =>
  Object.fromEntries(OMP_SUBAGENT_TYPES.map(t => [t, rule(t)])) as Record<OmpSubagentType, OmpSubagentRule>
/** omp 的类型名 → 用哪条规则 */
export const ompRuleOf = (settings: OmpSubagentSettings, type: string): OmpSubagentRule =>
  settings.types[(OMP_SUBAGENT_TYPES as readonly string[]).includes(type) ? (type as OmpSubagentType) : '*']

/** 默认「分档」（2026-11-25 用户定） */
export const DEFAULT_OMP_SUBAGENTS: OmpSubagentSettings = {
  types: ompTypes(type => ({ target: null, effort: presetEffort('mix', type) })),
  maxEffort: 'max',
}

function parseOmp(raw: unknown): OmpSubagentSettings {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const types = (o.types && typeof o.types === 'object' ? o.types : {}) as Record<string, unknown>
  return {
    types: ompTypes(type => {
      const r = (types[type] && typeof types[type] === 'object' ? types[type] : {}) as Record<string, unknown>
      return {
        target: parseTarget(r.target),
        effort: pick<OmpSubagentEffort>(
          ['follow', 'pick', 'omp', ...SUBAGENT_EFFORTS],
          r.effort,
          DEFAULT_OMP_SUBAGENTS.types[type].effort,
        ),
      }
    }),
    maxEffort: subagentEffort(o.maxEffort) ?? DEFAULT_OMP_SUBAGENTS.maxEffort,
  }
}

export const DEFAULT_SUBAGENT_SETTINGS: SubagentSettings = { omp: DEFAULT_OMP_SUBAGENTS }

const id = (v: unknown, pattern: RegExp): string | null => (typeof v === 'string' && pattern.test(v) ? v : null)
/** 模型名：不含控制字符和空白，最长 200 */
// eslint-disable-next-line no-control-regex
const MODEL = /^[^\s\u0000-\u001f\u007f]{1,200}$/
const PROVIDER = /^[A-Za-z0-9_-]{1,64}$/
const GROUP = /^\d{1,20}$/
const pick = <T>(list: readonly T[], v: unknown, fallback: T): T => (list.includes(v as T) ? (v as T) : fallback)

// 读盘和 IPC 共用，只保留 oh-my-pi 支持的配置。
export function parseSubagentSettings(raw: unknown): SubagentSettings {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  return { omp: parseOmp(o.omp) }
}

function parseTarget(raw: unknown): SubagentTarget | null {
  if (!raw || typeof raw !== 'object') return null
  const t = raw as Record<string, unknown>
  const model = id(t.model, MODEL)
  if (!model) return null
  if (t.kind === 'custom') {
    const providerId = id(t.providerId, PROVIDER)
    return providerId ? { kind: 'custom', providerId, model } : null
  }
  if (t.kind === 'platform') {
    const groupId = id(t.groupId, GROUP)
    const account = typeof t.account === 'string' && t.account && t.account.length <= 320 ? t.account : null
    return groupId && account ? { kind: 'platform', groupId, account, model } : null
  }
  return null
}

/** preload 的 window.pixelsky.subagents */
export interface SubagentsBridge {
  get(): Promise<SubagentSettings>
  set(settings: SubagentSettings): Promise<SubagentSettings>
  onChange(callback: (settings: SubagentSettings) => void): () => void
}
