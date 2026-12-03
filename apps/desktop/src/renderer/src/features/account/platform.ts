import { tr } from '../../i18n/core'
// 平台目录 + 全局默认的额度来源（docs/ui/source-switch.md §3）。
// - 目录：管理员公开且当前账号有权限的分组，每个分组的模型一次读齐（先选模型、再选线路）。
// - 全局默认：额度来源、平台的分组和模型、自有时的模型；新任务都用它。已开始的会话用自己记录里的选择（features/engine/hooks.ts）。
import { useEffect, useSyncExternalStore } from 'react'
import { ENGINES, type EngineId } from '@pixelsky/protocol'
import type { AccountState } from '../../../../shared/types/account'
import {
  PLATFORM_OFFLINE,
  type PlatformGroupInfo,
  type PlatformKeyMode,
} from '../../../../shared/types/platform-catalog'
import { platformModelsForEngine } from '../../../../shared/platform-models'
import { speaksPi } from '../../../../shared/provider-protocols'
import { demo } from '@/data/demo'

/** 额度来源：平台、自有、自定义 API（docs/ui/custom-api.md） */
export type CreditSource = 'platform' | 'self' | 'custom'

const creditSource = (v: unknown, fallback: CreditSource): CreditSource =>
  v === 'platform' || v === 'self' || v === 'custom' ? v : fallback

/** 全局默认（保存在本机） */
export interface SourcePreference {
  source: CreditSource
  /** 平台：分组和模型 */
  groupId: string | null
  model: string | null
  /** 自有：模型；null 表示跟随引擎自己的默认 */
  selfModel: string | null
  /** 自定义 API：接口和模型 */
  providerId: string | null
  customModel: string | null
}

/** 目录里的一个分组；models 读失败时 modelsError 有值 */
export interface PlatformGroup extends PlatformGroupInfo {
  modelsError: string | null
}

export interface PlatformState extends SourcePreference {
  /** 已登录的平台账号；null 表示未登录 */
  email: string | null
  /** 按管理员排序 */
  groups: PlatformGroup[]
  /** 目录读过至少一次（区分「还没读」和「读了但是空的」） */
  loaded: boolean
  loading: boolean
  error: string | null
  /** 菜单里不显示的平台模型（只记隐藏的，线路新加的模型默认显示；docs/ui/source-switch.md §8） */
  hiddenModels: string[]
}

const KEY = 'pixelsky.platform.preference.v1'
const HIDDEN_KEY = 'pixelsky.platform.hiddenModels'
const ENGINE_KEY = 'pixelsky.sources.v2'
/** 除 Claude Code 外，每个引擎各自存一份默认（Claude Code 的在 state 里）；像素星空走 Anthropic 线路但模型自己定 */
type OwnEngine = Exclude<EngineId, 'claude'>
const OWN_ENGINES: readonly OwnEngine[] = ['codex', 'pixel', 'omp', 'antigravity', 'dot']
/**
 * 新装还没选过时的默认来源：登录了用平台；没登录时 Codex 用自有（它自己的登录），
 * 像素星空也用平台——它的自有是命令行自己配的 Key，新装多半没配，落到自有只会发出去才报错；平台没登录时输入框直接提示登录。
 * Antigravity 默认用自己的 Google 账号（平台线路要手动选，docs/antigravity-engine.md §13）
 */
