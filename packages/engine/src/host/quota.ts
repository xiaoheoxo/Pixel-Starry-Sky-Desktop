// 账号额度（docs/ui/account-quota.md §4）：按「引擎 + 账号」存一份，所有对话共用。
// 主动读取优先借自有会话活着的进程，没有才让适配器起临时进程（Claude）/ 用只读进程（Codex）；对话里顺带收到的事件合并进同一份。
// 单飞、节流、失败退避、变化去重后广播。
import { randomUUID } from 'node:crypto'
import type {
  AccountEngine,
  AccountQuota,
  EngineId,
  EngineInfo,
  EngineQuotaProvider,
  QuotaRefreshOptions,
  ResetCreditAuto,
  ResetCreditOutcome,
} from '@pixelsky/protocol'
import type { AccountProbe } from '../adapter'
import { describeError, logger } from '../log'
import {
  classifyQuotaError,
  mergeQuota,
  TurnQuota,
  type AccountQuotaPatch,
  type QuotaHost,
  type QuotaReading,
} from '../quota'
import type { HostContext, Runtime } from './context'

const log = logger('engine.quota')

/** 额度属于哪个引擎 */
const QUOTA_ENGINE: Record<EngineQuotaProvider, EngineId> = {
  claude: 'claude',
  chatgpt: 'codex',
  google: 'antigravity',
}
const QUOTA_HOST: Record<EngineQuotaProvider, QuotaHost> = {
  claude: 'claude.ai',
  chatgpt: 'chatgpt.com',
  google: 'antigravity.google',
}

/** 打开弹窗：超过 1 分钟没主动取就取 */
export const DEFAULT_MAX_AGE_MS = 60_000
/** 渲染层第一次显示按钮时传 */
export const FIRST_SHOW_MAX_AGE_MS = 10 * 60_000
/** 手动刷新最短间隔 */
export const FORCE_MIN_GAP_MS = 5_000
/** 每轮结束补取（只借会话进程） */
export const AFTER_TURN_MAX_AGE_MS = 5 * 60_000
/** 连续失败后非手动的读取：第 1、2、3 次及以后失败各等多久 */
export const ERROR_BACKOFF_MS = [30_000, 2 * 60_000, 5 * 60_000] as const
/** 不支持的账号多久再试 */
export const UNSUPPORTED_RECHECK_MS = 10 * 60_000

/** 自动用卡后多久内不再判断：用完卡到重读出新用量之间，旧快照还显示用满 */
export const RESET_AUTO_COOLDOWN_MS = 2 * 60_000

/**
 * 周限快到时要不要自动用重置卡（docs/ui/codex-reset-card.md §3）：返回这次算在哪个周期（周限恢复时间按小时取整），不用返回 null。
 * 只看每周窗口；5 小时窗口不触发。used：这个周期已经自动用了几张
 */
export function resetAutoPeriod(
  q: AccountQuota,
  rule: ResetCreditAuto | null,
  used: (period: number) => number,
  now: number,
): number | null {
  if (!rule || q.status !== 'ok' || !(q.extras.resetCredits?.available ?? 0)) return null
  const week = q.windows.find(w => w.id === 'seven_day')
  if (!week) return null
  const percent = week.rejected ? 100 : week.usedPercent
  if (percent < rule.threshold) return null
  if (rule.minLeftHours > 0 && (week.resetsAt === null || week.resetsAt - now < rule.minLeftHours * 3_600_000))
    return null
  const period = week.resetsAt === null ? 0 : Math.round(week.resetsAt / 3_600_000)
  return used(period) < rule.perWeek ? period : null
}

/** 当前账号：键（可能经过别名）、检测到的邮箱、引擎是否可用、EngineInfo 对应的键、引擎版本 */
interface Identity {
  key: string
  email: string | null
  plan: string | null
  binding?: { engine: AccountEngine; id: string }
  ready: boolean
  infoKey: string
  version: string | null
}

/** 借来的会话进程在读取途中退出 / 被重启：改用临时进程再读一次，不当作引擎不可用 */
const interrupted = (error: unknown): boolean =>
  /进程已退出|process exited/i.test(error instanceof Error ? error.message : String(error ?? ''))

