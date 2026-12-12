// AI 成员模板：由原 4 个固定胶囊升级为用户可增删改、排序、导入导出的完整成员模板。
// 存在本机（localStorage），未修改的预置模板随界面语言动态显示文案。
import { useSyncExternalStore } from 'react'
import {
  EFFORTS,
  PERMISSION_MODES,
  isSessionOnlyEffort,
  type Effort,
  type EngineId,
  type PermissionMode,
} from '@pixelsky/protocol'
import { tr, type TranslationKey } from '../../i18n/core'
import { cleanAvatar } from '../../../../shared/channels/avatar'
import type { AgentAvatar, AgentTools } from '../../../../shared/types/channels'
import type { SourceKey } from './agentSource'

const KEY = 'pixelsky.channels.memberTemplates'
export const MEMBER_TEMPLATE_MAX = 40
export const MEMBER_TEMPLATE_LABEL_MAX = 24
export const MEMBER_INSTRUCTIONS_MAX = 2000

export type MemberTemplateToggle = 'follow' | 'on' | 'off'

export interface MemberTemplate {
  id: string
  builtin?: boolean
  modified?: boolean
  pinned: boolean
  label: string
  memberName?: string
  avatar?: AgentAvatar | null
  instructions: string
  engine?: EngineId | ''
  source?: SourceKey | ''
  model?: string
  groupId?: string | null
  effort?: Effort | ''
  permission?: PermissionMode | ''
  fast?: MemberTemplateToggle | ''
  ultracode?: MemberTemplateToggle | ''
  mode?: 'per-task' | 'shared' | ''
  tools?: AgentTools | null
  updatedAt: number
}

export interface MemberTemplateState {
  items: MemberTemplate[]
}

export const MEMBER_TEMPLATE_PARTS = ['identity', 'model', 'advanced'] as const
export type MemberTemplatePart = (typeof MEMBER_TEMPLATE_PARTS)[number]

interface BuiltinSeed {
  id: string
  labelKey: TranslationKey
  textKey: TranslationKey
  avatar: AgentAvatar
  effort: Effort
  permission: PermissionMode
  mode: 'per-task' | 'shared'
}

const BUILTIN_SEEDS: readonly BuiltinSeed[] = [
  {
    id: 'builtin:frontend',
    labelKey: 'channels.agent.template.frontend',
    textKey: 'channels.agent.template.frontendText',
    avatar: { style: 'icon', color: 'blue', icon: 'code' },
    effort: 'medium',
    permission: 'edits',
    mode: 'per-task',
  },
  {
    id: 'builtin:review',
    labelKey: 'channels.agent.template.review',
    textKey: 'channels.agent.template.reviewText',
    avatar: { style: 'icon', color: 'yellow', icon: 'shield' },
    effort: 'high',
    permission: 'plan',
    mode: 'per-task',
  },
  {
    id: 'builtin:docs',
    labelKey: 'channels.agent.template.docs',
    textKey: 'channels.agent.template.docsText',
    avatar: { style: 'icon', color: 'teal', icon: 'pen' },
    effort: 'low',
    permission: 'edits',
    mode: 'per-task',
  },
  {
    id: 'builtin:release',
    labelKey: 'channels.agent.template.release',
    textKey: 'channels.agent.template.releaseText',
    avatar: { style: 'icon', color: 'orange', icon: 'box' },
    effort: 'medium',
    permission: 'ask',
    mode: 'per-task',
  },
]

const SEED_MAP = new Map(BUILTIN_SEEDS.map(s => [s.id, s]))

export function createBuiltinTemplates(): MemberTemplate[] {
  return BUILTIN_SEEDS.map(s => ({
    id: s.id,
    builtin: true,
    modified: false,
    pinned: true,
    label: tr(s.labelKey),
    memberName: tr(s.labelKey),
    avatar: { ...s.avatar },
    instructions: tr(s.textKey),
    effort: s.effort,
    permission: s.permission,
    mode: s.mode,
    updatedAt: 0,
  }))
}

/** 未修改过的内置模板随界面语言取实时文案；改过的用用户保存的内容 */
export function resolveMemberTemplate(t: MemberTemplate): MemberTemplate {
  if (!t.builtin || t.modified) return t
  const seed = SEED_MAP.get(t.id)
  if (!seed) return t
  const label = tr(seed.labelKey)
  return {
    ...t,
    label,
    memberName: label,
    instructions: tr(seed.textKey),
  }
}

const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null)