export function fallbackSource(engine: OwnEngine, email: string | null): CreditSource {
  if (engine === 'antigravity' || engine === 'dot') return 'self'
  return email || engine === 'pixel' ? 'platform' : 'self'
}
const blankPreference = (engine: OwnEngine): SourcePreference => ({
  source: fallbackSource(engine, null),
  groupId: null,
  model: null,
  selfModel: null,
  providerId: null,
  customModel: null,
})
const enginePreferences: Record<OwnEngine, SourcePreference> = {
  dot: blankPreference('dot'),
  codex: blankPreference('codex'),
  pixel: blankPreference('pixel'),
  omp: blankPreference('omp'),
  antigravity: blankPreference('antigravity'),
}
const engineUnsaved: Record<OwnEngine, boolean> = { codex: true, pixel: true, omp: true, antigravity: true, dot: true }
function readEnginePreferences(raw: string | null): void {
  const all = JSON.parse(raw ?? '{}') as Record<string, Record<string, unknown> | undefined>
  for (const engine of OWN_ENGINES) {
    const saved = all[engine]
    engineUnsaved[engine] = !saved
    if (!saved) continue
    enginePreferences[engine] = {
      source: creditSource(saved.source, 'self'),
      groupId: typeof saved.groupId === 'string' ? saved.groupId : null,
      model: typeof saved.model === 'string' ? saved.model : null,
      selfModel: typeof saved.selfModel === 'string' ? saved.selfModel : null,
      providerId: typeof saved.providerId === 'string' ? saved.providerId : null,
      customModel: typeof saved.customModel === 'string' ? saved.customModel : null,
    }
  }
}
try {
  readEnginePreferences(localStorage.getItem(ENGINE_KEY))
} catch {
  /* 首次使用 */
}
let projections: Partial<Record<EngineId, PlatformState>> = {}
export function groupSupportsEngine(group: PlatformGroupInfo, engine: EngineId): boolean {
  if (engine === 'dot') return false
  const desc = ENGINES[engine]
  // 像素星空两种协议（Messages / Responses）都会说
  if (
    group.supported_apis &&
    !(speaksPi(engine) ? ['messages', 'responses'] : [desc.wireApi]).some(a => group.supported_apis!.includes(a))
  )
    return false
  // 目录里写了 claude 或 codex 的线路像素星空也能用
  if (group.supported_engines)
    return (
      (group.supported_engines as readonly string[]).includes(engine) ||
      (speaksPi(engine) && (group.supported_engines.includes('claude') || group.supported_engines.includes('codex')))
    )
  // 旧目录没有写平台字段的分组，只归给允许的引擎（unlabeledGroups）
  if (!group.platform) return desc.unlabeledGroups
  return desc.platformVendors.includes(group.platform)
}
function saveEnginePreference(engine: OwnEngine, patch: Partial<SourcePreference>): void {
  engineUnsaved[engine] = false
  enginePreferences[engine] = { ...enginePreferences[engine], ...patch }
  if (!window.pixelsky?.demo)
    try {
      localStorage.setItem(
        ENGINE_KEY,
        JSON.stringify(
          Object.fromEntries(OWN_ENGINES.filter(e => !engineUnsaved[e]).map(e => [e, enginePreferences[e]])),
        ),
      )
    } catch {
      /* 保留内存 */
    }
  set({})
}

function readHidden(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? '[]') as unknown
    return Array.isArray(v) ? v.filter((m): m is string => typeof m === 'string') : []
  } catch {
    return []
  }
}

function readPreference(): SourcePreference {
  try {
    const p = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, unknown>
    const s = (v: unknown): string | null => (typeof v === 'string' ? v : null)
    return {
      source: creditSource(p.source, 'platform'),
      groupId: s(p.groupId),
      model: s(p.model),
      selfModel: s(p.selfModel),
      providerId: s(p.providerId),
      customModel: s(p.customModel),
    }
  } catch {
    return { source: 'platform', groupId: null, model: null, selfModel: null, providerId: null, customModel: null }
  }
}

/** 本机还没保存过偏好（新装）：第一次读到账号状态时按「登录了用平台、没登录用自有」定默认 */
let unsaved = (() => {
  try {
    return localStorage.getItem(KEY) === null
  } catch {
    return true
  }
})()
let state: PlatformState = {
  ...readPreference(),
  email: null,
  groups: [],
  loaded: false,
  loading: false,
  error: null,
  hiddenModels: readHidden(),
}
const listeners = new Set<() => void>()
// 其他窗口或设置云同步改了默认来源 / 线路 / 模型（docs/ui/settings-sync.md）：重新读，线路不可用时照常回到默认
if (typeof window !== 'undefined')
  window.addEventListener('storage', e => {
    if (e.storageArea !== localStorage) return
    if (e.key === KEY) {
      unsaved = e.newValue === null
      state = { ...state, ...readPreference() }
    } else if (e.key === HIDDEN_KEY) state = { ...state, hiddenModels: readHidden() }
    else if (e.key === ENGINE_KEY) {
      try {
        readEnginePreferences(e.newValue)
      } catch {
        return
      }
    } else return
    projections = {}
    listeners.forEach(fn => fn())
  })
let started = false
/** 账号变了就加一，丢掉旧账号还没回来的请求 */
let generation = 0