interface Entry {
  quota: AccountQuota
  inflight: Promise<AccountQuota> | null
  /** 读数返回前收到的局部更新。整份回包到达时再合并一次，保留其它窗口。 */
  duringRead?: AccountQuotaPatch[]
  /** 最近一次主动读取开始的时间 */
  lastAttempt: number
  /** 连续失败次数（退避用） */
  failures: number
  /** 判定 refreshable: false（引擎不认识 get_usage）时的引擎版本；版本变了（更新 / 重装）就重新试 */
  unrefreshableVersion: string | null
}

export const providerOfEngine = (engine: EngineId): EngineQuotaProvider | null =>
  engine === 'claude' ? 'claude' : engine === 'codex' ? 'chatgpt' : engine === 'antigravity' ? 'google' : null

const hasData = (q: Pick<AccountQuota, 'windows' | 'extras' | 'blocked'>): boolean =>
  q.windows.length > 0 || Object.keys(q.extras).length > 0 || q.blocked !== null

const scope = (provider: EngineQuotaProvider, accountId?: string) =>
  accountId === undefined ? provider : `${provider}:bound:${accountId}`

function probeReading(probe: AccountProbe): QuotaReading {
  const reading = probe.quota
  if (!probe.signedIn || !reading) return { kind: 'unsupported' }
  return reading.kind === 'ok'
    ? { ...reading, account: probe.email ?? reading.account, plan: reading.plan ?? probe.plan }
    : reading
}

function emptyQuota(provider: EngineQuotaProvider, account: string | null, accountId?: string): AccountQuota {
  return {
    provider,
    ...(accountId === undefined ? {} : { accountId }),
    status: 'empty',
    plan: null,
    account,
    windows: [],
    extras: {},
    blocked: null,
    observedAt: null,
    fetchedAt: null,
    source: 'usage',
    refreshable: true,
    error: null,
  }
}

export class HostQuota {
  private readonly entries = new Map<string, Entry>()
  /** 看过额度的账号才在每轮结束时补取。默认登录和各个固定账号互不影响。 */
  private readonly watched = new Set<string>()
  private readonly sent = new Map<string, string>()
  /** 回包里的账号和 EngineInfo.account 对不上时：EngineInfo 的键 → 实际存的键（重新检测后对上了就撤掉） */
  private readonly alias = new Map<string, string>()
  /** 为哪个对不上的组合重新检测过（EngineInfo 的键 → 回包账号）：同一组合只检测一次，免得每次刷新都起检测进程 */
  private readonly redetected = new Map<string, string>()
  /** 各会话最近一次额度事件（自动换账号时取用完的窗口和恢复时间） */
  private readonly lastEvents = new Map<string, AccountQuotaPatch>()

  /** 正在用的那张（手动、自动共用）：同一时间只发一次 consume */
  private consuming: Promise<ResetCreditOutcome> | null = null
  /** 最近一次用卡的时间（手动、自动都算）：之后一段时间不自动判断 */
  private lastAuto = 0

  constructor(private readonly ctx: HostContext) {}

  /** 只用派发时已确认的登录和已有读数。远端宿主没有 onQuota。 */
  beginTurn(rt: Runtime, info: EngineInfo): void {
    const { turn, execution, sessionAccount: accountId, sessionSubscription } = rt
    if (!this.ctx.opts.onQuota || !turn || !execution || !accountId || rt.sessionSource !== null) return
    const provider = providerOfEngine(execution.engine)
    if (!provider || execution.platform || execution.provider) return
    // Claude Console 也可能带邮箱，只有 claude.ai 订阅才会标为 login。固定账号使用独立登录目录。
    if (!sessionSubscription && info.auth?.kind !== 'login') return
    // Antigravity 的 Claude / GPT 使用独立池，不能从 Gemini 主窗口扣。
    if (provider === 'google' && execution.model && !/gemini/i.test(execution.model)) return
    const account = sessionSubscription
      ? this.ctx.m.accounts.usageName(execution.engine, accountId)
      : info.account?.email
    // agy 能确认本机是 Google 登录，但目前没有邮箱字段。登录重置时立即中断这次比较。
    if (!account?.trim() && provider !== 'google') return
    const track = new TurnQuota(provider, accountId, account?.trim().toLowerCase() || null)
    for (const other of this.ctx.runtimes.values()) {
      const concurrent = other.turn?.quota
      if (!concurrent?.sameAccount(track)) continue
      track.shared = true
      if (concurrent.shared) continue
      concurrent.shared = true
      const changes = concurrent.changes
      if (changes.length) other.liveOutput?.updateQuota(changes, true)
    }
    turn.quota = track
    // Gemini 没有请求级推送，只能和最近一次有效 /usage 比较。不开新进程。
    if (provider === 'google') {
      const q = this.peek(provider, account ?? null)
      if (
        q?.status === 'ok' &&
        (q.account?.trim().toLowerCase() || null) === track.email &&
        q.observedAt !== null &&
        q.observedAt <= turn.startedAt &&
        turn.startedAt - q.observedAt <= DEFAULT_MAX_AGE_MS
      )
        track.observe({ windows: q.windows, observedAt: q.observedAt, plan: q.plan ?? undefined })
    }
  }

