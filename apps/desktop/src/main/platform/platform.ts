import { randomBytes } from 'node:crypto'
import { rememberCall } from './billing'
import { platformGateway, type GatewaySession } from './gateway'
import { shrinkDataUrl } from './shrink-image'
import {
  engineProviderProtocols,
  groupEngines,
  pixelApi,
  pixelGatewayEnv,
  pixelSubagentRoute,
  type PixelApi,
} from './pixel-env'
import { compactWindows, longContextModels } from './compact-window'
import { vendorModels, vendorSmallModel } from './vendor-models'
import { once } from 'node:events'
import { mkdirSync, readdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import { localRoot } from '../app/data-dir'
import {
  LONG_CACHE_GROUPS,
  autoAudioInput,
  longCacheOn,
  officialPrice,
  type EngineId,
  type SessionRecord,
} from '@pixelsky/protocol'
import {
  CLAUDE_COMPACT_MARKER,
  CODEX_ROUTE_MODELS_ENV,
  CODEX_INPUT_ENV,
  CODEX_WINDOW_ENV,
  logger,
  LONG_CONTEXT_ENV,
  OMP_SUBAGENTS_ENV,
  claudeModelName,
  pixelAutoWindow,
  rewriteCompaction,
  type CompactionRequestReport,
  type PlatformRouteResult,
} from '@pixelsky/engine'
import { PLATFORM_OFFLINE, type PlatformGroupInfo, type PlatformGroupKey } from '../../shared/types/platform-catalog'
import { isUnreachable } from '../account/ip-fallback'
import { platformModelApi, platformModelSupportsEngine } from '../../shared/platform-models'
import { speaksPi } from '../../shared/provider-protocols'
import { onAccountChange, platformBalance, platformFetch, signedInEmail } from '../account/account'
import { initKeyMode } from './key-mode'
import * as ipc from '../ipc/guard'
import type { ProviderStore, ResolvedProvider } from '../core/providers/store'
import { smallModelOf } from '../core/providers/upstream'
import {
  DEFAULT_SUBAGENT_SETTINGS,
  type SubagentSettings,
  type SubagentSite,
  type SubagentTarget,
} from '../../shared/types/subagents'
import type { DispatchCatalog } from '../../shared/subagent-dispatch'
import {
  DISPATCH_TOKEN_ENV,
  answerOmpSubagent,
  answerSubagentOptions,
  ompSubagentSnapshot,
  staleSubagentKey,
  subagentRouteKey,
} from './subagent-options'

const log = logger('subagents')
const groupLog = logger('platform')

async function jsonRequest(path: string, method = 'GET'): Promise<unknown> {
  // 只读的目录请求：连不上时改连备用 IP（docs/network-fallback.md）；还是连不上就带上标记，界面据此沿用上次的线路
  const res = await platformFetch(path, { method, signal: AbortSignal.timeout(30_000) }, { fallback: true }).catch(
    (e: unknown) => {
      if (isUnreachable(e)) throw new Error(`${PLATFORM_OFFLINE} 连不上云端，请检查网络后重试`)
      throw e
    },
  )
  const body = (await res.json()) as { data?: unknown; error?: unknown }
  if (!res.ok) throw new Error(typeof body.error === 'string' ? body.error : '平台服务暂时不可用，请刷新重试')
  return body.data
}

/**
 * 最近读到的分组：platform（openai / anthropic …）和 supported_apis，像素星空按它们选 Responses 还是 Messages；
 * 名字写在子智能体卡片上。存一份到磁盘（groupCacheFile）：重启后续接的会话在界面读分组目录之前就要选协议
 */
type GroupBrief = Pick<PlatformGroupInfo, 'platform' | 'name' | 'supported_apis' | 'audio_input'>
const groupCache = new Map<string, GroupBrief>()
let groupCacheFile: string | null = null

/** 读上次存的分组（只在内存里还没有时补上）；文件坏了当没有 */
export function loadGroupCache(file: string): void {
  groupCacheFile = file
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return
  for (const [id, g] of Object.entries(raw as Record<string, Partial<GroupBrief>>)) {
    if (!/^\d+$/.test(id) || groupCache.has(id) || !g || typeof g.platform !== 'string') continue
    const apis = Array.isArray(g.supported_apis) ? g.supported_apis.filter(a => typeof a === 'string') : undefined
    groupCache.set(id, {
      platform: g.platform,
      name: typeof g.name === 'string' ? g.name : '',
      supported_apis: apis,
      ...(g.audio_input === true ? { audio_input: true } : {}),
    })
  }
}

/** 线路的协议信息；没读到过返回 null */
export function groupBrief(id: string): GroupBrief | null {
  return groupCache.get(id) ?? null
}

function rememberGroups(groups: PlatformGroupInfo[]): void {
  for (const g of groups)
    groupCache.set(g.id, {
      platform: g.platform,
      name: g.name,
      supported_apis: Array.isArray(g.supported_apis) ? g.supported_apis : undefined,
      ...(g.audio_input ? { audio_input: true } : {}),
    })
  if (!groupCacheFile) return
  try {
    writeFileSync(groupCacheFile, JSON.stringify(Object.fromEntries(groupCache)), { mode: 0o600 })
  } catch (error) {
    groupLog.warn('存不下分组目录', { error: (error as Error).message })
  }
}

/** 在后台读一次分组目录（登录后、还没读到会话的分组时），之后启动的进程就能按它选协议；同时只读一次 */
let refreshing: Promise<unknown> | null = null
export function refreshGroups(): void {
  if (refreshing || !signedInEmail()) return
  refreshing = platformGroups()
    .catch(error => groupLog.info('读分组目录失败', { error: (error as Error).message }))
    .finally(() => (refreshing = null))
}

/**
 * 云端线路上像素星空用哪种协议（Pi 的协议在进程启动时定下）：先看模型名，再看分组目录。
 * 分组还没读到（磁盘上也没有）时先按 Anthropic，并在后台读一次目录
 */
export function platformPixelApi(groupId: string, model: string | null): PixelApi {
  const group = groupBrief(groupId)
  if (!group && !platformModelApi(model)) {
    groupLog.info('还没读到分组目录，先按 Messages 协议启动', { groupId })
    refreshGroups()
  }
  return pixelApi({ groupPlatform: group?.platform ?? null, groupApis: group?.supported_apis ?? null, model })
}

/** 最近读到的分组模型：DeepSeek 这类没有 Claude 模型的线路，启动 Claude Code 时把默认模型指向它们 */
const groupModels = new Map<string, string[]>()

/** 线路的模型（频道成员能换哪些，docs/ui/channels-member-tools.md §1.2）：内存里没有时读一次分组目录；读不到 null */
export async function platformGroupModels(groupId: string): Promise<string[] | null> {
  if (!groupModels.has(groupId)) await platformGroups().catch(() => [])
  return groupModels.get(groupId) ?? null
}

/**
 * 1 小时缓存（Claude Code 的 ENABLE_PROMPT_CACHING_1H、像素星空引擎 Pi 的 PI_CACHE_RETENTION=long）：
 * Claude 按会话的开关（longCacheOn，docs/ui/cache-1h.md），像素星空引擎只按分组
 */
export { LONG_CACHE_GROUPS }

/** 线路当前扣费的 Key（docs/ui/platform-key-mode.md）：旧云端没有、格式不对都当作没有 */
export function groupKey(value: unknown): PlatformGroupKey | null {
  if (!value || typeof value !== 'object') return null
  const { name, own } = value as Record<string, unknown>
  return typeof name === 'string' && name && typeof own === 'boolean' ? { name, own } : null
}

const BADGES = new Set<unknown>(['recommended', 'new', 'beta'])

/** 线路的说明和角标（docs/ui/route-intro.md）、能不能听音频：不是字符串、空白、认不出的角标、不是 true 都当作没设 */
export function groupExtras(value: {
  note?: unknown
  badge?: unknown
  audio_input?: unknown
}): Pick<PlatformGroupInfo, 'note' | 'badge' | 'audio_input'> {
  const note = typeof value.note === 'string' ? value.note.trim() : ''
  return {
    note: note || undefined,
    badge: BADGES.has(value.badge) ? (value.badge as PlatformGroupInfo['badge']) : undefined,
    audio_input: value.audio_input === true ? true : undefined,
  }
}

export async function platformGroups(): Promise<PlatformGroupInfo[]> {
  const data = await jsonRequest('/v1/platform/groups')
  if (!Array.isArray(data)) throw new Error('平台分组数据格式异常')
  const groups = data
    .filter(
      (g): g is PlatformGroupInfo =>
        !!g &&
        typeof g.id === 'string' &&
        /^\d+$/.test(g.id) &&
        typeof g.name === 'string' &&
        typeof g.rate_multiplier === 'number' &&
        Number.isFinite(g.rate_multiplier) &&
        g.rate_multiplier >= 0 &&
        Array.isArray(g.models) &&
        g.models.every((m: unknown) => typeof m === 'string'),
    )
    .map(g => ({ ...g, key: groupKey(g.key), ...groupExtras(g) }))
  rememberGroups(groups)
  for (const g of groups) groupModels.set(g.id, g.models)
  return groups
}

/** 自定义 API 会话：接口还在、协议对得上引擎、有 Key（docs/ui/custom-api.md §3.3） */
export function checkProvider(record: SessionRecord, providers: ProviderStore | null): ResolvedProvider | null {
  if (!record.provider || record.platform) return null
  const p = providers?.resolve(record.provider.id)
  if (!p) throw new Error('这个会话用的自定义接口已删除，请换一个接口')
  if (!engineProviderProtocols(record.engine).includes(p.protocol)) throw new Error('接口协议与当前引擎不兼容')
  if (!p.apiKey) throw new Error(`自定义接口「${p.name}」还没有 Key，请在设置里填写`)
  return p
}

/** 子智能体单独走的站点现在能不能用；不能用时返回原因（这时子智能体跟随主会话） */
export function checkSubagentTarget(
  target: SubagentTarget,
  providers: ProviderStore | null,
  account: string | null,
): { ok: true; provider: ResolvedProvider | null } | { ok: false; reason: string } {
  if (target.kind === 'custom') {
    const p = providers?.resolve(target.providerId)
    if (!p) return { ok: false, reason: '选的自定义接口已删除' }
    if (!engineProviderProtocols('pixel').includes(p.protocol)) return { ok: false, reason: '接口协议不支持' }
    if (!p.apiKey) return { ok: false, reason: `自定义接口「${p.name}」还没有 Key` }
    if (!p.models.some(m => m.id === target.model)) return { ok: false, reason: `接口里已经没有模型 ${target.model}` }
    return { ok: true, provider: p }
  }
  if (account !== target.account) return { ok: false, reason: '平台账号已退出或切换' }
  if (!platformModelSupportsEngine(target.model, 'pixel')) return { ok: false, reason: '线路协议不支持' }
  return { ok: true, provider: null }
}

/** 排队任务执行前核对身份、当前目录权限与模型；实际请求还会重新检查。 */
export async function validateQueuedInput(record: SessionRecord, providers: ProviderStore | null): Promise<void> {
  checkProvider(record, providers)
  const p = record.platform
  if (!p) return
  if (!platformModelSupportsEngine(record.model, record.engine)) throw new Error('线路协议与当前引擎不兼容')
  if (signedInEmail() !== p.account) throw new Error('平台账号已退出或切换，请登录原账号后重试')
  const groups = await platformGroups()
  const group = groups.find(g => g.id === p.groupId)
  if (!group) throw new Error('排队消息的线路已不可用，请撤回后重新选择')
  if (!groupEngines(group).includes(record.engine)) throw new Error('线路协议与当前引擎不兼容')
  const models = group.models.length
    ? group.models
    : await jsonRequest(`/v1/platform/groups/${p.groupId}/models`, 'POST')
  if (record.model && (!Array.isArray(models) || !models.includes(record.model)))
    throw new Error('排队消息的模型已不可用，请撤回后重新选择')
}

/** 线路的模型列表，压缩换模型时核对用；缓存 5 分钟，读不到当作空（不换模型） */
const routeModelCache = new Map<string, { at: number; models: Promise<string[]> }>()
function routeModels(groupId: string): Promise<string[]> {
  const hit = routeModelCache.get(groupId)
  if (hit && Date.now() - hit.at < 5 * 60_000) return hit.models
  const models = jsonRequest(`/v1/platform/groups/${groupId}/models`, 'POST')
    .then(d => (Array.isArray(d) ? d.filter((m): m is string => typeof m === 'string') : []))
    .catch(() => [] as string[])
  routeModelCache.set(groupId, { at: Date.now(), models })
  return models
}

/**
 * 模型的系列（改用平台时没有同名模型就找同系列的）：Claude 的 opus / sonnet / haiku；
 * 其余去掉厂商前缀、[1m] 这类后缀、日期和版本号（gpt-5.5-codex → gpt-codex）
 */
export function modelFamily(model: string): string {
  const id = model
    .trim()
    .toLowerCase()
    .replace(/\[[^\]]*\]$/, '')
    .replace(/^.*\//, '')
    .replace(/^(?:anthropic|openai)\./, '')
  const claude = /(?:^|-)(opus|sonnet|haiku)(?:-|$)/.exec(id)
  if (claude) return claude[1]
  return id
    .split('-')
    .filter(t => t && !/^\d[\d.]*[a-z]?$/.test(t) && !/^\d{8}$/.test(t))
    .join('-')
}

/**
 * 这个引擎现在能用的平台线路：付得起钱（订阅线路，或余额计费且余额 > 0）、有这个引擎能用的模型，
 * 按倍率从低到高、同倍率按目录顺序。用不了时给原因。兜底换线路和手机选来源（docs/mobile-app.md §14.4）共用
 */
export async function enginePlatformRoutes(
  engine: EngineId,
): Promise<{ account: string; lines: { group: PlatformGroupInfo; models: string[] }[] } | { error: string }> {
  const account = signedInEmail()
  if (!account) return { error: '没有登录像素星空账号' }
  let groups: PlatformGroupInfo[]
  try {
    groups = await platformGroups()
  } catch (error) {
    return { error: `读不到平台线路：${(error as Error).message}` }
  }
  if (signedInEmail() !== account) return { error: '平台账号已退出或切换' }
  const forEngine = groups.filter(g => groupEngines(g).includes(engine))
  if (!forEngine.length) return { error: '平台上没有这个引擎能用的线路' }
  const balance = forEngine.some(g => g.billing_source !== 'plan_only') ? await platformBalance() : null
  const payable = forEngine.filter(g => g.billing_source === 'plan_only' || balance === null || balance > 0)
  if (!payable.length) return { error: '平台余额不足，请先充值' }
  // 目录里没列模型的线路（余额计费的线路在余额不足时不给读）按线路再读一次
  const withModels = await Promise.all(
    payable.map(async (g, i) => ({
      g,
      i,
      models: (g.models.length ? g.models : await routeModels(g.id)).filter(m =>
        platformModelSupportsEngine(m, engine),
      ),
    })),
  )
  const lines = withModels
    .filter(x => x.models.length > 0)
    .sort((a, b) => a.g.rate_multiplier - b.g.rate_multiplier || a.i - b.i)
  if (!lines.length) return { error: '平台线路上没有这个引擎能用的模型' }
  return { account, lines: lines.map(x => ({ group: x.g, models: x.models })) }
}

/**
 * 订阅额度都用完、自动改用平台时挑线路（docs/ui/engine-accounts.md §5.2）：平台要登录着，只看这个引擎能用的线路和模型，
 * 余额计费的线路在余额 ≤ 0 时跳过。有同名模型的线路里倍率最低的；没有就找同系列模型、倍率最低的；
 * 还没有就取倍率最低线路的第一个模型。一条都用不了时返回原因
 */
export async function platformFallbackRoute(engine: EngineId, model: string | null): Promise<PlatformRouteResult> {
  const routes = await enginePlatformRoutes(engine)
  if ('error' in routes) return routes
  const { account, lines } = routes
  const pick = (line: (typeof lines)[number], m: string): PlatformRouteResult => ({
    groupId: line.group.id,
    group: line.group.name,
    account,
    model: m,
  })
  if (model) {
    const exact = lines.find(x => x.models.includes(model))
    if (exact) return pick(exact, model)
    const family = modelFamily(model)
    for (const line of lines) {
      const same = line.models.find(m => modelFamily(m) === family)
      if (same) return pick(line, same)
    }
  }
  return pick(lines[0], lines[0].models[0])
}

/** 网关给 Claude Code 写的设置文件名：24 位十六进制 + .json（见 sessionEnv） */
const GATEWAY_SETTINGS = /^[0-9a-f]{24}\.json$/

/**
 * 删掉上次没走到 will-quit（崩溃、强制结束）留下的网关设置文件：里面有本机网关的会话密钥。
 * 只删自己起的那种文件名；启动时还没有会话在用它们
 */
export function clearGatewaySettings(dir: string): void {
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return
  }
  for (const name of names)
    if (GATEWAY_SETTINGS.test(name))
      try {
        rmSync(join(dir, name), { force: true })
      } catch {
        // 删不掉（被占用）就留着，下次启动再试
      }
}