function set(patch: Partial<PlatformState>, persist = false): void {
  state = { ...state, ...patch }
  projections = {}
  // 演示模式和正式版共用本机存储：演示里的选择只改内存，不覆盖真实的默认设置
  if (persist && !window.pixelsky?.demo) {
    unsaved = false
    const { source, groupId, model, selfModel, providerId, customModel } = state
    try {
      localStorage.setItem(KEY, JSON.stringify({ source, groupId, model, selfModel, providerId, customModel }))
    } catch {
      /* 存不下也能用当前选择 */
    }
  }
  listeners.forEach(fn => fn())
}

export function getPlatformState(engine: EngineId = 'claude'): PlatformState {
  if (!projections[engine]) {
    const groups = platformModelsForEngine(
        state.groups.filter(group => groupSupportsEngine(group, engine)),
        engine,
      ),
      preference = engine === 'claude' ? state : enginePreferences[engine]
    const resolved = resolvePlatform(groups, preference.groupId, preference.model)
    projections[engine] = { ...state, ...preference, groups, ...(state.loaded ? resolved : {}) }
  }
  return projections[engine]!
}

// ---------------------------------------------------------------------------
// 纯函数：会话和全局默认共用
// ---------------------------------------------------------------------------

/** 只给 Antigravity 用的分组（其它引擎都不支持） */
export const agyOnly = (g: PlatformGroupInfo): boolean =>
  groupSupportsEngine(g, 'antigravity') && !(['claude', 'codex', 'pixel'] as const).some(e => groupSupportsEngine(g, e))
const agyModels = async (): Promise<string[]> =>
  ((await window.pixelsky?.engine?.catalog('antigravity'))?.models ?? []).map(m => m.id)

/**
 * 只给 Antigravity 的分组列哪些模型（docs/antigravity-engine.md §13）：agy 只认自己目录里的名字，分组只放行白名单里的，
 * 所以取两边都有的（按 agy 的顺序）；agy 没登录、读不到目录时用分组的（平台会话自带 Key，不靠本机登录）；
 * 两边一个都对不上（分组写的是上游改过的名字）时照旧列 agy 的目录
 */
export function agyRouteModels(catalog: string[], group: string[]): string[] {
  if (catalog.length === 0) return group
  const both = catalog.filter(m => group.includes(m))
  return both.length > 0 ? both : catalog
}

/**
 * 只给 Antigravity 的分组的模型：agy 目录（读不到当作空）和分组模型取 agyRouteModels。分组列表里没写模型
 * （云端「为空表示不知道」）时按线路读一次（route），读不到也当作空
 */
export async function agyGroupModels(
  group: string[],
  catalog: () => Promise<string[]>,
  route: () => Promise<string[]>,
): Promise<string[]> {
  const [agy, models] = await Promise.all([catalog().catch(() => []), group.length ? group : route().catch(() => [])])
  return agyRouteModels(agy, models)
}

/** 所有分组的模型并集，按分组顺序、组内顺序去重 */
/** 只能生图的分组（云端生图用，docs/ui/image-gen.md §6）：它的模型（gpt-image…）不进引擎的模型列表 */
export const imageOnlyGroup = (g: PlatformGroupInfo): boolean =>
  !!g.supported_apis?.length && g.supported_apis.every(a => a === 'images')

export function platformModels(groups: PlatformGroup[]): string[] {
  const seen = new Set<string>()
  for (const g of groups) if (!imageOnlyGroup(g)) for (const m of g.models) seen.add(m)
  return [...seen]
}

/**
 * 包含这个模型的分组（对话能用的线路），按有效倍率从低到高；倍率相同按管理员排序。
 * 只能生图的分组不算：它也列着 gpt-6 这类模型，算进来菜单会多数线路、最低倍率也可能取到它
 */
export function groupsForModel(groups: PlatformGroup[], model: string | null): PlatformGroup[] {
  return groups
    .map((g, i) => ({ g, i }))
    .filter(({ g }) => !imageOnlyGroup(g) && (model ? g.models.includes(model) : g.models.length > 0))
    .sort((a, b) => a.g.rate_multiplier - b.g.rate_multiplier || a.i - b.i)
    .map(({ g }) => g)
}

/**
 * 把（分组，模型）对齐到目录：先保模型——模型还在就换到包含它的分组（原分组有就不动，否则取倍率最低的）；
 * 模型不在了就保分组、取分组的第一个模型；都不在了取第一个有模型的分组。目录为空时两者都是 null。
 */