  private updateTurn(rt: Runtime, patch: AccountQuotaPatch): void {
    const turn = rt.turn
    if (!turn?.quota || patch.observedAt < turn.startedAt || turn.turnId !== rt.snapshot.turnId) return
    if (turn.quota.observe(patch)) rt.liveOutput?.updateQuota(turn.quota.changes, turn.quota.shared)
  }

  /**
   * 用一张重置卡（docs/ui/codex-reset-card.md）：默认用最快过期的那张；用完马上重读额度，
   * 成功时把在等周限恢复的 Codex 消息提前发出去。同一时间只发一次
   */
  useResetCredit(auto = false): Promise<ResetCreditOutcome> {
    if (this.consuming) return this.consuming
    const adapter = this.ctx.adapters.codex
    if (!adapter?.consumeResetCredit) return Promise.reject(new Error('引擎不可用'))
    this.lastAuto = Date.now()
    const run = async (): Promise<ResetCreditOutcome> => {
      const first = (await this.get('chatgpt'))?.extras.resetCredits?.credits?.[0]?.id ?? null
      const outcome = await adapter.consumeResetCredit!(first, randomUUID())
      log.info('used reset credit', { auto, outcome })
      await this.reread(auto && outcome === 'reset' ? Date.now() : null)
      if (outcome === 'reset') this.ctx.m.queue.wakeLimited('codex')
      return outcome
    }
    this.consuming = run().finally(() => {
      this.consuming = null
    })
    return this.consuming
  }

  /** 新快照来了：开着自动规则、条件都满足就用一张（不抛错） */
  private checkAutoReset(quota: AccountQuota): void {
    // 远程机器上没有界面看不到、也提示不了（不传 onQuota），不自动扣卡
    if (quota.provider !== 'chatgpt' || this.consuming || this.ctx.closing || !this.ctx.opts.onQuota) return
    const now = Date.now()
    if (now - this.lastAuto < RESET_AUTO_COOLDOWN_MS) return
    const s = this.ctx.m.settings
    const period = resetAutoPeriod(quota, s.resetCreditAuto(), p => s.resetCreditUsed(p), now)
    if (period === null) return
    void this.useResetCredit(true)
      .catch(error => log.warn('自动用重置卡失败', { error: describeError(error) }))
      // 没清成、甚至报错（超时可能其实扣了，重试会换一张）也记一张：宁可这个周期不再自动用，也不多扣
      .finally(() => s.noteResetCreditUsed(period))
  }

  /** 用完卡马上重读（不受 5 秒最短间隔限制）；autoAt：自动用的时间，记进快照让界面提示一次 */
  private async reread(autoAt: number | null): Promise<void> {
    const id = await this.identity('chatgpt').catch(() => null)
    if (!id) return
    const entry = this.entry(id.key, 'chatgpt', id.email)
    entry.lastAttempt = 0
    // 用卡前就在读的那次是旧数据：等它完再读，免得拿它当结果
    await entry.inflight?.catch(() => undefined)
    const q = await this.load('chatgpt', { force: true }, false)
    const resets = q.extras.resetCredits
    if (autoAt !== null && resets && this.entries.get(id.key) === entry) {
      entry.quota = {
        ...entry.quota,
        extras: { ...entry.quota.extras, resetCredits: { ...resets, lastAutoAt: autoAt } },
      }
      this.publish('chatgpt', entry.quota)
    }
  }

