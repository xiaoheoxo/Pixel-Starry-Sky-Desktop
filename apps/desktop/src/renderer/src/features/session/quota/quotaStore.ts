// 账号额度的界面端存储（docs/ui/account-quota.md §6.4）：模块级 Map + 监听者，useSyncExternalStore 订阅。
// Claude / ChatGPT 经 window.pixelsky.quota（主进程按「引擎 + 账号」存一份，推 quota:changed）；
// 平台用账号模块现成的 AccountInfo 换算（platformQuota.ts）；演示模式不碰 bridge。
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import type {
  AccountQuota,
  EngineQuotaProvider,
  QuotaProvider,
  QuotaRefreshOptions,
  ResetCreditOutcome,
} from '@pixelsky/protocol'
import { tr } from '@/i18n/core'
import type { QuotaBridge } from '../../../../../shared/types/quota'
import { isDemo, demo } from '@/data/demo'
import { useAccount } from '@/features/account/useAccount'
import { platformPlanLimits, platformQuota } from './platformQuota'
import type { PlanLimit } from './quotaModel'
import { quotaObservations } from './observations'

/** 第一次显示按钮时：快照比这个旧（或没有）才去读 */
export const FIRST_SHOW_MAX_AGE_MS = 10 * 60_000
/** 打开弹窗时 */
export const OPEN_MAX_AGE_MS = 60_000
/** 演示模式里「刷新」假装读多久 */
const DEMO_REFRESH_MS = 600

interface Entry {
  quota: AccountQuota | null
  loading: boolean
  /** 已经向主进程要过缓存 */
  asked: boolean
}
const EMPTY: Entry = { quota: null, loading: false, asked: false }
const EMPTY_LOADING: Entry = { quota: null, loading: true, asked: false }

// 跟随全局的窗口用 provider 作键，固定账号用独立的键。分屏时可以同时看同一引擎下的不同账号。
const keyOf = (provider: EngineQuotaProvider, accountId?: string) =>
  accountId === undefined ? provider : `${provider}:${accountId}`
const entries = new Map<string, Entry>()
const pending = new Map<string, number>()
const wanted = new Map<string, string | null>()
const listeners = new Set<() => void>()
let listening = false

const norm = (account: string | null | undefined): string => (account ?? '').trim().toLowerCase()
/** 账号一样：忽略大小写；null 只等于 null，null 和有邮箱之间互换也算换了账号 */
export const sameAccount = (a: string | null | undefined, b: string | null | undefined): boolean => norm(a) === norm(b)
function belongs(quota: AccountQuota, key: string, account = wanted.get(key)): boolean {
  if (quota.provider === 'platform' || keyOf(quota.provider, quota.accountId) !== key) return false
  return account === undefined || (account === null && !!quota.accountId) || sameAccount(quota.account, account)
}

/** window.pixelsky.quota；老预加载、测试、普通浏览器里没有 */
function bridge(): QuotaBridge | null {
  if (typeof window === 'undefined') return null
  return (window.pixelsky as unknown as { quota?: QuotaBridge } | undefined)?.quota ?? null
}

function put(key: string, patch: Partial<Entry>): void {
  if (patch.quota) quotaObservations.record(patch.quota)
  entries.set(key, { ...(entries.get(key) ?? EMPTY), ...patch })
  listeners.forEach(fn => fn())
}

/** 最近一次提示过的自动用卡时间：同一次只提示一回 */
let autoNoticed: number | null = null

/** 用一张 Codex 重置卡（docs/ui/codex-reset-card.md）；用完主进程会重读并广播 */
export async function useResetCredit(): Promise<ResetCreditOutcome> {
  const b = bridge()
  if (!b?.useResetCredit) throw new Error('引擎不可用')
  return b.useResetCredit()
}

/** 第一次有人订阅时接一次 quota:changed，收到的快照按 provider 写进去 */
function listen(): void {
  if (listening || isDemo) return
  const b = bridge()
  if (!b) return
  listening = true
  try {
    b.onChange(q => {
      const auto = q.extras.resetCredits?.lastAutoAt
      if (auto && auto !== autoNoticed) {
        // 第一次收到时只记下，不提示：打开窗口前的那次早就过去了
        if (autoNoticed !== null || Date.now() - auto < 60_000)
          // 用到时才加载：窗格 store 牵连很多模块，测试和演示里导入额度 store 不该带上它
          void import('@/features/panes/store').then(m => m.notify(tr('resetCard.autoDone')))
        autoNoticed = auto
      }
      // pending：登录 / 换账号后主进程清掉了旧记录、正在重读，显示「读取中」（docs/ui/claude-login-recovery.md §1 第 1 条）
      if (q.provider === 'platform') return
      const key = keyOf(q.provider, q.accountId)
      if (belongs(q, key)) put(key, { quota: q, loading: q.pending === true || !!pending.get(key) })
    })
  } catch {
    listening = false
  }
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn)
  listen()
  return () => listeners.delete(fn)
}

