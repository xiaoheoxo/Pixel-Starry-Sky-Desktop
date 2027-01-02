import {
  ENGINES,
  type EngineAccounts,
  type EngineId,
  type EngineInfo,
  type QuotaProvider,
  type SessionSummary,
  type RouteProgress,
} from '@pixelsky/protocol'
import type { AccountUser } from '@/features/account/useAccount'
import { tr } from '@/i18n/core'
import { busy } from '@/features/engine/sidebarData'
import { accountName } from '@/features/model-channels/accountsStore'

export const agents = ['codex', 'claude', 'antigravity', 'dot', 'omp'] as const
const accountOrder = [...agents, 'platform'] as const
type RouteIcon = EngineId | 'platform'
export function agentName(engine: RouteIcon) {
  if (engine === 'platform') return tr('modelChannels.short.platform')
  if (engine === 'antigravity') return 'Gemini'
  return ENGINES[engine].name
}

export type RouteAccount = {
  key: string
  group: RouteIcon | 'custom'
  icon: RouteIcon
  name: string
  plan?: string | null
  quota?: QuotaProvider
  email?: string | null
  accountId?: string
}

export function groupName(group: RouteAccount['group']) {
  if (group === 'custom') return tr('modelChannels.channel.custom')
  if (group === 'codex') return 'ChatGPT'
  if (group === 'claude') return 'Claude'
  return agentName(group)
}

export type RoutePath = {
  id: string
  engine: RouteIcon
  task: string
  model: string | null
  effort?: string | null
  startedAt?: number
  turnId?: string
  progress?: RouteProgress
  waiting?: boolean
  account: RouteAccount
  live: boolean
  tone: string
}

interface Sources {
  codex: EngineAccounts | null
  claude: EngineAccounts | null
  engines: EngineInfo[]
  platform: AccountUser | null
  plan?: string
  providers: readonly { id: string; name: string }[]
  local: boolean
  t: typeof tr
}

function subscription(
  engine: 'codex' | 'claude',
  list: EngineAccounts | null,
  id = list?.current,
  bound = false,
): RouteAccount | undefined {
  const account = list?.accounts.find(a => a.id === id && a.status !== 'expired')
  if (!account) return
  return {
    key: engine + ':' + account.id,
    icon: engine,
    group: engine,
    name: accountName(account),
    plan: account.plan,
    quota: engine === 'codex' ? 'chatgpt' : 'claude',
    // 跟随当前登录的推送不带固定账号 ID，空闲和调用时共用同一份缓存。切号后仍用原进程的账号。
    accountId: bound || account.id !== list?.current ? account.id : undefined,
    email: account.email,
  }
}

function platformAccount({ platform, plan, t }: Sources): RouteAccount | undefined {
  if (!platform) return
  return {
    key: 'platform:' + platform.email,
    icon: 'platform',
    group: 'platform',
    name: platform.name || platform.email,
    email: platform.email,
    plan: plan || t('sidebar.SidebarFooter.platformAccount'),
    quota: 'platform',
  }
}

function googleAccount(sources: Sources): RouteAccount | undefined {
  const info = sources.engines.find(e => e.id === 'antigravity' && e.status === 'ready')
  if (!info || info.auth?.kind !== 'login') return
  const account = info.account
  return {
    key: 'google:' + (account?.email ?? 'default'),
    icon: 'antigravity',
    group: 'antigravity',
    name: account?.email ?? 'Antigravity',
    email: account?.email,
    plan: account?.plan,
    quota: sources.local ? 'google' : undefined,
  }
}