  /** 读当前账号的快照，不发请求；还没读过为 null */
  async get(provider: EngineQuotaProvider, accountId?: string): Promise<AccountQuota | null> {
    try {
      const { key, ready } = await this.identity(provider, accountId)
      return accountId && !ready ? null : (this.entries.get(key)?.quota ?? null)
    } catch {
      return null
    }
  }

  /** 这个会话最近一次额度事件；没有为 null */
  lastEvent(sessionId: string): AccountQuotaPatch | null {
    return this.lastEvents.get(sessionId) ?? null
  }

  /** 按邮箱同步取某个账号的快照（自动换账号前取原账号用完的窗口，docs/ui/engine-accounts-claude.md §3.2）；没有为 null */
  peek(provider: EngineQuotaProvider, email: string | null): AccountQuota | null {
    if (!email && provider !== 'google') return null
    const infoKey = `${provider}:${email ?? '?'}`
    const direct = this.entries.get(this.alias.get(infoKey) ?? infoKey)
    if (direct) return direct.quota
    // 邮箱大小写不一样
    const lower = infoKey.toLowerCase()
    for (const [key, entry] of this.entries) if (key.toLowerCase() === lower) return entry.quota
    return null
  }

  /** 按需读取（见 §4.2）；不抛错：失败时返回 status 'error' 的快照 */
  async refresh(
    provider: EngineQuotaProvider,
    opts: QuotaRefreshOptions = {},
    accountId?: string,
  ): Promise<AccountQuota> {
    this.watched.add(scope(provider, accountId))
    return this.load(provider, opts, false, accountId)
  }

  /**
   * 登录 / 重新登录 / 换账号成功、对话报登录失效后（docs/ui/claude-login-recovery.md §1 第 1 条）：丢掉当前账号的额度记录
   * （含「不支持」、失败等待、别名），先广播「读取中」，再马上读一次。失效期间读到的「不支持 / 出错」不再挡住重新登录后的读取
   */
  async reset(provider: EngineQuotaProvider): Promise<void> {
    if (this.ctx.closing) return
    for (const rt of this.ctx.runtimes.values()) {
      if (rt.turn?.quota?.provider !== provider || rt.sessionSubscription) continue
      rt.turn.quota = undefined
      rt.liveOutput?.updateQuota(undefined, false)
    }
    let id: Identity
    try {
      id = await this.identity(provider)
    } catch {
      return
    }
    this.alias.delete(id.infoKey)
    this.redetected.delete(id.infoKey)
    this.entries.delete(id.key)
    this.entries.delete(id.infoKey)
    // 引擎还不可用（没登录好）：没有订阅额度，告诉界面不显示，不留「读取中」
    if (!id.ready) return this.publish(provider, { ...emptyQuota(provider, id.email), status: 'unsupported' })
    this.publish(provider, { ...this.entry(id.infoKey, provider, id.email).quota, pending: true })
    if (!this.watched.has(provider)) this.watched.add(provider)
    await this.load(provider, { force: true }, false).catch(() => undefined)
  }

  /** 事件进来：核对来源（只认自有的 Claude / Codex 会话）后合并进当前账号的快照并广播 */
  observe(sessionId: string, patch: AccountQuotaPatch): void {
    const provider = this.processProvider(sessionId)
    if (!provider) return
    // 同步记一份：额度用完的事件和这一轮的失败常在同一块输出里，自动换账号时合并可能还没做完
    this.lastEvents.delete(sessionId)
    this.lastEvents.set(sessionId, patch)
    if (this.lastEvents.size > 200) this.lastEvents.delete(this.lastEvents.keys().next().value!)
    // 换账号之前开的进程（这一轮还在跑、或空闲着没关）：它的额度是原账号的，不能并进当前账号的快照
    const rt = this.ctx.runtimes.get(sessionId)
    const accountId = rt?.sessionSubscription
    if (!accountId && !this.onCurrentAccount(sessionId)) return
    // 整轮结束可能紧跟在最后一个事件后面，先同步记录，不能等异步合并。
    const track = rt?.turn?.quota
    if (rt && track) {
      this.updateTurn(rt, patch)
      if (track.shared) {
        for (const other of this.ctx.runtimes.values()) {
          if (other !== rt && other.turn?.quota?.sameAccount(track)) this.updateTurn(other, patch)
        }
      }
    }
    void this.merge(provider, patch, accountId).catch(error =>
      log.warn('合并额度事件失败', { provider, error: describeError(error) }),
    )
  }