function parseTools(raw: unknown): AgentTools | null | undefined {
  if (raw === null) return null
  if (!raw || typeof raw !== 'object') return undefined
  const r = raw as { mode?: unknown; ids?: unknown }
  if (r.mode !== 'only' || !Array.isArray(r.ids)) return undefined
  return { mode: 'only', ids: r.ids.filter((x): x is string => typeof x === 'string' && !!x).slice(0, 100) }
}

function parseToggle(v: unknown): MemberTemplateToggle | '' | undefined {
  return v === 'follow' || v === 'on' || v === 'off' || v === '' ? v : undefined
}

function parseSource(v: unknown): SourceKey | '' | undefined {
  if (v === '' || v === 'self' || v === 'platform') return v
  if (typeof v === 'string' && v.startsWith('custom:') && v.length > 7) return v as SourceKey
  return undefined
}

export function parseMemberTemplate(raw: unknown): MemberTemplate | null {
  const p = raw as Record<string, unknown> | null
  if (!p || !str(p.id) || !str(p.label)) return null
  const out: MemberTemplate = {
    id: p.id as string,
    pinned: p.pinned !== false,
    label: (p.label as string).slice(0, MEMBER_TEMPLATE_LABEL_MAX),
    instructions: typeof p.instructions === 'string' ? p.instructions.slice(0, MEMBER_INSTRUCTIONS_MAX) : '',
    updatedAt: typeof p.updatedAt === 'number' ? p.updatedAt : 0,
  }
  if (typeof p.builtin === 'boolean') out.builtin = p.builtin
  if (typeof p.modified === 'boolean') out.modified = p.modified
  if (typeof p.memberName === 'string') out.memberName = p.memberName.slice(0, 40)
  if (p.avatar === null) out.avatar = null
  else if (p.avatar !== undefined) {
    const av = cleanAvatar(p.avatar)
    if (av) out.avatar = av
  }
  if (typeof p.engine === 'string') out.engine = p.engine as EngineId | ''
  const src = parseSource(p.source)
  if (src !== undefined) out.source = src
  if (typeof p.model === 'string') out.model = p.model
  if (typeof p.groupId === 'string' || p.groupId === null) out.groupId = p.groupId
  if (p.effort === '' || (EFFORTS.includes(p.effort as Effort) && !isSessionOnlyEffort(p.effort as Effort)))
    out.effort = p.effort as Effort | ''
  if (p.permission === '' || PERMISSION_MODES.includes(p.permission as PermissionMode))
    out.permission = p.permission as PermissionMode | ''
  const fast = parseToggle(p.fast)
  if (fast !== undefined) out.fast = fast
  const ultra = parseToggle(p.ultracode)
  if (ultra !== undefined) out.ultracode = ultra
  if (p.mode === 'per-task' || p.mode === 'shared' || p.mode === '') out.mode = p.mode
  const tools = parseTools(p.tools)
  if (tools !== undefined) out.tools = tools
  return out
}

export function parseMemberTemplates(text: string | null): MemberTemplateState {
  if (text === null) return { items: createBuiltinTemplates() }
  try {
    const raw = JSON.parse(text) as { items?: unknown } | unknown[] | null
    const list = Array.isArray(raw) ? raw : raw && Array.isArray(raw.items) ? raw.items : null
    if (!list) return { items: createBuiltinTemplates() }
    const items = list
      .map(parseMemberTemplate)
      .filter((t): t is MemberTemplate => t !== null)
      .slice(0, MEMBER_TEMPLATE_MAX)
    return { items }
  } catch {
    return { items: createBuiltinTemplates() }
  }
}

export const sameTemplateLabel = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase()

export function withMemberTemplate(state: MemberTemplateState, tpl: MemberTemplate): MemberTemplateState {
  const exists = state.items.some(t => t.id === tpl.id)
  if (!exists && state.items.length >= MEMBER_TEMPLATE_MAX)
    throw new Error(tr('channels.agent.tpl.full', { n: MEMBER_TEMPLATE_MAX }))
  return {
    items: exists ? state.items.map(t => (t.id === tpl.id ? tpl : t)) : [...state.items, tpl],
  }
}

export function withoutMemberTemplate(state: MemberTemplateState, id: string): MemberTemplateState {
  return { items: state.items.filter(t => t.id !== id) }
}

export function moveMemberTemplate(state: MemberTemplateState, id: string, delta: -1 | 1): MemberTemplateState {
  const idx = state.items.findIndex(t => t.id === id)
  const next = idx + delta
  if (idx < 0 || next < 0 || next >= state.items.length) return state
  const items = [...state.items]
  const [item] = items.splice(idx, 1)
  items.splice(next, 0, item)
  return { items }
}