function resolveAccount(session: SessionSummary, engine: EngineId, sources: Sources): RouteAccount {
  const { t } = sources
  const settings = session.activeRoute ?? session.record
  // 平台和自定义接口可以借用 Codex / Claude 执行，不能把它们连到本机订阅。
  if (settings.platform) {
    const email = settings.platform.account
    const current = platformAccount(sources)
    if (current && email === sources.platform?.email) return current
    return {
      key: 'platform:' + email,
      icon: 'platform',
      group: 'platform',
      name: email || t('sidebar.SidebarFooter.platformAccount'),
      email,
      quota: 'platform',
    }
  }
  if (settings.provider) {
    const { id } = settings.provider
    const api = sources.providers.find(p => p.id === id)
    return { key: 'provider:' + id, icon: engine, group: 'custom', name: api?.name || t('customApi.route') }
  }
  const info = sources.engines.find(e => e.id === engine)
  if (engine === 'codex' || engine === 'claude') {
    const bound = settings.subscription?.engine === engine ? settings.subscription.id : undefined
    const id = session.activeRoute?.accountId ?? bound
    if (!bound && (!id || id === sources[engine]?.current) && info?.auth && info.auth.kind !== 'login') {
      return { key: engine + ':api', icon: engine, group: 'custom', name: info.auth.provider || 'API Key' }
    }
    const selected = subscription(engine, sources[engine], id, !!bound)
    if (selected) return selected
    // 找不到固定账号时不回退到另一个账号的名称和额度。
    if (id && sources.local)
      return {
        key: engine + ':' + id,
        icon: engine,
        group: engine,
        name: t('route.unknownAccount'),
      }
  }
  if (engine === 'antigravity') {
    const google = googleAccount(sources)
    if (google) return google
  }
  return {
    key: engine,
    icon: engine,
    group: engine,
    name: info?.account?.email || (sources.local ? t('route.local') : t('route.remote')),
    plan: info?.account?.plan,
  }
}

const tones: Record<RouteIcon, string> = {
  codex: 'jade',
  claude: 'clay',
  platform: 'pixel',
  antigravity: 'gemini',
  dot: 'blue',
  omp: 'blue',
}

export function routePaths(sessions: SessionSummary[], sources: Sources): RoutePath[] {
  const { t } = sources
  const paths: RoutePath[] = []
  for (const session of sessions) {
    if (!busy(session)) continue
    const settings = session.activeRoute ?? session.record
    const engine = settings.engine ?? session.record.engine
    const account = resolveAccount(session, engine, sources)
    paths.push({
      id: session.record.id,
      engine,
      account,
      task: session.record.title || t('settings.usage.RecordsTable.untitledConversation'),
      model: settings.model,
      effort: settings.effort,
      startedAt: session.activeRoute?.startedAt,
      turnId: session.activeRoute?.turnId,
      progress: session.activeRoute?.progress,
      waiting: session.state === 'waiting',
      live: true,
      tone: tones[account.icon],
    })
  }
  // 没有任务时保留当前选择的静态路径，不把备用账号、历史会话当作正在调用。
  if (!paths.length) {
    const selected = [
      subscription('codex', sources.codex),
      subscription('claude', sources.claude),
      platformAccount(sources),
      googleAccount(sources),
    ]
    for (const account of selected) {
      if (!account) continue
      paths.push({
        id: 'idle:' + account.key,
        engine: account.icon,
        account,
        task: t('route.waiting'),
        model: null,
        live: false,
        tone: tones[account.icon],
      })
    }
  }

  // 同组同账号的路径放在一起，右侧共用一行，连线按中间卡片顺序落点。
  paths.sort(
    (a, b) =>
      accountOrder.indexOf(a.account.icon) - accountOrder.indexOf(b.account.icon) ||
      a.account.group.localeCompare(b.account.group) ||
      a.account.key.localeCompare(b.account.key) ||
      (b.startedAt ?? 0) - (a.startedAt ?? 0),
  )
  let codexIndex = 0
  for (const path of paths) {
    if (path.account.icon === 'codex' && codexIndex++ % 2) path.tone = 'blue'
  }
  return paths
}

export function routePhase(path: RoutePath, progress?: RouteProgress): string {
  if (path.waiting) return tr('route.confirmation')
  if (progress?.phase === 'retrying') return tr('route.retrying')
  if (progress?.phase === 'tool') return tr('route.tool')
  if (progress?.phase === 'generating') return tr('route.generating')
  if (progress?.phase === 'reported') return tr('route.reported')
  return path.turnId && path.engine !== 'dot' ? tr('route.pending') : tr('settings.usage.UsageChart.inProgress')
}