  /** 一轮结束：这个 provider 有人看过、快照超过 5 分钟没主动取、这个会话的进程还活着才取；绝不为它起临时进程 */
  afterTurn(sessionId: string): void {
    const provider = this.processProvider(sessionId)
    const accountId = this.ctx.runtimes.get(sessionId)?.sessionSubscription
    if (!provider || !this.watched.has(scope(provider, accountId)) || (!accountId && !this.onCurrentAccount(sessionId)))
      return
    void this.load(provider, { maxAgeMs: AFTER_TURN_MAX_AGE_MS }, true, accountId).catch(() => undefined)
  }

  // ---------------------------------------------------------------------------

  /**
   * 这个会话的进程算不算用户自己的订阅：按进程启动时的来源（rt.sessionSource，null = 自己的账号）判断，不读当前记录——
   * 对话中途把通道换成「我的账号」要等下一条消息才换进程，期间旧的走网关进程还活着。平台 / 自定义接口、别的引擎的不算
   */
  private processProvider(sessionId: string): EngineQuotaProvider | null {
    const rt = this.ctx.runtimes.get(sessionId)
    if (!rt?.session || rt.sessionSource !== null) return null
    return providerOfEngine((rt.execution ?? rt.snapshot.record).engine)
  }

  /**
   * 这个会话的进程是不是用当前订阅账号启动的（rt.sessionAccount）：换账号后，正在跑的这一轮和空闲着的旧进程
   * 仍用原账号（下一条消息前才换进程），借它读额度、并它的额度事件都会把原账号的数据当成当前账号的
   */
  private onCurrentAccount(sessionId: string): boolean {
    const rt = this.ctx.runtimes.get(sessionId)
    if (!rt) return false
    const engine = (rt.execution ?? rt.snapshot.record).engine
    return rt.sessionAccount === undefined || rt.sessionAccount === this.ctx.m.accounts.currentId(engine)
  }

  /** 当前账号的键：adapter.info() 有缓存，基本不花时间 */
  private async identity(provider: EngineQuotaProvider, accountId?: string): Promise<Identity> {
    const engine = QUOTA_ENGINE[provider]
    const adapter = this.ctx.adapters[engine]
    if (!adapter) throw new Error('引擎不可用')
    await this.ctx.m.accounts.detected(engine)
    const info = await adapter.info()
    if (accountId !== undefined) {
      if (engine !== 'codex' && engine !== 'claude') throw new Error('这个引擎还不支持多账号')
      const row = this.ctx.m.accounts.quotaAccount(engine, accountId)
      const account = row ?? info.account
      const email = account?.email?.trim() || null
      const key = `${scope(provider, accountId)}:${email?.toLowerCase() ?? '?'}`
      return {
        key,
        infoKey: key,
        binding: { engine, id: accountId },
        email,
        plan: account?.plan ?? null,
        ready: row?.status !== 'expired' && (info.status === 'ready' || info.status === 'unauthenticated'),
        version: info.version ?? null,
      }
    }
    const email = info.account?.email?.trim() || null
    const infoKey = `${provider}:${email ?? '?'}`
    return {
      key: this.alias.get(infoKey) ?? infoKey,
      email,
      plan: info.account?.plan?.trim() || null,
      ready: info.status === 'ready',
      infoKey,
      version: info.version ?? null,
    }
  }

  private entry(key: string, provider: EngineQuotaProvider, email: string | null, accountId?: string): Entry {
    let entry = this.entries.get(key)
    if (!entry) {
      entry = {
        quota: emptyQuota(provider, email, accountId),
        inflight: null,
        lastAttempt: 0,
        failures: 0,
        unrefreshableVersion: null,
      }
      this.entries.set(key, entry)
    }
    return entry
  }