export function resolvePlatform(
  groups: PlatformGroup[],
  groupId: string | null,
  model: string | null,
): { groupId: string | null; model: string | null } {
  if (model) {
    const current = groups.find(g => g.id === groupId && g.models.includes(model))
    if (current) return { groupId: current.id, model }
    const cheapest = groupsForModel(groups, model)[0]
    if (cheapest) return { groupId: cheapest.id, model }
  }
  const group = groups.find(g => g.id === groupId && g.models.length > 0) ?? groups.find(g => g.models.length > 0)
  return group ? { groupId: group.id, model: group.models[0] } : { groupId: null, model: null }
}

/** 余额计费的分组在余额 ≤ 0 时发不出去（订阅额度的分组不看余额） */
export function needsBalance(group: PlatformGroupInfo | undefined): boolean {
  return !!group && group.billing_source !== 'plan_only'
}

/**
 * 余额计费的线路在余额 ≤ 0 时，Sub2api 连这条线路的模型列表都不给读（/v1/models 也做计费检查，返回 403），
 * 适配层只报「无法读取该分组的模型」。这种情况单独说清楚，别让人以为是后台没配模型。
 */
export function balanceBlocked(group: PlatformGroup, balance: number | null): boolean {
  return group.models.length === 0 && needsBalance(group) && balance !== null && balance <= 0
}

/** 一条线路读不出模型的原因；能用时为 null */
export function groupProblem(group: PlatformGroup, balance: number | null): string | null {
  if (balanceBlocked(group, balance)) return tr('account.platform.insufficientBalanceAddCredits')
  if (group.modelsError) return tr('account.platform.couldNotLoadModels', { p0: group.modelsError })
  return group.models.length === 0 ? tr('account.platform.noModelsAvailableOn') : null
}

/** 平台没有可用线路时给用户看的原因，balance 为真时提示充值 */
export function noRouteReason(
  s: Pick<PlatformState, 'groups' | 'error'>,
  balance: number | null,
): { message: string; balance: boolean } {
  if (s.groups.length === 0) return { message: s.error ?? tr('account.platform.noRoutesAvailableAsk'), balance: false }
  if (s.groups.every(g => balanceBlocked(g, balance))) {
    return {
      get message() {
        return tr('account.platform.insufficientBalanceAllAvailable')
      },
      balance: true,
    }
  }
  const first = s.groups.map(g => groupProblem(g, balance)).find(Boolean)
  return { message: first ?? s.error ?? tr('account.platform.noModelsAvailableOn2'), balance: false }
}

export function billingLabel(group: PlatformGroupInfo): string {
  return group.billing_source === 'plan_only'
    ? tr('account.platform.subscriptionCredits')
    : tr('account.platform.balanceBilling')
}

/** ×0.8、×1、×0.125（最多三位小数） */
export function formatMultiplier(rate: number): string {
  return `×${Number(rate.toFixed(3))}`
}

// ---------------------------------------------------------------------------
// 目录读取
// ---------------------------------------------------------------------------

/**
 * 重读目录后 Claude Code 默认的（分组，模型）：只在 Claude Code 能用的分组里对齐；
 * 有分组读模型失败（比如余额 ≤ 0 时按余额计费的分组读不出模型）就不改已存的选择，免得充值后回不去。
 */
export function refreshedSelection(
  groups: PlatformGroup[],
  groupId: string | null,
  model: string | null,
): { groupId?: string | null; model?: string | null } {
  const own = platformModelsForEngine(
    groups.filter(g => groupSupportsEngine(g, 'claude')),
    'claude',
  )
  return own.some(g => g.modelsError) ? {} : resolvePlatform(own, groupId, model)
}

/** 正在读目录时切换了扣费 Key：读完再读一次，线路上的 Key 标签才对 */
let reloadAfter = false

/** 切换扣费用的 Key 后重读目录（docs/ui/platform-key-mode.md）；演示模式按演示数据现算 */
export function reloadPlatformKeys(mode: PlatformKeyMode): void {
  if (window.pixelsky?.demo) {
    const keys = demo().platformKeys(mode)
    set({ groups: state.groups.map(g => ({ ...g, key: keys[g.id] ?? null })) })
    return
  }
  if (state.loading) reloadAfter = true
  else void refreshPlatform()
}