/**
 * 平台代理。引擎只拿到本机短期凭据；账号访问令牌留在主进程。getRecord 读会话的当前记录：每个请求都按当前记录取分组和账号，
 * 所以会话中途换分组下一个请求就生效；会话改回自有后，旧进程的请求一律拒绝（docs/ui/source-switch.md §3.4）。
 */
export async function initPlatform(
  getRecord: (id: string) => SessionRecord | null | Promise<SessionRecord | null>,
  /** Claude Code 压缩上下文用的模型（设置 › 本机引擎）；null 表示跟随会话模型 */
  compactModel: () => string | null = () => null,
  requestContext?: (
    record: SessionRecord,
  ) => ((requestId: string, model: string, chargeId?: string) => void | Promise<void>) | undefined,
  /** 自定义 API 的接口配置；网关转发时按会话取真实 Key */
  providers: ProviderStore | null = null,
  /** Claude Code 压缩请求的实时进度，报给会话所在的宿主 */
  compaction?: (record: SessionRecord, report: CompactionRequestReport) => void,
  /** 设置 › 子智能体（像素星空和 oh-my-pi 的会话） */
  subagents: () => SubagentSettings = () => DEFAULT_SUBAGENT_SETTINGS,
  /** 设置 › 模型通道里给云端模型填的窗口（像素星空那份）：子智能体单独走云端线路时用 */
  pixelPlatformWindows: () => Record<string, number> = () => ({}),
  /** 设置 › Codex 自动审核用的模型（docs/ui/codex-auto-review-model.md）；null 跟随对话模型 */
  codexReviewModel: () => string | null = () => null,
  /** 设置里 Codex 子智能体会用的模型（指定的、Agnes 候选，docs/ui/codex-subagent-model.md §10）：经平台线路时放行 */
  codexSubagentModels: () => readonly string[] = () => [],
  /** 上游回的模型和发出去的不一样（docs/ui/feature-gaps-batch3.md §3），报给会话所在的宿主 */
  modelSwap?: (record: SessionRecord, swap: { requested: string; actual: string; source: string }) => void,
): Promise<(record: SessionRecord) => NodeJS.ProcessEnv> {
  clearGatewaySettings(join(localRoot(), 'gateway'))
  // 重启后续接的会话要在界面读分组目录之前选协议：先用上次存的，登录后再读一次新的
  loadGroupCache(join(localRoot(), 'platform-groups.json'))
  let account = signedInEmail()
  refreshGroups()
  onAccountChange(() => {
    const now = signedInEmail()
    if (now && now !== account) refreshGroups()
    account = now
  })
  initKeyMode()
  ipc.handle('platform:groups', () => platformGroups())
  ipc.handle(
    'platform:models',
    async (_e, id: unknown) => {
      if (typeof id !== 'string' || !/^\d+$/.test(id)) throw new Error('无效的分组')
      const data = await jsonRequest(`/v1/platform/groups/${id}/models`, 'POST')
      if (!Array.isArray(data) || !data.every(m => typeof m === 'string')) throw new Error('平台模型数据格式异常')
      return data
    },
    { deny: '无效的分组' },
  )

  const sessions = new Map<string, GatewaySession>()
  const settingsFiles = new Set<string>()
  /** 会话 id → 只能查子智能体候选模型的密钥（不进 sessions，发不了模型请求；用自己登录的会话也有） */
  const optionSecrets = new Map<string, string>()

  /** 子智能体一个站点的路线（写进 PIXELSKY_SUBAGENT_TYPES，或派活时回给命令行） */
  const subagentRoute = (target: SubagentTarget, provider: ResolvedProvider | null, token: string) =>
    pixelSubagentRoute({
      api:
        target.kind === 'platform'
          ? platformPixelApi(target.groupId, target.model)
          : pixelApi({ protocol: provider?.protocol, model: target.model }),
      model: target.model,
      // 自定义接口里写的；云端线路用设置 › 模型通道里给这个模型填的
      contextWindow: provider
        ? (provider.models.find(m => m.id === target.model)?.contextWindow ?? null)
        : (pixelPlatformWindows()[target.model] ?? null),
      images: provider?.models.find(m => m.id === target.model)?.images ?? null,
      autoContextWindow: pixelAutoWindow(target.model),
      upstreamBaseUrl: provider?.baseUrl ?? null,
      label: provider?.name ?? (target.kind === 'platform' ? groupBrief(target.groupId)?.name || '平台线路' : ''),
      token,
    })

  /** 主模型调度：现在的分组、账号、线路数据 */
  const dispatchCatalog = async (site: SubagentSite | null): Promise<DispatchCatalog> => {
    const provider = site?.kind === 'custom' ? (providers?.resolve(site.providerId) ?? null) : null
    const known = site?.kind === 'platform' ? groupModels.get(site.groupId) : undefined
    const siteModels =
      site?.kind === 'platform'
        ? known?.length
          ? known
          : await routeModels(site.groupId)
        : (provider?.models.map(m => m.id) ?? [])
    return {
      siteModels,
      price: model => officialPrice(model, provider?.models.find(m => m.id === model)?.priceRef),
      problem: target => {
        const check = checkSubagentTarget(target, providers, signedInEmail())
        if (!check.ok) return check.reason
        if (target.kind === 'custom') return null
        // 线路数据读到过才判断：读不到时照常给，真出错时走「改用主会话的站点」
        const models = groupModels.get(target.groupId)
        if (groupModels.size && !models) return '平台线路已经不在了'
        return models?.length && !models.includes(target.model) ? `线路里已经没有模型 ${target.model}` : null
      },
    }
  }

  const server = platformGateway({
    rememberCall,
    sessions,
    record: getRecord,
    account: signedInEmail,
    fetch: platformFetch,
    shrinkImage: shrinkDataUrl,
    requestContext,
    compaction,
    modelSwap,
    routeModels,
    reviewModel: codexReviewModel,
    subagentModels: codexSubagentModels,
    provider: id => providers?.resolve(id) ?? null,
    rewrite: async (body, models) => {
      const model = compactModel()
      return model && body.includes(CLAUDE_COMPACT_MARKER)
        ? (rewriteCompaction(body, model, await models()) ?? body)
        : body
    },
    subagentOptions: async (token, request) => {
      const recordId = token ? [...optionSecrets].find(([, secret]) => secret === token)?.[0] : undefined
      const record = recordId ? await getRecord(recordId) : null
      if (!record) return null
      const issue = (typeId: string, target: SubagentTarget) => {
        const check = checkSubagentTarget(target, providers, signedInEmail())
        if (!check.ok) {
          log.info('子智能体的站点不能用', { sessionId: recordId, type: typeId, reason: check.reason })
          return null
        }
        // 一个目标一把密钥，通向哪里由 target 定，主模型传什么模型名都改不了（key 的格式见 staleSubagentKey）
        // 用登记时的 id（远端会话带机器前缀，查记录认它）
        const key = subagentRouteKey(recordId!, typeId, target)
        let entry = sessions.get(key)
        if (!entry) {
          entry = { recordId: recordId!, secret: randomBytes(32).toString('hex') }
          sessions.set(key, entry)
        }
        entry.target = target
        log.info('子智能体使用指定模型', { sessionId: recordId, type: typeId, model: target.model })
        return { route: subagentRoute(target, check.provider, DISPATCH_TOKEN_ENV), secret: entry.secret }
      }
      if (record.engine === 'omp')
        return answerOmpSubagent({
          settings: subagents().omp,
          record,
          request: (request && typeof request === 'object' ? request : {}) as Record<string, unknown>,
          problem: async target => {
            const problem = (await dispatchCatalog(null)).problem(target)
            if (problem) log.info('子智能体的站点不能用', { sessionId: recordId, reason: problem })
            return problem
          },
          issue,
        })
      return answerSubagentOptions({ settings: subagents(), record, request, catalog: dispatchCatalog, issue })
    },
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  server.unref()
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('平台代理启动失败')
  app.on('will-quit', () => {
    server.closeAllConnections()
    server.close()
    for (const file of settingsFiles) rmSync(file, { force: true })
  })
  /**
   * 像素星空会话的子智能体（设置 › 子智能体）：启用的类型写进 PIXELSKY_SUBAGENT_TYPES；指定了站点且能用的类型各登记一把密钥
   * （sessions 里 `<会话 id>#subagent:<类型>`），不能用的跟随主会话。这是启动时的快照：
   * 站点、模型、强度、工具、时长、说明、出错改走主会话派活时由网关回最新的（subagentOptions 的 current，D362）；
   * 有哪些类型、什么时候用、同时运行上限在新开或重新连上的会话生效。
   * 每个会话另给一把查配置的密钥（PIXELSKY_SUBAGENT_OPTIONS_TOKEN），会话覆盖和调度规则派活时现算
   */
  const subagentEnv = (record: SessionRecord): Record<string, string> => {
    const settings = subagents()
    const prefix = `${record.id}#subagent:`
    const used = new Set<string>()
    const env: Record<string, string> = {
      PIXELSKY_SUBAGENT_FALLBACK: settings.fallback ? '1' : '0',
      PIXELSKY_SUBAGENT_MAX_CONCURRENT: String(settings.maxConcurrent),
    }
    const types = settings.types
      .filter(t => t.enabled)
      .map((type, i) => {
        let route: ReturnType<typeof pixelSubagentRoute> | null = null
        // 主模型调度：候选派活时由网关现算（subagentOptions），这里只标一下
        const fixed = type.dispatch ? null : type.target
        const check = fixed ? checkSubagentTarget(fixed, providers, signedInEmail()) : null
        if (fixed && check?.ok) {
          const target = fixed
          const key = prefix + type.id
          used.add(key)
          let entry = sessions.get(key)
          if (!entry) {
            entry = { recordId: record.id, secret: randomBytes(32).toString('hex') }
            sessions.set(key, entry)
          }
          entry.target = target
          const token = `PIXELSKY_PIXEL_SUB_TOKEN_${i + 1}`
          env[token] = entry.secret
          route = subagentRoute(target, check.provider, token)
        } else if (check && !check.ok)
          log.info('子智能体的站点不能用，跟随主会话', { sessionId: record.id, type: type.id, reason: check.reason })
        return {
          id: type.id,
          name: type.name,
          description: type.description,
          tools: type.tools,
          maxMs: type.maxMinutes * 60_000,
          instructions: type.instructions,
          effort: type.effort ?? null,
          route,
          ...(type.dispatch ? { dispatch: true } : {}),
        }
      })
    // 设置里关掉、删掉或站点不能用了的类型：旧密钥作废
    for (const key of [...sessions.keys()]) if (staleSubagentKey(key, prefix, used)) sessions.delete(key)
    env.PIXELSKY_SUBAGENT_TYPES = JSON.stringify(types)
    // 所有类型都能在派活时读取本会话覆盖和类型现在的设置
    const dispatching = types.length > 0
    if (dispatching) {
      Object.assign(env, optionsEnv(record))
      env.PIXELSKY_SUBAGENT_LIVE_OPTIONS = '1'
    }
    if (used.size || dispatching) env.PIXELSKY_PIXEL_SUB_BASE_URL = `http://127.0.0.1:${address.port}`
    return env
  }
  /** 查子智能体设置的地址和密钥 */
  const optionsEnv = (record: SessionRecord): Record<string, string> => {
    const secret = optionSecrets.get(record.id) ?? randomBytes(32).toString('hex')
    optionSecrets.set(record.id, secret)
    return {
      PIXELSKY_SUBAGENT_OPTIONS_TOKEN: secret,
      PIXELSKY_PIXEL_SUB_BASE_URL: `http://127.0.0.1:${address.port}`,
    }
  }
  /** oh-my-pi 会话的子智能体（docs/omp-engine.md §18）：强度规则的快照；派活、启动时扩展再问网关最新的 */
  const ompSubagentEnv = (record: SessionRecord): Record<string, string> => ({
    ...optionsEnv(record),
    [OMP_SUBAGENTS_ENV]: JSON.stringify(ompSubagentSnapshot(subagents().omp, record.subagent)),
  })
  const sessionEnv = (record: SessionRecord): NodeJS.ProcessEnv => {
    const provider = checkProvider(record, providers)
    if (!record.platform && !provider) return {}
    if (record.platform && !platformModelSupportsEngine(record.model, record.engine))
      throw new Error('线路协议与当前引擎不兼容')
    if (record.platform && signedInEmail() !== record.platform.account) throw new Error('请登录此会话使用的平台账号')
    let entry = sessions.get(record.id)
    if (!entry) {
      entry = { recordId: record.id, secret: randomBytes(32).toString('hex') }
      sessions.set(record.id, entry)
    }
    if (record.engine === 'codex') {
      // 自定义 API 里这个模型填的上下文窗口，Codex 启动时带上（GitHub #20）；换模型时宿主会重启进程、重新取
      const providerModel = provider?.models.find(m => m.id === record.model)
      const window = providerModel?.contextWindow
      // 这条线路有哪些模型：子智能体模型和 Agnes 候选按它核对（docs/ui/codex-subagent-model.md §10）；
      // 分组列表还没读到时是空表，子智能体跟着主会话
      const models = provider
        ? provider.models.map(m => m.id)
        : (groupModels.get(record.platform!.groupId) ?? []).filter(m => platformModelSupportsEngine(m, 'codex'))
      return {
        PIXELSKY_CODEX_BASE_URL: `http://127.0.0.1:${address.port}/v1`,
        PIXELSKY_CODEX_TOKEN: entry.secret,
        [CODEX_ROUTE_MODELS_ENV]: JSON.stringify(models),
        ...(window ? { [CODEX_WINDOW_ENV]: String(window) } : {}),
        // 能不能听音频：写进 Codex 的模型目录（docs/ui/codex-audio-input.md §2、§5）。自定义 API 按模型设置；
        // 平台线路按分组（管理员实测后勾的 audio_input，没读到分组时按听不了）。看图照旧不带（Codex 当作能看，「看图」设置只管 Pixel）
        ...(provider && record.model
          ? { [CODEX_INPUT_ENV]: JSON.stringify({ audio: providerModel?.audio ?? autoAudioInput(record.model) }) }
          : record.platform && groupBrief(record.platform.groupId)?.audio_input
            ? { [CODEX_INPUT_ENV]: JSON.stringify({ audio: true }) }
            : {}),
      }
    }
    if (record.engine === 'antigravity') {
      // agy 认 Gemini 的地址和 Key：指到本机网关，Key 是会话密钥（网关的 /v1beta 分支认它，docs/antigravity-engine.md §13）
      return { GOOGLE_GEMINI_BASE_URL: `http://127.0.0.1:${address.port}`, GEMINI_API_KEY: entry.secret }
    }
    if (speaksPi(record.engine)) {
      // 像素星空 / oh-my-pi 不读设置文件，地址 / 密钥 / 协议 / 模型直接给环境变量，由适配器写进会话自己的 models.json（密钥只在环境变量里）。
      // 协议跟着线路 / 接口走：Messages、Responses、Chat Completions（docs/own-cli.md §12）
      const api = record.platform
        ? platformPixelApi(record.platform.groupId, record.model)
        : pixelApi({ protocol: provider?.protocol, model: record.model })
      return {
        ...pixelGatewayEnv({
          port: address.port,
          secret: entry.secret,
          api,
          models: provider?.models,
          model: record.model ?? null,
          upstreamBaseUrl: provider?.baseUrl ?? null,
        }),
        ...(record.platform && LONG_CACHE_GROUPS.has(record.platform.groupId) ? { PI_CACHE_RETENTION: 'long' } : {}),
      }
    }
    const env: Record<string, string> = {
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${address.port}`,
      ANTHROPIC_AUTH_TOKEN: entry.secret,
      ANTHROPIC_API_KEY: '',
      CLAUDE_CODE_OAUTH_TOKEN: '',
      CLAUDE_CODE_USE_BEDROCK: '0',
      CLAUDE_CODE_USE_VERTEX: '0',
      CLAUDE_CODE_USE_FOUNDRY: '0',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      ...(longCacheOn(record) ? { ENABLE_PROMPT_CACHING_1H: '1' } : {}),
    }
    // 自定义 API：Claude Code 的默认模型、sonnet / opus 别名和后台小模型都指向这个接口里的模型，
    // 免得它去请求接口里没有的官方模型名（网关另有兜底，docs/ui/custom-api.md §4.1）
    const ids = provider?.models.map(m => m.id) ?? []
    if (provider && ids.length) {
      // 上下文超过 200K 的模型带 [1m]，不然 Claude Code 最多按 200K 算（docs/ui/custom-api.md §10）
      const long = longContextModels(provider.models)
      if (long.length) env[LONG_CONTEXT_ENV] = JSON.stringify(long)
      const main = claudeModelName(record.model && ids.includes(record.model) ? record.model : ids[0], env)
      const small = claudeModelName(smallModelOf(provider) ?? ids[0], env)
      Object.assign(env, {
        ANTHROPIC_MODEL: main,
        ANTHROPIC_DEFAULT_OPUS_MODEL: main,
        ANTHROPIC_DEFAULT_SONNET_MODEL: main,
        ANTHROPIC_DEFAULT_HAIKU_MODEL: small,
        ANTHROPIC_SMALL_FAST_MODEL: small,
      })
    }
    // DeepSeek / 智谱 / Kimi 这类线路没有 Claude 模型：默认模型、别名和后台小模型都指向线路里的模型
    // （分组列表还没读到时不设，网关照样兜底换掉线路里没有的模型）
    const vendor = record.platform ? vendorModels(groupModels.get(record.platform.groupId) ?? []) : []
    if (record.platform && vendor.length) {
      const main = record.model && vendor.includes(record.model) ? record.model : vendor[0]
      const small = vendorSmallModel(vendor, main)
      Object.assign(env, {
        ANTHROPIC_MODEL: main,
        ANTHROPIC_DEFAULT_OPUS_MODEL: main,
        ANTHROPIC_DEFAULT_SONNET_MODEL: main,
        ANTHROPIC_DEFAULT_HAIKU_MODEL: small,
        ANTHROPIC_SMALL_FAST_MODEL: small,
      })
    }
    // 真实 Key 不在这里：设置文件和进程环境里只有本机地址和会话密钥。
    // --settings 优先于本机已有的 settings.json，防止其中的 API 地址覆盖平台路由。
    const dir = join(localRoot(), 'gateway')
    mkdirSync(dir, { recursive: true })
    const file = join(dir, `${randomBytes(12).toString('hex')}.json`)
    // 填了上下文长度的模型按它自动压缩（docs/ui/custom-api.md §9）
    const modelSettings = provider ? compactWindows(provider.models) : null
    writeFileSync(file, JSON.stringify(modelSettings ? { env, modelSettings } : { env }), { mode: 0o600 })
    settingsFiles.add(file)
    return { ...env, PIXELSKY_GATEWAY_SETTINGS: file }
  }
  return record => ({
    ...sessionEnv(record),
    ...(record.engine === 'pixel' ? subagentEnv(record) : record.engine === 'omp' ? ompSubagentEnv(record) : {}),
  })
}