  private publish(provider: EngineQuotaProvider, quota: AccountQuota, allowAutoReset = true): void {
    if (
      quota.source === 'usage' &&
      quota.status === 'ok' &&
      !quota.pending &&
      (quota.account || provider === 'google') &&
      quota.observedAt !== null
    ) {
      for (const rt of this.ctx.runtimes.values()) {
        const track = rt.turn?.quota
        if (track?.provider !== provider || track.email !== (quota.account?.trim().toLowerCase() || null)) continue
        if (track.accountId !== (quota.accountId ?? this.ctx.m.accounts.currentId(QUOTA_ENGINE[provider]))) continue
        this.updateTurn(rt, { windows: quota.windows, observedAt: quota.observedAt, plan: quota.plan ?? undefined })
      }
    }
    // Timestamp-only observations matter for forecast freshness, but don't broadcast every identical reply.
    const timeBuckets =
      quota.windowObservedAt &&
      Object.fromEntries(Object.entries(quota.windowObservedAt).map(([id, time]) => [id, Math.floor(time / 60_000)]))
    const json = JSON.stringify({ ...quota, observedAt: null, windowObservedAt: timeBuckets })
    const target = scope(provider, quota.accountId)
    if (this.sent.get(target) === json) return
    this.sent.set(target, json)
    if (!this.ctx.closing) this.ctx.opts.onQuota?.(quota)
    // 重置卡操作只支持引擎当前登录，不能用别的会话的额度触发。
    if (allowAutoReset && !quota.accountId) this.checkAutoReset(quota)
  }

  /** 账号表已读到完整明细，固定订阅和正在使用同一登录的全局弹窗直接复用。批量查询不触发用卡。 */
  async recordAccountProbe(
    engine: AccountEngine,
    accountId: string,
    probe: AccountProbe,
    startedAt: number,
  ): Promise<void> {
    const provider = providerOfEngine(engine)
    const reading = probeReading(probe)
    if (!provider || reading.kind !== 'ok' || this.ctx.closing) return
    const targets = this.ctx.m.accounts.currentId(engine) === accountId ? [accountId, undefined] : [accountId]
    for (const target of targets) {
      const id = await this.identity(provider, target).catch(() => null)
      if (!id?.ready || id.key !== id.infoKey) continue
      if (!target && (this.ctx.m.accounts.currentId(engine) !== accountId || !reading.account)) continue
      if (reading.account?.toLowerCase() !== id.email?.toLowerCase()) continue
      const entry = this.entry(id.key, provider, id.email, target)
      // 弹窗正在读取，或会话已推来更新的读数时，不用这次批量结果覆盖它。
      if (entry.inflight || (entry.quota.observedAt ?? 0) > startedAt) continue
      this.storeReading(entry, id, reading, reading.observedAt)
      this.publish(provider, entry.quota, false)
    }
  }

  private async merge(provider: EngineQuotaProvider, patch: AccountQuotaPatch, accountId?: string): Promise<void> {
    const { key, email, plan, ready } = await this.identity(provider, accountId)
    if (accountId && !ready) return
    const entry = this.entry(key, provider, email, accountId)
    const previous = accountId && !entry.quota.plan ? { ...entry.quota, plan } : entry.quota
    entry.duringRead?.push(patch)
    entry.quota = mergeQuota(previous, patch)
    this.publish(provider, entry.quota)
  }

  /** 借一个自有、活着、用当前账号启动的会话进程问；没有返回 null。「自有」按进程启动时的来源判断，见 processProvider */
  private borrow(provider: EngineQuotaProvider, accountId?: string): Promise<QuotaReading> | null {
    const engine = QUOTA_ENGINE[provider]
    for (const [id, rt] of this.ctx.runtimes) {
      if ((rt.execution ?? rt.snapshot.record).engine !== engine || this.processProvider(id) !== provider) continue
      if (rt.sessionSubscription !== accountId || (!accountId && !this.onCurrentAccount(id))) continue
      const asked = rt.session?.accountQuota?.()
      if (asked) return asked
    }
    return null
  }