export function restoreBuiltinTemplates(state: MemberTemplateState): MemberTemplateState {
  const custom = state.items.filter(t => !t.builtin)
  return { items: [...createBuiltinTemplates(), ...custom].slice(0, MEMBER_TEMPLATE_MAX) }
}

export function templateFromAgentForm(input: {
  id: string
  label: string
  pinned: boolean
  builtin?: boolean
  parts: readonly MemberTemplatePart[]
  name: string
  avatar: AgentAvatar | null
  instructions: string
  engine: EngineId
  source: SourceKey
  model: string
  groupId: string | null
  effort: Effort | ''
  permission: PermissionMode | ''
  fast: MemberTemplateToggle
  ultracode: MemberTemplateToggle
  mode: 'per-task' | 'shared'
  tools: AgentTools | null
}): MemberTemplate {
  const label = input.label.trim().slice(0, MEMBER_TEMPLATE_LABEL_MAX)
  const has = (p: MemberTemplatePart) => input.parts.includes(p)
  const out: MemberTemplate = {
    id: input.id,
    ...(input.builtin ? { builtin: true, modified: true } : {}),
    pinned: input.pinned,
    label,
    instructions: has('identity') ? input.instructions.slice(0, MEMBER_INSTRUCTIONS_MAX) : '',
    updatedAt: Date.now(),
  }
  if (has('identity')) {
    const memberName = input.name.trim().slice(0, 40)
    if (memberName) out.memberName = memberName
    if (input.avatar) out.avatar = { ...input.avatar }
  }
  if (has('model')) {
    out.engine = input.engine
    out.source = input.source
    out.model = input.model
    out.groupId = input.groupId
    out.effort = input.effort
    out.permission = input.permission
    out.fast = input.fast
    out.ultracode = input.ultracode
  }
  if (has('advanced')) {
    out.mode = input.mode
    out.tools = input.tools ? { mode: 'only', ids: [...input.tools.ids] } : null
  }
  return out
}

export function importMemberTemplatesJson(text: string): MemberTemplate[] {
  const raw = JSON.parse(text) as unknown
  const arr = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { items?: unknown }).items)
      ? (raw as { items: unknown[] }).items
      : null
  if (!arr || !arr.length) throw new Error(tr('channels.agent.tpl.importBad'))
  const parsed = arr
    .map((item, i) => {
      const obj = item && typeof item === 'object' ? (item as Record<string, unknown>) : null
      return parseMemberTemplate(obj ? { ...obj, id: str(obj.id) ?? `tpl-${Date.now()}-${i}` } : null)
    })
    .filter((t): t is MemberTemplate => t !== null)
    .slice(0, MEMBER_TEMPLATE_MAX)
  if (!parsed.length) throw new Error(tr('channels.agent.tpl.importBad'))
  // 粘贴的内容里 id 重复的：后面的换一个新 id，各算一个模板
  const seen = new Set<string>()
  return parsed.map((t, i) => {
    const out = seen.has(t.id) ? { ...t, id: `tpl-${Date.now()}-dup${i}` } : t
    seen.add(out.id)
    return out
  })
}

/** 导入并进现有的模板：id 相同的换成导入的，其余接在后面；原来的模板不动 */
export function mergeMemberTemplates(state: MemberTemplateState, list: readonly MemberTemplate[]): MemberTemplateState {
  const incoming = new Map(list.map(t => [t.id, t]))
  const kept = new Set(state.items.map(t => t.id))
  const items = [...state.items.map(t => incoming.get(t.id) ?? t), ...list.filter(t => !kept.has(t.id))]
  if (items.length > MEMBER_TEMPLATE_MAX) throw new Error(tr('channels.agent.tpl.full', { n: MEMBER_TEMPLATE_MAX }))
  return { items }
}

let state: MemberTemplateState =
  typeof localStorage !== 'undefined'
    ? parseMemberTemplates(localStorage.getItem(KEY))
    : { items: createBuiltinTemplates() }
const listeners = new Set<() => void>()

export function setMemberTemplates(next: MemberTemplateState): void {
  localStorage.setItem(KEY, JSON.stringify({ version: 1, ...next }))
  state = next
  for (const l of listeners) l()
}

export function useMemberTemplates(): MemberTemplateState {
  return useSyncExternalStore(
    fn => {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    () => state,
  )
}