/**
 * 合并一次读目录的结果（网络时好时坏时线路不能忽有忽无）：某个分组的模型没读到，先用上次读到的，
 * 再用分组目录里自带的；都没有才算这个分组读失败。stale 表示用了旧的，过一会儿要再读一次
 */
export function mergeGroupModels(
  list: PlatformGroupInfo[],
  results: PromiseSettledResult<string[]>[],
  previous: readonly PlatformGroup[],
): { groups: PlatformGroup[]; stale: boolean } {
  let stale = false
  const groups = list.map((g, i): PlatformGroup => {
    const r = results[i]
    if (r?.status === 'fulfilled') return { ...g, models: r.value, modelsError: null }
    // 只有连不上云端才沿用旧的；云端明确拒绝（分组没公开、没有可用的 Key）照常显示错误
    const offline = r?.status === 'rejected' && isOffline(r.reason)
    const before = previous.find(p => p.id === g.id && p.models.length > 0)?.models
    const fallback = offline ? (before ?? (g.models.length > 0 ? g.models : null)) : null
    if (fallback) {
      stale = true
      return { ...g, models: fallback, modelsError: null }
    }
    return {
      ...g,
      models: [],
      modelsError: (r?.status === 'rejected' && errorText(r.reason)) || tr('account.platform.failedToLoad'),
    }
  })
  return { groups, stale }
}

/** 主进程标了「连不上云端」的错误（PLATFORM_OFFLINE） */
const isOffline = (e: unknown): boolean => e instanceof Error && e.message.includes(PLATFORM_OFFLINE)
/** 给人看的错误文字：去掉标记 */
const errorText = (e: unknown): string => ((e as Error)?.message ?? '').replace(`${PLATFORM_OFFLINE} `, '')

/** 上次读到的目录（按账号）：冷启动时云端连不上也有线路可选 */
const CATALOG_KEY = 'pixelsky.platform.catalog'

function saveCatalog(email: string, groups: PlatformGroup[]): void {
  try {
    localStorage.setItem(CATALOG_KEY, JSON.stringify({ email, groups: groups.filter(g => g.models.length > 0) }))
  } catch {
    /* 存不下就下次再读 */
  }
}

/** 读上次存的目录；不是这个账号的、格式不对的当没有 */
export function readCatalog(raw: string | null, email: string): PlatformGroup[] {
  try {
    const v = JSON.parse(raw ?? 'null') as { email?: unknown; groups?: unknown } | null
    if (!v || v.email !== email || !Array.isArray(v.groups)) return []
    return (v.groups as PlatformGroup[]).filter(
      g =>
        !!g &&
        typeof g.id === 'string' &&
        typeof g.name === 'string' &&
        Array.isArray(g.models) &&
        g.models.length > 0 &&
        g.models.every(m => typeof m === 'string'),
    )
  } catch {
    return []
  }
}

/** 读目录失败或用了旧的：过 30 秒再读一次（只排一次，读成功了清掉） */
const RETRY_MS = 30_000
let retryTimer: ReturnType<typeof setTimeout> | null = null
let retryGen = -1
function retryLater(gen: number): void {
  // 换了账号：上一个账号排的那次作废，给新账号重排
  if (retryTimer && retryGen === gen) return
  if (retryTimer) clearTimeout(retryTimer)
  retryGen = gen
  retryTimer = setTimeout(() => {
    retryTimer = null
    if (gen === generation) void refreshPlatform()
  }, RETRY_MS)
}