  private async load(
    provider: EngineQuotaProvider,
    opts: QuotaRefreshOptions,
    borrowOnly: boolean,
    accountId?: string,
  ): Promise<AccountQuota> {
    if (this.ctx.closing) return (await this.get(provider, accountId)) ?? emptyQuota(provider, null, accountId)
    let id: Identity
    try {
      id = await this.identity(provider, accountId)
    } catch (error) {
      return {
        ...emptyQuota(provider, null, accountId),
        status: 'error',
        error: classifyQuotaError(error, QUOTA_HOST[provider]),
      }
    }
    if (!id.ready) return { ...emptyQuota(provider, id.email, accountId), status: 'unsupported' }
    const entry = this.entry(id.key, provider, id.email, accountId)
    // 单飞：手动刷新也并进去
    if (entry.inflight) return entry.inflight
    const now = Date.now()
    const q = entry.quota
    if (opts.force) {
      if (now - entry.lastAttempt < FORCE_MIN_GAP_MS) return q
    } else {
      const maxAge = opts.maxAgeMs ?? DEFAULT_MAX_AGE_MS
      if (q.fetchedAt !== null && now - q.fetchedAt < maxAge) return q
      // 引擎不认识 get_usage：同一个版本不再试；重新检测 / 更新后版本变了就重新试
      if (!q.refreshable && entry.unrefreshableVersion === (id.version ?? '')) return q
      if (q.status === 'unsupported' && now - entry.lastAttempt < UNSUPPORTED_RECHECK_MS) return q
      if (entry.failures > 0 && now - entry.lastAttempt < ERROR_BACKOFF_MS[Math.min(entry.failures, 3) - 1]) return q
    }
    const adapter = this.ctx.adapters[QUOTA_ENGINE[provider]]
    let borrowed: Promise<QuotaReading> | null
    try {
      borrowed = this.borrow(provider, accountId)
    } catch (error) {
      borrowed = Promise.reject(error)
    }
    // 每轮结束只借会话进程，没有就算了，也不记这次尝试
    if (borrowOnly && !borrowed) return q
    const lastAttemptBefore = entry.lastAttempt
    entry.lastAttempt = now
    // 适配器自己的读取（Claude 临时进程 / Codex 只读进程）
    const viaAdapter = async (): Promise<QuotaReading> => {
      if (id.binding) {
        const probe = await this.ctx.m.accounts.probeQuota(id.binding.engine, id.binding.id)
        return probeReading(probe)
      }
      return adapter?.accountQuota ? adapter.accountQuota() : { kind: 'unsupported' }
    }
    // null：这次不算（每轮结束的补取遇到会话进程被打断 / 不认识 get_usage）：不起临时进程，不记失败，也不记这次尝试
    let asked: Promise<QuotaReading | null>
    if (!borrowed) asked = viaAdapter()
    else if (borrowOnly)
      asked = borrowed.then(
        reading => (reading.kind === 'no-request' ? null : reading),
        error => (interrupted(error) ? null : Promise.reject(error)),
      )
    else
      asked = borrowed.then(
        // 会话进程可能是更新前开着的旧版（不认识 get_usage），或在读取途中被打断 / 重启：改用临时进程再读一次再下结论
        reading => (reading.kind === 'no-request' ? viaAdapter() : reading),
        error => (interrupted(error) ? viaAdapter() : Promise.reject(error)),
      )
    entry.duringRead = []
    entry.inflight = asked
      .then(
        reading => {
          if (reading?.kind !== 'ok' && entry.quota !== q && entry.quota.source === 'event') return entry.quota
          if (reading) return this.settle(provider, id, entry, reading)
          entry.lastAttempt = lastAttemptBefore
          return entry.quota
        },
        error => this.settleError(provider, id, entry, error),
      )
      .finally(() => {
        entry.inflight = null
        entry.duringRead = undefined
      })
    return entry.inflight
  }

  private storeReading(entry: Entry, id: Identity, reading: Extract<QuotaReading, { kind: 'ok' }>, now: number): void {
    const data = { windows: reading.windows, extras: reading.extras, blocked: reading.blocked }
    entry.quota = {
      ...entry.quota,
      status: hasData(data) ? 'ok' : 'empty',
      plan: reading.plan ?? (id.binding ? id.plan : null),
      account: reading.account ?? id.email,
      ...data,
      observedAt: now,
      windowObservedAt: Object.fromEntries(reading.windows.map(window => [window.id, now])),
      fetchedAt: now,
      source: 'usage',
      refreshable: true,
      error: null,
    }
    entry.failures = 0
    entry.unrefreshableVersion = null
  }