/** account 不传用 wanted（上次设的）；组件传自己这次渲染的账号，换了账号的第一帧就不会闪出旧数据 */
function entry(provider: EngineQuotaProvider, accountId?: string, account?: string | null): Entry {
  const key = keyOf(provider, accountId)
  const current = entries.get(key)
  if (current) {
    if (current.quota && !belongs(current.quota, key, account)) return current.loading ? EMPTY_LOADING : EMPTY
    return current
  }
  // 演示模式：第一次读取时装进演示数据（之后保持同一个对象，useSyncExternalStore 要求快照稳定）
  if (isDemo) {
    let quota = demo().quota[provider]
    if (accountId && provider !== 'google') {
      const { list, quota: rows } = demo().accounts[provider === 'chatgpt' ? 'codex' : 'claude']
      const row = rows.find(r => r.id === accountId)
      const selected = list.accounts.find(a => a.id === accountId)
      if (!row || !selected) return EMPTY
      quota = {
        ...quota,
        accountId,
        account: selected.email,
        plan: selected.plan,
        windows: row.windows,
        extras: {},
        blocked: null,
      }
    }
    const seeded: Entry = { quota, loading: false, asked: true }
    entries.set(key, seeded)
    return seeded
  }
  return EMPTY
}

/** 当前存的快照（非 hook；测试和一次性判断用） */
export const getQuota = (provider: EngineQuotaProvider, accountId?: string): AccountQuota | null =>
  entry(provider, accountId).quota
/** 是不是正在读（非 hook；测试和一次性判断用） */
export const quotaLoading = (provider: EngineQuotaProvider, accountId?: string): boolean =>
  entry(provider, accountId).loading

/**
 * 告诉存储这个 provider 当前通道的账号（引擎检测到的邮箱；检测不到传 null）。
 * 账号变了（含 null 和邮箱之间互换）：丢掉旧账号的数据，让下一次 peek / ensure 重新读主进程。不靠组件的 ref，按钮卸载再挂上也一样
 */
export function noteAccount(
  provider: EngineQuotaProvider,
  account: string | null | undefined,
  accountId?: string,
): void {
  if (account === undefined) return
  const key = keyOf(provider, accountId)
  const previous = wanted.get(key)
  wanted.set(key, account)
  const quota = entries.get(key)?.quota
  if (quota && !belongs(quota, key)) put(key, { quota: null, asked: false })
  else if (previous !== undefined && !sameAccount(previous, account)) put(key, { asked: false })
}

const sleep = (ms: number) => new Promise<void>(done => setTimeout(done, ms))

/** 读取（打开弹窗 maxAgeMs 60 秒，右上角刷新 force）；返回是否成功。没有 bridge 返回 false，不会抛错 */
export async function refreshQuota(
  provider: EngineQuotaProvider,
  opts: QuotaRefreshOptions = {},
  accountId?: string,
): Promise<boolean> {
  const key = keyOf(provider, accountId)
  if (isDemo) {
    put(key, { loading: true })
    await sleep(DEMO_REFRESH_MS)
    const now = Date.now()
    const quota = entry(provider, accountId).quota
    put(key, { quota: quota && { ...quota, observedAt: now, fetchedAt: now }, loading: false })
    return true
  }
  const b = bridge()
  if (!b) return false
  listen()
  pending.set(key, (pending.get(key) ?? 0) + 1)
  put(key, { loading: true, asked: true })
  let result: AccountQuota | null = null
  try {
    const quota = await b.refresh(provider, opts, accountId)
    if (!belongs(quota, key)) return false
    result = quota
    return quota.status !== 'error'
  } catch {
    return false
  } finally {
    const left = (pending.get(key) ?? 1) - 1
    if (left) pending.set(key, left)
    else pending.delete(key)
    put(key, { ...(result ? { quota: result } : {}), loading: !!left })
  }
}