export async function refreshPlatform(): Promise<void> {
  const api = window.pixelsky?.platformCatalog
  // 演示模式用假目录，不请求真实服务
  if (!api || window.pixelsky?.demo || !state.email || state.loading) return
  reloadAfter = false
  const gen = generation
  const email = state.email
  set({ loading: true, error: null })
  try {
    const list = await api.groups()
    // 每个分组的模型一起读：先选模型、再选线路需要全部分组的模型
    // 只给 Antigravity 的分组（Gemini）：agy 目录和分组模型取交集，读不到目录时用分组的（agyRouteModels）
    const models = await Promise.allSettled(
      list.map(g => (agyOnly(g) ? agyGroupModels(g.models, agyModels, () => api.models(g.id)) : api.models(g.id))),
    )
    if (gen !== generation) return
    const previous = state.groups.length > 0 ? state.groups : readCatalog(localStorage.getItem(CATALOG_KEY), email)
    const { groups, stale } = mergeGroupModels(list, models, previous)
    const anyModel = groups.some(g => g.models.length > 0)
    const error =
      groups.length > 0 && !anyModel
        ? (groups.find(g => g.modelsError)?.modelsError ?? tr('account.platform.noModelsAvailableIn'))
        : null
    set(
      { groups, loaded: true, loading: false, error, ...refreshedSelection(groups, state.groupId, state.model) },
      true,
    )
    if (anyModel) saveCatalog(email, groups)
    // 只为「连不上」再读：云端明确拒绝的分组再读也一样，不每 30 秒重试
    if (stale || models.some(r => r.status === 'rejected' && isOffline(r.reason))) retryLater(gen)
  } catch (e) {
    if (gen === generation) {
      // 连不上云端：留着上次的线路，没有就用本机存的，过一会儿再读；云端明确报错照常清空、显示错误
      const kept = !isOffline(e)
        ? []
        : state.groups.length > 0
          ? state.groups
          : readCatalog(localStorage.getItem(CATALOG_KEY), email)
      set(
        kept.length > 0
          ? {
              groups: kept,
              loaded: true,
              loading: false,
              error: null,
              ...refreshedSelection(kept, state.groupId, state.model),
            }
          : { groups: [], loaded: true, loading: false, error: errorText(e) },
      )
      if (isOffline(e)) retryLater(gen)
    }
  }
  if (reloadAfter && gen === generation) void refreshPlatform()
}

// ---------------------------------------------------------------------------
// 全局默认（还没开始的会话改的就是它）
// ---------------------------------------------------------------------------

export function setDefaultSource(source: CreditSource, engine: EngineId = 'claude'): void {
  if (engine !== 'claude') {
    saveEnginePreference(engine, { source })
    return
  }
  set({ source }, true)
}

/** 平台：换模型，分组按「先保模型」对齐 */
export function setDefaultModel(model: string, engine: EngineId = 'claude', groupId?: string): void {
  const current = getPlatformState(engine),
    // 指定的线路没有这个模型时 resolvePlatform 会换到有它的线路
    patch = { source: 'platform' as const, ...resolvePlatform(current.groups, groupId ?? current.groupId, model) }
  if (engine !== 'claude') saveEnginePreference(engine, patch)
  else set(patch, true)
}

/** 平台：换线路（分组）；分组没有当前模型时取它的第一个模型 */
export function setDefaultGroup(groupId: string, engine: EngineId = 'claude'): void {
  const current = getPlatformState(engine),
    group = current.groups.find(g => g.id === groupId)
  if (!group || group.models.length === 0) return
  const patch = {
    source: 'platform' as const,
    groupId,
    model: current.model && group.models.includes(current.model) ? current.model : group.models[0],
  }
  if (engine !== 'claude') saveEnginePreference(engine, patch)
  else set(patch, true)
}

/** 自定义 API：换接口或模型 */
export function setDefaultCustom(providerId: string, customModel: string | null, engine: EngineId = 'claude'): void {
  const patch = { source: 'custom' as const, providerId, customModel }
  if (engine !== 'claude') saveEnginePreference(engine, patch)
  else set(patch, true)
}

export function setDefaultSelfModel(selfModel: string | null, engine: EngineId = 'claude'): void {
  if (engine !== 'claude') {
    saveEnginePreference(engine, { source: 'self', selfModel })
    return
  }
  set({ source: 'self', selfModel }, true)
}

// ---------------------------------------------------------------------------
// 菜单里显示哪些模型（§8）
// ---------------------------------------------------------------------------

function saveHidden(hiddenModels: string[]): void {
  set({ hiddenModels })
  if (window.pixelsky?.demo) return
  try {
    localStorage.setItem(HIDDEN_KEY, JSON.stringify(hiddenModels))
  } catch {
    /* 存不下也能用 */
  }
}

export function setModelHidden(model: string, hidden: boolean): void {
  const rest = state.hiddenModels.filter(m => m !== model)
  saveHidden(hidden ? [...rest, model] : rest)
}

/** 一次显示 / 隐藏一批（设置页的组开关、「隐藏旧版本」，docs/ui/menu-models.md） */
export function setModelsHidden(models: readonly string[], hidden: boolean): void {
  const rest = state.hiddenModels.filter(m => !models.includes(m))
  saveHidden(hidden ? [...rest, ...models] : rest)
}