  /** 读取成功：按结果换掉快照（§4.2 第 7 步）；只有结果属于读完时的当前账号才广播，否则只存进对应账号的记录 */
  private async settle(
    provider: EngineQuotaProvider,
    id: Identity,
    entry: Entry,
    reading: QuotaReading,
  ): Promise<AccountQuota> {
    const now = Date.now()
    entry.failures = 0
    // 读完时重新取一次当前账号（adapter.info() 有缓存）
    const current = await this.identity(provider, id.binding?.id).catch(() => null)
    if (id.binding && (!current?.ready || current.key !== id.key)) {
      this.entries.delete(id.key)
      return { ...emptyQuota(provider, id.email, id.binding.id), status: 'unsupported' }
    }
    // 检测到的账号和读取开始时一样：才可以改别名；不一样说明用户已经退出 / 换了账号
    const sameDetected = !!current && current.infoKey === id.infoKey
    if (reading.kind === 'ok') {
      // 回包里的账号和检测到的不一样（用户在终端里换过账号）：以回包为准，存到那个键下，并重新检测一次；
      // 一样了（重新检测后对上、或本来就一样）：撤掉别名，写回原键
      const account = reading.account
      let targetKey = id.key
      let target = entry
      if (id.binding) {
        if (account && id.email && account.toLowerCase() !== id.email.toLowerCase())
          return this.settleError(provider, id, entry, new Error('订阅账号已变更，请重新选择账号'))
      } else if (account) {
        const mismatch = account.toLowerCase() !== (id.email ?? '').toLowerCase()
        targetKey = mismatch ? `${provider}:${account}` : id.infoKey
        if (targetKey !== id.key) {
          target = this.entry(targetKey, provider, account)
          target.lastAttempt = entry.lastAttempt
        }
        if (sameDetected) {
          if (mismatch) {
            this.alias.set(id.infoKey, targetKey)
            this.redetect(provider, id.infoKey, account)
          } else {
            this.alias.delete(id.infoKey)
            this.redetected.delete(id.infoKey)
          }
        }
      }
      // 局部事件不一定有周窗口或点数。把先发出的整份读取作为基线，只重放本账号在途期间的增量。
      const updates = target === entry ? entry.duringRead : undefined
      this.storeReading(target, id, reading, updates?.length ? entry.lastAttempt : now)
      if (updates?.length) {
        for (const patch of updates) target.quota = mergeQuota(target.quota, patch)
        target.quota.fetchedAt = now
      }
      if (current && (this.alias.get(current.infoKey) ?? current.infoKey) === targetKey)
        this.publish(provider, target.quota)
      return target.quota
    }
    if (reading.kind === 'unsupported') {
      entry.quota = {
        ...entry.quota,
        status: 'unsupported',
        plan: null,
        windows: [],
        windowObservedAt: {},
        extras: {},
        blocked: null,
        observedAt: now,
        fetchedAt: now,
        error: null,
      }
    } else {
      // 引擎版本不支持主动读取：只靠对话里的事件；记下判定时的版本，版本变了再试
      entry.quota = {
        ...entry.quota,
        status: hasData(entry.quota) ? 'ok' : 'empty',
        refreshable: false,
        error: null,
      }
      entry.unrefreshableVersion = id.version ?? ''
    }
    if (current && current.key === id.key) this.publish(provider, entry.quota)
    return entry.quota
  }

  private async settleError(
    provider: EngineQuotaProvider,
    id: Identity,
    entry: Entry,
    error: unknown,
  ): Promise<AccountQuota> {
    entry.failures++
    const classified = classifyQuotaError(error, QUOTA_HOST[provider])
    log.warn('读取账号额度失败', { provider, code: classified.code, error: describeError(error) })
    entry.quota = { ...entry.quota, status: 'error', error: classified }
    const current = await this.identity(provider, id.binding?.id).catch(() => null)
    if (current?.key === id.key) this.publish(provider, entry.quota)
    return entry.quota
  }

  /** 重新检测引擎（账号变了）；重新检测后邮箱对上了就不再需要别名 */
  private redetect(provider: EngineQuotaProvider, infoKey: string, account: string): void {
    // 已经为这个对不上的组合重新检测过一次：不再反复起检测进程
    if (this.redetected.get(infoKey) === account) return
    this.redetected.set(infoKey, account)
    void this.ctx.m.settings
      .engines(true)
      .then(async () => {
        const next = await this.identity(provider).catch(() => null)
        if (next && next.email?.toLowerCase() === account.toLowerCase()) {
          this.alias.delete(infoKey)
          this.redetected.delete(infoKey)
        }
      })
      .catch(() => undefined)
  }
}