/** 只读主进程的缓存，不发请求（模型通道菜单里的简写用） */
export async function peekQuota(provider: EngineQuotaProvider, accountId?: string): Promise<void> {
  const b = isDemo ? null : bridge()
  const key = keyOf(provider, accountId)
  if (!b || entries.get(key)?.asked) return
  listen()
  put(key, { asked: true })
  try {
    const quota = await b.get(provider, accountId)
    if (quota && belongs(quota, key) && !entries.get(key)?.quota) put(key, { quota })
  } catch {
    /* 没有缓存就没有简写 */
  }
}

/** 切换固定账号按弹窗的 1 分钟有效期读数，跟随全局账号仍沿用首次显示的有效期。 */
export async function ensureQuota(
  provider: EngineQuotaProvider,
  account?: string | null,
  accountId?: string,
): Promise<void> {
  if (isDemo || !bridge()) return
  noteAccount(provider, account, accountId)
  await peekQuota(provider, accountId)
  const key = keyOf(provider, accountId)
  const q = entries.get(key)?.quota
  const maxAgeMs = accountId ? OPEN_MAX_AGE_MS : FIRST_SHOW_MAX_AGE_MS
  if (!q || q.fetchedAt === null || Date.now() - q.fetchedAt > maxAgeMs)
    await refreshQuota(provider, { maxAgeMs }, accountId)
}

/** 模型通道菜单里的简写：只读存储，存储空时问一次缓存（不触发读取） */
export function useQuotaSnapshot(
  provider: EngineQuotaProvider | null,
  account?: string | null,
  accountId?: string,
): AccountQuota | null {
  const snapshot = useSyncExternalStore(
    subscribe,
    () => (provider ? entry(provider, accountId, account) : EMPTY),
    () => EMPTY,
  )
  useEffect(() => {
    if (!provider) return
    if (!isDemo) noteAccount(provider, account, accountId)
    void peekQuota(provider, accountId)
  }, [provider, account, accountId])
  return snapshot.quota
}

export interface QuotaSource {
  accountId?: string
  quota: AccountQuota | null
  /** 正在读取（可能同时有旧数据） */
  loading: boolean
  /** 平台：套餐的每天 / 每周 / 每月额度 */
  planLimits: PlanLimit[]
  /** 读取；返回是否成功。平台只在 force 时去拉账号 */
  refresh(opts?: QuotaRefreshOptions): Promise<boolean>
}

/** 三种账号的额度来源：Claude / ChatGPT 走 bridge，平台走账号模块；accountKey 变了（换了账号）重新读 */
/** provider 为 null（这个通道没有额度）：quota 是 null，什么也不读 */
export function useQuotaSource(
  provider: QuotaProvider | null,
  accountKey: string | null,
  accountId?: string,
): QuotaSource {
  const engine = provider === 'platform' ? null : provider
  const snapshot = useSyncExternalStore(
    subscribe,
    () => (engine ? entry(engine, accountId, accountKey) : EMPTY),
    () => EMPTY,
  )
  const account = useAccount()
  // 路由上的任务仍可能属于切换前的账号。只有未指定账号或登录账号匹配时才显示余额和套餐。
  const onPlatform = provider === 'platform' && (accountKey === null || accountKey === account.account?.email)
  const platform = useMemo(() => (onPlatform ? platformQuota(account.account) : null), [onPlatform, account.account])
  const planLimits = useMemo(
    () => (onPlatform ? platformPlanLimits(account.account) : []),
    [onPlatform, account.account],
  )
  useEffect(() => {
    if (engine) void ensureQuota(engine, accountKey, accountId)
  }, [engine, accountKey, accountId])
  const accountRefresh = account.refresh
  const refresh = useCallback(
    async (opts: QuotaRefreshOptions = {}): Promise<boolean> => {
      if (engine) return refreshQuota(engine, opts, accountId)
      if (!opts.force) return true
      const result = await accountRefresh()
      return !result.error
    },
    [engine, accountRefresh, accountId],
  )
  return {
    accountId,
    quota: engine ? snapshot.quota : platform,
    loading: engine ? snapshot.loading : account.status === 'loading' || account.refreshing,
    planLimits,
    refresh,
  }
}

/** 每分钟更新一次的「现在」：恢复时间到了要把数字改回 0%，「N 分后恢复」要跟着走 */
export function useMinuteNow(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(timer)
  }, [])
  return now
}