export function showAllModels(): void {
  saveHidden([])
}

/** 菜单里列出的模型：隐藏的不列，但 keep 里的（正在用的、默认的）照常显示，免得选中的东西不见了 */
export function visibleModels(models: string[], hidden: string[], keep: Array<string | null>): string[] {
  return models.filter(m => !hidden.includes(m) || keep.includes(m))
}

/** 按名字过滤模型（忽略大小写、空格和连字符） */
export function matchModels(models: string[], query: string): string[] {
  const norm = (s: string) => s.toLowerCase().replace(/[\s-]+/g, '')
  const q = norm(query)
  return q ? models.filter(m => norm(m).includes(q)) : models
}

/** 「设为默认」：把一个会话的选择写回全局默认 */
export function saveDefault(p: Partial<SourcePreference>, engine: EngineId = 'claude'): void {
  if (engine !== 'claude') {
    saveEnginePreference(engine, p)
    return
  }
  set(p, true)
}

// ---------------------------------------------------------------------------
// 订阅
// ---------------------------------------------------------------------------

function start(): void {
  if (started) return
  started = true
  if (window.pixelsky?.demo) {
    // 演示模式：假目录，选择照常保存在内存里；扣费 Key 一开始是默认的自动
    const keys = demo().platformKeys('auto')
    const groups = demo().platformGroups.map(g => ({ ...g, key: keys[g.id] ?? null, modelsError: null }))
    set({ email: demo().account.email, groups, loaded: true, ...resolvePlatform(groups, state.groupId, state.model) })
    return
  }
  const account = window.pixelsky?.account
  if (!account) return
  let pushed = false
  const apply = (next: AccountState, initial: boolean): void => {
    const email = next.status === 'signed-in' ? next.account.email : null
    if (email === state.email) {
      // 启动时没登录（email 和初始值一样是 null）：新装就把默认定为自有
      if (initial && unsaved) set({ source: 'self' }, true)
      return
    }
    generation++
    // 登录默认平台（D023）：这次运行中新登录的账号把默认来源设回平台；启动时读到的已登录状态不改用户的选择。
    // 新装还没选过：没登录就默认自有，免得第一次打开就被「请登录」挡住
    // 已经选了自定义 API 的不改：自定义 API 不依赖平台账号
    const source: CreditSource | undefined =
      !initial && email ? 'platform' : unsaved ? (email ? 'platform' : 'self') : undefined
    for (const engine of OWN_ENGINES)
      if ((source && enginePreferences[engine].source !== 'custom') || engineUnsaved[engine])
        saveEnginePreference(engine, {
          source: source === 'platform' ? source : fallbackSource(engine, email),
        })
    const claudeSource = state.source === 'custom' ? undefined : source
    set(
      {
        email,
        groups: [],
        loaded: false,
        loading: false,
        error: null,
        ...(claudeSource ? { source: claudeSource } : {}),
      },
      !!email || unsaved,
    )
    if (email) void refreshPlatform()
  }
  account.onChange(next => {
    pushed = true
    apply(next, false)
  })
  void account
    .getState()
    .then(next => {
      if (!pushed) apply(next, true)
    })
    .catch(() => undefined)
}

/** 不按引擎筛的目录：模型通道菜单要看一个平台模型能交给哪些引擎跑（docs/ui/model-channels.md §2.5） */
export type PlatformCatalog = Pick<PlatformState, 'email' | 'groups' | 'loaded' | 'loading' | 'error' | 'hiddenModels'>
let catalogView: { from: PlatformState; view: PlatformCatalog } | null = null
export function getPlatformCatalog(): PlatformCatalog {
  if (catalogView?.from !== state) {
    const { email, groups, loaded, loading, error, hiddenModels } = state
    catalogView = { from: state, view: { email, groups, loaded, loading, error, hiddenModels } }
  }
  return catalogView.view
}

export function usePlatformCatalog(): PlatformCatalog {
  useEffect(start, [])
  return useSyncExternalStore(fn => {
    listeners.add(fn)
    return () => listeners.delete(fn)
  }, getPlatformCatalog)
}

export function usePlatform(engine: EngineId = 'claude'): PlatformState {
  useEffect(start, [])
  return useSyncExternalStore(
    fn => {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    () => getPlatformState(engine),
  )
}
