import { tr, translateMessage } from '../../i18n/core'
import { cleanIpcError } from '@/features/account/useStore'
import { useI18n } from '@/i18n/I18nProvider'
// 给组件用的钩子：演示模式返回 mock 数据（或 undefined 让组件走演示逻辑），否则返回引擎的真实数据
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { useEngineCatalog } from './catalog'
import { getMachines, useMachines, machineOf } from '@/features/machines/store'
import { draftWorkspace, useDraftWorkspace } from '@/features/machines/drafts'
import { cachedGitStatus, refreshGitStatus } from '@/features/panel/git/summary'
import { copyBase, createIsolatedCopy, isolatedOn, isolatedTarget } from '@/features/session/isolatedCopy'
import { notify } from '@/features/panes/store'
import {
  ENGINES,
  GOAL_NO_ENGINE,
  GOAL_NO_PROCESS,
  isChatProject,
  parseCodedError,
  type Effort,
  type EffortPanelDefaults,
  type EngineId,
  type EngineInfo,
  type FileAttachment,
  type GoalAction,
  type ImageAttachment,
  type PermissionMode,
  type QueuedMessage,
  type QueueMove,
  type QueueSettings,
  type SessionGoal,
  type SessionSettings,
  type SessionSnapshot,
  sourceKey,
  platformUltrafastModel,
  platformUltrafastMultiplier,
  longCacheOn,
  ultrafastEligible,
} from '@pixelsky/protocol'
import {
  isDemo,
  projects as demoProjects,
  recent as demoRecent,
  sessionTitle as demoTitle,
  type Project,
  type RecentItem,
  type Session,
  type SessionStatus,
} from '@/data'
import { enableSessionChecks } from '@/features/checks/sessionChecks'
import { fastBlockedText, fastHintText, relativeTime, selfModelOptions } from './labels'
import { resumeModel } from '@/features/resume/model'
import { effortDefaultsFor } from './effortDefaults'
import { sidebarData, demoSidebarData, type PinnedSession } from './sidebarData'
import { useSidebarFreeze } from './sidebarFreeze'
import { useAccount } from '@/features/account/useAccount'
import {
  getPlatformState,
  groupsForModel,
  needsBalance,
  noRouteReason,
  platformModels,
  refreshPlatform,
  resolvePlatform,
  saveDefault,
  setDefaultCustom,
  setDefaultGroup,
  setDefaultModel,
  setDefaultSelfModel,
  setDefaultSource,
  usePlatform,
  type CreditSource,
} from '@/features/account/platform'
import { providersFor, resolveCustomModel, useProviders } from '@/features/account/providers'
import { channelOf, pixelSelfMissing, type ChannelChoice, type ChannelId } from '@/features/model-channels/channelModel'
import { getChannelPrefs, useChannelPrefs } from '@/features/model-channels/channelPrefs'
import { rememberNewTask, writeChoiceDefault } from '@/features/model-channels/newTaskDefault'
import {
  addProject,
  bridge,
  getEngineState,
  openSession,
  releaseSession,
  retainSession,
  redetectEngines,
  refreshDefaults,
  setCurrentProject,
  startEngineStore,
  useEngineState,
} from './store'
import { demo, useDemoSessionChanges } from '@/data/demo'
import { stopTargets } from '@/features/session/live/subagentStop'
import { freshTuiEngine } from '@/features/session/tuiMode'
import { getStopBackgroundAgents } from '@/features/settings/stopBackgroundAgents'
import { useDots } from '@/features/dot/store'
import { listedSessions } from '@/features/dot/visibility'

/** 是否连接了真实引擎（演示模式下为 false） */
export const isLive = !!bridge

/** 在应用启动时调用一次 */
export function useEngineBoot(): void {
  useEffect(() => startEngineStore(), [])
}

export function useSession(id: string | null): SessionSnapshot | null {
  const snap = useEngineState(s => (id ? (s.snapshots[id] ?? null) : null))
  // 引用计数：没人用了的会话快照过一会儿会被释放（store.ts），再用时 snap 变回 null，下面的 effect 重新打开
  useEffect(() => {
    if (!id) return
    retainSession(id)
    return () => releaseSession(id)
  }, [id])
  useEffect(() => {
    if (id && isLive) void openSession(id).catch(e => notify(e.message))
  }, [id, snap === null])
  return snap
}

export function useSessionTitle(id: string | null): string {
  const demoChanges = useDemoSessionChanges()
  const live = useEngineState(s =>
    id ? (s.snapshots[id]?.record.title ?? s.sessions.find(x => x.record.id === id)?.record.title ?? null) : null,
  )
  if (!isLive) return (id ? demoChanges[id]?.title : undefined) ?? demoTitle(id)
  return live ?? tr('engine.hooks.newConversation')
}

// ---------------------------------------------------------------------------
// 侧边栏
// ---------------------------------------------------------------------------

export interface SidebarData {
  projects: Project[]
  /** 不用项目的对话（侧栏「对话」分组） */
  chats: Session[]
  /** 归档了的不用项目的对话（「对话」分组底下的「已归档 N 个」） */
  chatsArchived: Session[]
  /** 置顶的会话（侧栏最上面的「置顶」分组），后置顶的在前 */
  pinned: PinnedSession[]
  recent: Array<RecentItem & { status?: SessionStatus }>
}

export function useSidebarData(): SidebarData {
  const machines = useMachines()
  const demoChanges = useDemoSessionChanges()
  const { locale } = useI18n()
  const projects = useEngineState(s => s.projects)
  const sessions = useEngineState(s => s.sessions)
  const unread = useEngineState(s => s.unread)
  // 鼠标在侧栏里时冻结按最近活动的自动排序（docs/ui/motion-proposal.html ①）；用户操作不受影响
  const frozen = useSidebarFreeze()
  const dotVisible = useDots().eligible
  // 每分钟刷新一次，让「刚刚 / 5分钟」跟着变
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!isLive) return
    const t = window.setInterval(() => setNow(Date.now()), 60_000)
    return () => window.clearInterval(t)
  }, [])

  return useMemo(() => {
    if (!isLive) {
      const own = demo().machineProjects?.[machines.currentId]
      return own
        ? demoSidebarData(own, [], demoChanges, unread)
        : demoSidebarData(demoProjects, demoRecent, demoChanges, unread)
    }
    return sidebarData(
      projects.filter(p => machineOf(p.id) === machines.currentId),
      listedSessions(
        sessions.filter(s => machineOf(s.record.id) === machines.currentId),
        dotVisible,
      ),
      unread,
      stamp => relativeTime(stamp, now),
      frozen,
    )
  }, [projects, sessions, unread, now, locale, demoChanges, machines.currentId, frozen, dotVisible])
}

export { addProject }

// ---------------------------------------------------------------------------
// 输入框
// ---------------------------------------------------------------------------

/**
 * 发送前就知道会失败的情况（docs/ui/source-switch.md §3.5），输入框上方显示提示条和一键按钮：
 * - signin 平台但没登录；account 会话用的平台账号和当前登录的不是同一个
 * - no-route 平台没有可用线路；balance 余额计费的线路但余额 ≤ 0（只提醒，不拦）
 * - self-auth 自有但引擎没登录；self-missing 自有但引擎不可用
 * - custom-none 自定义但没有这个引擎能用的接口；custom-deleted 会话用的接口删了；custom-key 接口没有 Key
 */
export type SourceBlocker =
  | { kind: 'custom-none' }
  | { kind: 'custom-deleted' }
  | { kind: 'custom-key'; name: string }
  | { kind: 'signin' }
  | { kind: 'account'; account: string }
  | { kind: 'no-route'; message: string; balance: boolean }
  | { kind: 'balance' }
  | { kind: 'self-auth'; message: string }
  | { kind: 'self-missing'; message: string }

/** 引擎 / 额度来源 / 模型菜单用到的部分（演示模式也能提供，docs/ui/source-switch.md §3.2） */
type EngineLite = Pick<EngineInfo, 'id' | 'name' | 'status' | 'version' | 'message'>
export type SourceMenuController = Pick<
  ComposerController,
  | 'started'
  | 'source'
  | 'groupId'
  | 'providerId'
  | 'model'
  | 'isDefault'
  | 'platformAvailable'
  | 'blocker'
  | 'canSwitchEngine'
  | 'selectEngine'
  | 'redetect'
  | 'setSource'
  | 'setGroup'
  | 'setProvider'
  | 'setModel'
  | 'saveAsDefault'
  | 'channel'
  | 'applyChoice'
  | 'subscription'
  | 'pendingAccount'
> & { engines: EngineLite[]; engine: EngineLite | null }

/** 演示模式里输入框选的执行引擎（只在内存里） */
let demoEngine: EngineId = 'claude'
const demoEngineListeners = new Set<() => void>()
const setDemoEngine = (id: EngineId): void => {
  demoEngine = id
  demoEngineListeners.forEach(fn => fn())
}

/** 演示模式的菜单：假目录、假引擎，选择只改内存（features/account/platform.ts） */
export function useDemoSourceController(): SourceMenuController {
  const engineId = useSyncExternalStore(
    fn => {
      demoEngineListeners.add(fn)
      return () => demoEngineListeners.delete(fn)
    },
    () => demoEngine,
  )
  const [subscription, setSubscription] = useState<SessionSettings['subscription']>(null)
  const platform = usePlatform(engineId)
  const endpoints = providersFor(useProviders().providers, engineId)
  const isPlatform = platform.source === 'platform'
  const endpoint =
    platform.source === 'custom' ? (endpoints.find(p => p.id === platform.providerId) ?? endpoints[0]) : undefined
  const engines = isDemo ? demo().engines.status : []
  return {
    started: false,
    subscription,
    source: platform.source,
    channel: channelOf(engineId, platform.source),
    groupId: isPlatform ? platform.groupId : null,
    providerId: endpoint?.id ?? null,
    model: isPlatform
      ? platform.model
      : endpoint
        ? resolveCustomModel(endpoint, platform.customModel)
        : platform.selfModel,
    isDefault: true,
    platformAvailable: true,
    blocker: null,
    engines,
    engine: engines.find(e => e.id === engineId) ?? engines[0] ?? null,
    canSwitchEngine: true,
    selectEngine: setDemoEngine,
    redetect: () => undefined,
    setSource: async s => setDefaultSource(s, engineId),
    setGroup: async id => setDefaultGroup(id, engineId),
    setProvider: async id =>
      setDefaultCustom(
        id,
        resolveCustomModel(
          endpoints.find(p => p.id === id),
          null,
        ),
        engineId,
      ),
    setModel: async m =>
      endpoint
        ? setDefaultCustom(endpoint.id, m, engineId)
        : isPlatform && m
          ? setDefaultModel(m, engineId)
          : setDefaultSelfModel(m, engineId),
    applyChoice: async c => {
      if (c.subscription !== undefined) setSubscription(c.subscription)
      writeChoiceDefault(c)
      setDemoEngine(c.engine)
    },
    saveAsDefault: () => undefined,
  }
}

/** 消息队列面板要用的那部分（QueuedMessages）；演示模式用 demoQueue.ts 给的假的 */
export type QueueController = Pick<
  ComposerController,
  | 'queue'
  | 'queuePaused'
  | 'execution'
  | 'state'
  | 'steerAvailable'
  | 'cancelQueued'
  | 'dismissQueued'
  | 'moveQueued'
  | 'mergeQueued'
  | 'runQueuedNow'
  | 'steerQueued'
  | 'resumeQueue'
>

/** 运行中换了额度来源、还没生效：当前这一轮仍用原来源，从下一条消息起用新来源 */
export interface PendingSource {
  source: CreditSource
  /** 新来源的线路名（平台）/ 接口名（自定义），读不到时为 null */
  name: string | null
  /** 撤销：改回正在跑的这一轮用的来源和模型 */
  undo(): Promise<void>
}

/** 运行中（或有排队）选了别的引擎、还没生效：记录里的引擎仍是现在这个，从下一条消息起换到它 */
export interface PendingEngine {
  engine: EngineId
  name: string
  /** 撤销：留在原来的引擎 */
  undo(): Promise<void>
}

export interface ComposerController {
  queue: QueuedMessage[]
  queuePaused: boolean
  execution: QueueSettings | null
  turnId: string | null
  steerAvailable: boolean
  state: SessionSnapshot['state']
  cancelQueued(id: string): Promise<string>
  /** 发送失败的不重发也不撤回：从队列拿掉，对话里那条标「未送达」 */
  dismissQueued(id: string): Promise<void>
  /** to：{ before } 排到某条前面（null = 最后）；队列变了会被拒绝 */
  moveQueued(id: string, to: QueueMove): Promise<void>
  /** 排队的几条一起发：ids 是 mergeableRun 算出的那一段，队列变了会被拒绝 */
  mergeQueued(ids: string[]): Promise<void>
  runQueuedNow(id: string): Promise<void>
  steerQueued(id: string): Promise<void>
  resumeQueue(): Promise<void>
  /** 会话 id；欢迎页（还没创建会话）为 null */
  sessionId: string | null
  /** 会话已经开始（发过消息）：额度来源、线路、模型的改动只影响这个会话，不改全局默认 */
  started: boolean
  /** 当前额度来源：已开始的会话看会话记录，否则看全局默认 */
  source: CreditSource
  /** 平台线路（分组 id）；自有时为 null */
  groupId: string | null
  /** 自定义 API 的接口 id；其他来源为 null */
  providerId: string | null
  /** 平台：分组里的模型；自有：引擎别名或 null（跟随引擎设置） */
  model: string | null
  /** 已开始的会话的选择和全局默认一样（不一样时菜单里显示「设为默认」） */
  isDefault: boolean
  /** 平台可选（引擎是 Claude Code） */
  platformAvailable: boolean
  /** 运行中换了来源还没生效时非 null（对话记录已是新来源，当前这一轮仍用原来源） */
  pendingSource: PendingSource | null
  /** 运行中选了别的引擎还没生效时非 null；此时 engine / 模型菜单已经按新引擎显示 */
  pendingEngine: PendingEngine | null
  /** 真正持有这个会话的引擎（record.engine）；换引擎的确认文案、撤销判断用，和 engine 不一定相同 */
  sessionEngine: EngineInfo | null
  /** 这段对话里这个引擎已经有自己的原生会话（换回它时接上并同步期间的内容） */
  engineHasSession(id: EngineId): boolean
  /** 改额度来源。已开始的会话要先在界面上确认（会重启引擎并接上原对话；运行中换的从下一条消息生效） */
  setSource(source: CreditSource): Promise<void>
  setGroup(groupId: string): Promise<void>
  /** 自定义 API：换接口（已开始的会话从下一条消息起换进程） */
  setProvider(providerId: string): Promise<void>
  setModel(model: string | null): Promise<void>
  saveAsDefault(): void
  /** 模型通道（docs/ui/model-channels.md）：当前选择读成通道 */
  channel: ChannelId
  /**
   * 在通道菜单里选了一个模型：新任务连执行引擎一起换；已开始的对话一次改好引擎、来源、线路 / 接口和模型
   * （换通道 / 换引擎要先在界面上确认；运行中的从下一条消息起生效）。「接着上次」时同时写回新任务默认（§2.6）
   */
  subscription?: SessionSettings['subscription']
  pendingAccount?: boolean
  applyChoice(choice: ChannelChoice): Promise<void>
  blocker: SourceBlocker | null
  engines: EngineInfo[]
  /** 输入框现在选的引擎；已开始的会话在运行中选了别的引擎时是新选的那个（record.nextEngine ?? record.engine） */
  engine: EngineInfo | null
  /** 能不能在输入框里换引擎（已开始的会话也能换，换引擎要先确认，之前的对话会整理成交接内容带过去） */
  canSwitchEngine: boolean
  selectEngine(id: EngineId): void
  effort: Effort | null
  /** 当前引擎支持的强度（滑块的停靠点） */
  efforts: Effort[]
  setEffort(e: Effort): void
  /** 当前引擎有 Ultracode 开关 */
  ultracodeSupported: boolean
  /** 引擎报告当前模型能不能开；null 表示还不知道（引擎还没启动） */
  ultracodeAvailable: boolean | null
  ultracode: boolean
  setUltracode(on: boolean): void
  /** Fast 模式（更快、更贵） */
  fastSupported: boolean
  /** 能不能开；null 表示还不知道 */
  fastAvailable: boolean | null
  /** 开不了的原因（给用户看的一句话） */
  fastBlocked: string | null
  /** 能开但拿不准生不生效时的提示（Codex 不设门禁：如「当前模型没有 Fast 档位，打开了也不会生效」） */
  fastHint: string | null
  /** 这一轮跑着时改了开关，下一轮才生效（Codex） */
  fastPending: boolean
  fast: boolean
  setFast(on: boolean): void
  /** 官方登录、当前模型能开 Ultrafast（新任务也算，只看模型目录），或平台线路上 sub2api 认的模型；否则界面还是 Fast 开关 */
  ultrafastAvailable: boolean
  /** 平台线路的 Ultrafast 扣费倍数（docs/codex-ultrafast-platform.md）；官方登录、Pixel 是 null，用各自的说明 */
  ultrafastCost: number | null
  ultrafast: boolean
  setUltrafast(): void
  /** 显示思考摘要 */
  thinkingSupported: boolean
  thinkingSummaries: boolean
  setThinkingSummaries(on: boolean): void
  visualAnswers: boolean
  setVisualAnswers(on: boolean): void
  /** 缓存保留 1 小时（docs/ui/cache-1h.md）：只有 Claude 走平台线路 / 自定义接口时有这个开关 */
  longCacheSupported: boolean
  longCache: boolean
  /** 这个引擎在这条线路上新会话的默认 */
  longCacheDefault: boolean
  setLongCache(on: boolean): void
  /** 这个引擎新会话的默认值（推理强度、Ultracode、Fast、思考摘要；GitHub #6） */
  effortDefaults: EffortPanelDefaults
  /** 把当前这几项设为这个引擎新会话的默认值 */
  saveEffortDefaults(): Promise<void>
  /** 强度的颜色和特效跟着哪个引擎（effortLook）；选了下一轮的引擎时是它 */
  effortEngine: EngineId
  /** 新任务还没有会话时的「做完自动检查」：默认关，不记住，建好会话时写入 */
  draftAutoCheck: boolean
  setDraftAutoCheck(on: boolean): void
  /** 输入建议（输入框为空时显示，Tab 填入） */
  suggestion: string | null
  permissionMode: PermissionMode
  permissionModes: PermissionMode[]
  /** 这个引擎新会话的默认权限（完全放行的确认和「改回」用，docs/ui/full-access-confirm.md） */
  defaultPermissionMode: PermissionMode
  setPermissionMode(m: PermissionMode): void
  /**
   * 「先出计划」和权限档位分开（docs/ui/plan-mode-split.md）：planning 是开关（permissionMode 为 plan），
   * level 是权限按钮显示的档位（计划中是批准后回到的那档，旧记录没记时按每步问我）
   */
  planning: boolean
  level: Exclude<PermissionMode, 'plan'>
  /** 菜单里选档：计划中只改批准后回到哪档，仍在计划中 */
  setLevel(m: Exclude<PermissionMode, 'plan'>): void
  /** 开关「先出计划」：打开记下当前档，关掉回到那档；改完（宿主收下）后 resolve，失败时已提示过 */
  setPlanning(on: boolean): Promise<void>
  /** 这一轮正在进行（包括等审批） */
  running: boolean
  /** 引擎在等你审批（输入框提示「AI 在等你决定」，docs/ui/approval-stack.md） */
  awaitingApproval?: boolean
  stop(): Promise<void>
  /** 还在跑的后台子智能体 / 编排个数（停止按钮的提示用）；引擎没有后台任务时为 0 */
  backgroundAgents: number
  /**
   * 换进程时会一起结束的后台任务（后台命令的名字；只有后台子智能体时 names 为空）：换来源 / 换引擎的确认条提示用
   * （docs/ui/source-switch.md §9）。count 为 0 表示没有
   */
  backgroundWork: { count: number; names: string[] }
  /**
   * 接着终端里的 Claude Code 会话时新对话用的设置（docs/ui/claude-resume.md §2.3）：模型用会话最后用的（当前额度来源能跑时），
   * 额度来源、权限、推理强度跟输入框；平台没登录 / 线路没读到时抛出给用户看的错误
   */
  resumeSettings(sessionModel: string | null): Partial<SessionSettings>
  /**
   * 目标模式（Codex、oh-my-pi 的 /goal，docs/ui/codex-goal.md）：会话的进程在跑时直接改目标，返回 { goal }（改后的目标）；
   * 不是这两种会话、进程没在跑时返回 null，调用方把 /goal 按普通消息发
   */
  goal(action: GoalAction): Promise<{ goal: SessionGoal | null } | null>
  /** 发送；失败时抛出给用户看的错误 */
  submit(
    text: string,
    clientMessageId?: string,
    attachments?: ImageAttachment[],
    files?: FileAttachment[],
  ): Promise<void>
  /**
   * 新任务打开在终端（docs/ui/onboarding-guide.md §3）：不发消息，按当前项目、引擎、来源建会话后切到终端。
   * 开不了（Codex / oh-my-pi、远程、没项目、来源有问题、tuiCheck 不让）返回 false，留在输入框；切终端失败删掉会话再抛出
   */
  startInTerminal(): Promise<boolean>
  redetect(): void
}

interface Draft {
  subscription?: SessionSettings['subscription']
  engine: EngineId
  effort: Effort | null
  permissionMode: PermissionMode
  /** 新任务开了「先出计划」时，批准后回到的档 */
  planReturn?: Exclude<PermissionMode, 'plan'> | null
  ultracode: boolean
  fast: boolean
  ultrafast?: boolean
  thinkingSummaries: boolean
  visualAnswers?: boolean
  longCache?: boolean
}

/**
 * 输入框的真实逻辑。sessionId 为 null 时是欢迎页（新会话）：设置先存在本地，
 * 发送时在当前项目里创建会话，再通过 onOpenSession 切过去。演示模式返回 undefined。
 */
export function useComposerController(
  sessionId: string | null,
  onOpenSession?: (id: string) => void,
  draftKey?: string,
): ComposerController | undefined {
  const account = useAccount()
  const engines = useEngineState(s => s.engines)
  const defaults = useEngineState(s => s.defaults)
  const config = useEngineState(s => s.config)
  const snap = useEngineState(s => (sessionId ? (s.snapshots[sessionId] ?? null) : null))
  const [draft, setDraft] = useState<Draft | null>(null)
  // 不放进 Draft：Draft 的字段都是会话设置，建会话时整个传过去
  const [draftAutoCheck, setDraftAutoCheck] = useState(false)
  const selectedEngineId =
    (snap ? (snap.record.nextEngine ?? snap.record.engine) : null) ?? draft?.engine ?? defaults?.engine ?? 'claude'
  const platform = usePlatform(selectedEngineId)
  const providers = useProviders()
  const subscription = snap ? snap.record.subscription : draft?.subscription
  const catalog = useEngineCatalog(
    selectedEngineId,
    true,
    subscription?.engine === selectedEngineId ? subscription.id : undefined,
  )
  // 订阅「新任务用什么」（接着上次 / 固定为），设置里改了菜单跟着变
  useChannelPrefs()
  useEffect(() => {
    if (isLive && !sessionId) void refreshDefaults()
  }, [sessionId])

  if (!isLive || !bridge) return undefined
  const b = bridge

  const panelDefaults = (id: EngineId): EffortPanelDefaults => effortDefaultsFor(config, defaults, id)
  const baseEngine = defaults?.engine ?? 'claude'
  const base: Draft = draft ?? {
    engine: baseEngine,
    permissionMode: defaults?.permissionMode ?? 'edits',
    ...panelDefaults(baseEngine),
  }
  const record = snap?.record ?? null
  const mode = record ? record.permissionMode : base.permissionMode
  const planning = mode === 'plan'
  const level: Exclude<PermissionMode, 'plan'> =
    mode !== 'plan' ? mode : ((record ? record.planReturn : base.planReturn) ?? 'ask')
  // 已开始的会话：运行中选了别的引擎时，菜单、模型、强度档位都按新选的引擎走（下一条消息起生效）
  const engineId = record ? (record.nextEngine ?? record.engine) : base.engine
  const engine = engines.find(e => e.id === engineId) ?? null
  const canSwitchEngine = true

  const updateFailed = (e: unknown): void =>
    notify(tr('session.settingUpdateFailed', { p0: translateMessage(cleanIpcError(e, '')) }))
  const patch = (p: Partial<Draft>): void => {
    if (record) void b.updateSession(record.id, p).catch(updateFailed)
    else setDraft({ ...base, ...p })
  }
  // 已选下一轮的引擎时，现在进程报的能力不算数（docs/codex-engine.md §3.5）
  const liveFlags = !record || engineId === record.engine ? snap?.flags : undefined

  // ---- 额度来源（docs/ui/source-switch.md §3.3）：已开始的会话用自己的记录，否则用全局默认 ----
  const started = !!record && ((snap?.items.length ?? 0) > 0 || (snap?.queue.length ?? 0) > 0 || snap?.state !== 'idle')
  const source: CreditSource = started
    ? record?.platform
      ? 'platform'
      : record?.provider
        ? 'custom'
        : 'self'
    : platform.source
  const groupId = started ? (record?.platform?.groupId ?? null) : source === 'platform' ? platform.groupId : null
  // 缓存保留 1 小时（docs/ui/cache-1h.md）：订阅账号自己就是 1 小时，不给开关；没选过的按引擎默认，再按线路默认
  const longCacheSupported = engineId === 'claude' && source !== 'self'
  const cacheLine = { platform: groupId ? { groupId } : null }
  const longCacheDefault = longCacheOn({ longCache: config?.[engineId]?.defaults.longCache, ...cacheLine })
  // 已有的会话和主进程用同一个判断（没选过只看线路，不看引擎默认：引擎默认只在建会话时写进记录）
  const longCache = record
    ? longCacheOn({ longCache: record.longCache, ...cacheLine })
    : (base.longCache ?? longCacheDefault)
  // 自定义 API（docs/ui/custom-api.md §3.2）：只列和引擎协议相符的接口
  const endpoints = providersFor(providers.providers, engineId)
  const providerId =
    source !== 'custom'
      ? null
      : started
        ? (record?.provider?.id ?? null)
        : ((endpoints.find(p => p.id === platform.providerId) ?? endpoints[0])?.id ?? null)
  const endpoint = providerId ? providers.providers.find(p => p.id === providerId) : undefined
  const model = started
    ? (record?.model ?? null)
    : source === 'platform'
      ? platform.model
      : source === 'custom'
        ? resolveCustomModel(endpoint, platform.customModel)
        : platform.selfModel
  const isDefault =
    source === platform.source &&
    (source === 'platform'
      ? groupId === platform.groupId && model === platform.model
      : source === 'custom'
        ? providerId === platform.providerId && model === platform.customModel
        : model === platform.selfModel)
  const platformAvailable = true
  /** 平台模型切到自有时：完整的 Claude 模型名本机也认，其他（别的厂商）换回引擎默认 */
  const selfModelFrom = (m: string | null): string | null => {
    const desc = ENGINES[engineId]
    const known =
      !!catalog?.models?.some(model => model.id === m || model.resolved === m) ||
      (desc.nativeModelPrefix !== null && !!m?.startsWith(desc.nativeModelPrefix))
    return m && known ? m : null
  }

  let blocker: SourceBlocker | null = null
  if (source === 'custom') {
    if (started && providers.loaded && !endpoint) blocker = { kind: 'custom-deleted' }
    else if (!started && providers.loaded && !endpoint) blocker = { kind: 'custom-none' }
    else if (endpoint && !endpoint.keyHint) blocker = { kind: 'custom-key', name: endpoint.name }
    // 自定义 API 不需要引擎登录，但引擎本身要能启动
    else if (engine && engine.status !== 'ready' && engine.status !== 'unauthenticated')
      blocker = {
        kind: 'self-missing',
        message: engine.message ?? tr('engine.hooks.isUnavailable', { p0: engine.name }),
      }
  } else if (source === 'platform') {
    const group = platform.groups.find(g => g.id === groupId)
    const balance = account.account?.balance ?? null
    if (!platform.email) blocker = { kind: 'signin' }
    else if (started && record?.platform && record.platform.account !== platform.email)
      blocker = { kind: 'account', account: record.platform.account }
    else if (!started && platform.loaded && !platform.loading && (!groupId || !model))
      blocker = {
        kind: 'no-route',
        ...noRouteReason(platform, balance),
        ...(ENGINES[engineId].wireApi === 'responses' && platform.groups.length === 0
          ? { message: tr('codex.noRoutes') }
          : {}),
      }
    else if (needsBalance(group) && balance !== null && balance <= 0) blocker = { kind: 'balance' }
  } else if (engine && engine.status === 'unauthenticated' && subscription?.engine !== engineId) {
    blocker = { kind: 'self-auth', message: engine.message ?? tr('engine.hooks.isNotSignedIn', { p0: engine.name }) }
  } else if (engine && engine.status !== 'ready' && engine.status !== 'unauthenticated') {
    blocker = { kind: 'self-missing', message: engine.message ?? tr('engine.hooks.isUnavailable', { p0: engine.name }) }
  } else if (selectedEngineId === engineId && pixelSelfMissing(engineId, source, catalog)) {
    // 像素星空用自有、命令行一个模型都没有（没配 Key）：发出去必然失败
    blocker = { kind: 'self-missing', message: tr('modelChannels.pixelSelf.missing') }
  }

  /** 平台的（分组，模型）：优先保住 want 这个模型，否则沿用全局默认 */
  const platformPick = async (want: string | null): Promise<{ groupId: string; model: string }> => {
    // 目录还没读过（比如从提示条直接改用平台）：先读一次再挑线路
    if (!getPlatformState(engineId).loaded) await refreshPlatform()
    const p = getPlatformState(engineId)
    const models = platformModels(p.groups)
    const sel = resolvePlatform(p.groups, groupId ?? p.groupId, want && models.includes(want) ? want : p.model)
    if (!sel.groupId || !sel.model) throw new Error(noRouteReason(p, account.account?.balance ?? null).message)
    return { groupId: sel.groupId, model: sel.model }
  }

  // 运行中换了来源：记录已经是新来源，正在跑的这一轮（snap.execution）仍是原来源
  const exec = snap && snap.state !== 'idle' ? snap.execution : null
  const pendingSource: PendingSource | null =
    record && exec && sourceKey(record) !== sourceKey({ platform: exec.platform, provider: exec.provider ?? null })
      ? {
          source,
          name:
            source === 'platform'
              ? (platform.groups.find(g => g.id === groupId)?.name ?? null)
              : source === 'custom'
                ? (endpoint?.name ?? null)
                : null,
          undo: async () => {
            await b.updateSession(record.id, {
              platform: exec.platform ?? null,
              provider: exec.provider ?? null,
              model: exec.model ?? null,
            })
          },
        }
      : null

  // 运行中（或有排队）选了别的引擎：记录里的引擎还是现在这个，下一条消息起才换
  const pendingEngine: PendingEngine | null =
    record?.nextEngine && record.nextEngine !== record.engine
      ? {
          engine: record.nextEngine,
          name: engines.find(e => e.id === record.nextEngine)?.name ?? ENGINES[record.nextEngine].name,
          undo: async () => {
            // 模型、强度、来源也改回原引擎在用的：正在跑的这一轮，或者排队里还用原引擎的最后一条
            const kept =
              exec ??
              snap?.queue.findLast(q => (q.settings.engine ?? record.engine) === record.engine)?.settings ??
              null
            await b.updateSession(record.id, {
              engine: record.engine,
              ...(kept
                ? {
                    platform: kept.platform ?? null,
                    provider: kept.provider ?? null,
                    model: kept.model ?? null,
                    effort: kept.effort ?? null,
                  }
                : {}),
            })
          },
        }
      : null

  const setSource = async (next: CreditSource): Promise<void> => {
    if (!started || !record) {
      setDefaultSource(next, engineId)
      return
    }
    if (next === source) return
    if (next === 'self') {
      await b.updateSession(record.id, { platform: null, provider: null, model: selfModelFrom(record.model) })
      return
    }
    if (next === 'custom') {
      const pick = endpoints.find(p => p.id === platform.providerId) ?? endpoints[0]
      if (!pick) throw new Error(tr('customApi.noEndpointForEngine'))
      await b.updateSession(record.id, {
        platform: null,
        provider: { id: pick.id },
        model: resolveCustomModel(pick, record.model === platform.customModel ? record.model : platform.customModel),
      })
      return
    }
    if (!platform.email) throw new Error(tr('engine.hooks.signInToPixel'))
    const pick = await platformPick(record.model)
    await b.updateSession(record.id, {
      platform: { groupId: pick.groupId, account: platform.email },
      provider: null,
      model: pick.model,
    })
  }

  const setProvider = async (id: string): Promise<void> => {
    const p = endpoints.find(x => x.id === id)
    if (!p) return
    if (!started || !record) {
      setDefaultCustom(id, resolveCustomModel(p, platform.customModel), engineId)
      return
    }
    await b.updateSession(record.id, { platform: null, provider: { id }, model: resolveCustomModel(p, record.model) })
  }

  const setGroup = async (id: string): Promise<void> => {
    if (!started || !record) {
      setDefaultGroup(id, engineId)
      return
    }
    const group = platform.groups.find(g => g.id === id)
    if (!record.platform || !group || group.models.length === 0) return
    const m = record.model && group.models.includes(record.model) ? record.model : group.models[0]
    await b.updateSession(record.id, { platform: { groupId: id, account: record.platform.account }, model: m })
    if (getChannelPrefs().newTask.mode === 'last') saveDefault({ source: 'platform', groupId: id, model: m }, engineId)
  }

  /**
   * 目录里的模型。像素星空的目录 id 是 provider/id，经网关的会话记的是不带 provider 的 id（网关模型不在目录里，
   * 命令行按 Pi 内置表里同名的模型补全定义）：对不上时按 id 找同名的，档位八九不离十，进程起来后以它报的为准
   */
  const catalogModel = (m: string | null) => {
    // 没选模型：配置里设的，没设时引擎用目录里标默认的（Codex 的 currentModel 只是 config.toml 的 model）
    const key = m ?? catalog?.currentModel ?? catalog?.models?.find(x => x.isDefault)?.id ?? null
    if (!key) return undefined
    return (
      catalog?.models?.find(model => model.id === key) ??
      (key.includes('/') ? undefined : catalog?.models?.find(model => model.id.endsWith(`/${key}`)))
    )
  }
  const pixelLiveSpeed =
    engineId === 'pixel' &&
    liveFlags?.pixelSpeed?.model === model &&
    (!snap?.execution ||
      JSON.stringify([snap.execution.platform ?? null, snap.execution.provider ?? null]) ===
        JSON.stringify([record?.platform ?? null, record?.provider ?? null]))
      ? liveFlags.pixelSpeed
      : undefined
  const pixelFast = pixelLiveSpeed?.fast ?? (source === 'self' && !!catalogModel(model)?.fastTier)
  const ultrafastAvailable =
    selectedEngineId === engineId &&
    ((engineId === 'codex' &&
      ((source === 'self' && ultrafastEligible(catalog, model)) ||
        (source === 'platform' && platformUltrafastModel(model)))) ||
      (engineId === 'pixel' &&
        (pixelLiveSpeed?.ultrafast ?? (source === 'self' && catalogModel(model)?.ultrafast === true))))
  const ultrafast = ultrafastAvailable && (record ? record.ultrafast : base.ultrafast) === true
  /** 换模型后推理强度不在新模型的档位里时，改成新模型的默认档 */
  const effortPatchFor = (m: string | null): { effort?: Effort | null } => {
    const selected = catalogModel(m)
    const previousEffort = record?.effort ?? base.effort
    const effort =
      selected && previousEffort && !selected.efforts.includes(previousEffort) ? selected.defaultEffort : previousEffort
    return effort !== previousEffort ? { effort } : {}
  }

  /** 换到别的引擎时的面板默认值；权限模式沿用，目标引擎没有这一档时用它自己的默认 */
  const enginePanelPatch = (target: EngineId): Partial<Draft> => {
    const modes = engines.find(e => e.id === target)?.caps.permissionModes ?? ENGINES[target].caps.permissionModes
    const mode = record?.permissionMode ?? base.permissionMode
    return {
      ...panelDefaults(target),
      ...(modes.includes(mode)
        ? {}
        : {
            permissionMode: config?.[target]?.defaults.permissionMode ?? (modes.includes('edits') ? 'edits' : modes[0]),
          }),
    }
  }

  /** 已开始的会话选了某个通道 + 模型：来源、线路 / 接口、模型的补丁（按目标引擎的线路目录挑线路） */
  const choicePatch = (c: ChannelChoice): Partial<SessionSettings> | null => {
    if (!record) return null
    if (c.channel === 'platform') {
      if (!platform.email) throw new Error(tr('engine.hooks.signInToPixel'))
      if (!c.model) return null
      const groups = getPlatformState(c.engine).groups
      // 先保模型：当前线路有这个模型就不换线路，否则换到包含它、倍率最低的线路
      const has = (id?: string | null): boolean => !!groups.find(g => g.id === id)?.models.includes(c.model!)
      const route = has(c.groupId)
        ? c.groupId
        : has(record.platform?.groupId)
          ? record.platform!.groupId
          : groupsForModel(groups, c.model)[0]?.id
      if (!route) throw new Error(tr('engine.hooks.noRouteSupportsThis'))
      return {
        platform: { groupId: route, account: record.platform?.account ?? platform.email },
        provider: null,
        model: c.model,
      }
    }
    if (c.channel === 'custom') {
      if (!c.providerId) return null
      return { platform: null, provider: { id: c.providerId }, model: c.model }
    }
    return { platform: null, provider: null, model: c.model }
  }

  const applyChoice = async (c: ChannelChoice): Promise<void> => {
    const last = getChannelPrefs().newTask.mode === 'last'
    if (!started || !record) {
      const update = c.engine !== engineId ? { engine: c.engine, ...panelDefaults(c.engine) } : effortPatchFor(c.model)
      const selection = c.subscription === undefined ? {} : { subscription: c.subscription }
      if (record) await b.updateSession(record.id, { ...update, ...selection })
      else setDraft(previous => ({ ...(previous ?? base), ...update, ...selection }))
      if (last) rememberNewTask(c)
      else writeChoiceDefault(c)
      return
    }
    const sourcePatch = choicePatch(c)
    if (!sourcePatch) return
    // 换引擎：一次改好引擎和它的来源 / 模型 / 面板默认（推理强度档位按新引擎的来）；
    // 空闲时马上换，运行中或有排队时记为「下一条消息起用」（后端 nextEngine）
    const effortPatch = c.engine !== engineId ? enginePanelPatch(c.engine) : effortPatchFor(c.model)
    await b.updateSession(record.id, {
      ...(c.engine !== engineId ? { engine: c.engine } : {}),
      ...sourcePatch,
      ...(c.subscription !== undefined ? { subscription: c.subscription } : {}),
      ...effortPatch,
    })
    if (last) rememberNewTask(c)
  }

  /** 新任务建会话时写进记录的额度来源（调用前已确认平台线路、自定义接口都有） */
  const newSourcePatch = () =>
    source === 'platform'
      ? { platform: { groupId: groupId!, account: platform.email! }, provider: null, model, engine: engineId }
      : source === 'custom'
        ? { platform: null, provider: { id: providerId! }, model, engine: engineId }
        : { platform: null, provider: null, model }

  /** 新任务发出去以后：固定模式恢复成固定的那个；接着上次时确认默认引擎就是这次的。effort 是这次实际发送用的强度 */
  const afterNewTask = (effort: Effort | null): void => {
    const newTask = getChannelPrefs().newTask
    if (newTask.mode === 'fixed') {
      rememberNewTask(newTask.choice)
      return
    }
    if (engineId !== defaults?.engine) void b.setDefaultEngine(engineId).catch(() => undefined)
    // 推理强度也接着上次：这次新任务用的强度记成这个引擎新会话的默认（§2.6）
    // 会话记录已存在（工作区里打开、还没发过）时 base 是默认引擎的出厂草稿，要用记录里的强度
    if (effort !== panelDefaults(engineId).effort)
      void b.setConfig(engineId, { defaults: { effort } }).catch(() => undefined)
  }

  const setModel = async (m: string | null): Promise<void> => {
    const effortPatch = effortPatchFor(m)
    if (!started || !record) {
      if (source === 'custom') {
        if (providerId) setDefaultCustom(providerId, m, engineId)
      } else if (source === 'platform' && m) setDefaultModel(m, engineId)
      else setDefaultSelfModel(m, engineId)
      if (effortPatch.effort !== undefined) patch(effortPatch)
      return
    }
    if (!record.platform) {
      await b.updateSession(record.id, { model: m, ...effortPatch })
      return
    }
    if (!m) return
    // 先保模型：当前线路没有这个模型就换到包含它、倍率最低的线路
    const keep = platform.groups.find(g => g.id === record.platform?.groupId)?.models.includes(m)
    const route = keep ? record.platform.groupId : groupsForModel(platform.groups, m)[0]?.id
    if (!route) throw new Error(tr('engine.hooks.noRouteSupportsThis'))
    await b.updateSession(record.id, {
      platform: { groupId: route, account: record.platform.account },
      model: m,
      ...effortPatch,
    })
  }

  return {
    sessionId: record?.id ?? null,
    queue: snap?.queue ?? [],
    queuePaused: snap?.queuePaused ?? false,
    execution: snap?.execution ?? null,
    turnId: snap?.turnId ?? null,
    steerAvailable: snap?.flags.steerAvailable === true,
    state: snap?.state ?? 'idle',
    cancelQueued: id =>
      record ? b.cancelQueued(record.id, id) : Promise.reject(new Error(tr('engine.hooks.conversationNotFound'))),
    dismissQueued: id =>
      record ? b.dismissQueued(record.id, id) : Promise.reject(new Error(tr('engine.hooks.conversationNotFound'))),
    moveQueued: (id, to) =>
      record ? b.moveQueued(record.id, id, to) : Promise.reject(new Error(tr('engine.hooks.conversationNotFound'))),
    mergeQueued: ids =>
      record ? b.mergeQueued(record.id, ids) : Promise.reject(new Error(tr('engine.hooks.conversationNotFound'))),
    runQueuedNow: id =>
      record ? b.runQueuedNow(record.id, id) : Promise.reject(new Error(tr('engine.hooks.conversationNotFound'))),
    steerQueued: id =>
      record && snap?.turnId
        ? b.steerQueued(record.id, id, snap.turnId)
        : Promise.reject(new Error(tr('engine.hooks.noTaskIsCurrently'))),
    resumeQueue: () =>
      record ? b.resumeQueue(record.id) : Promise.reject(new Error(tr('engine.hooks.conversationNotFound'))),
    started,
    source,
    groupId,
    providerId,
    model,
    isDefault,
    platformAvailable,
    pendingSource,
    pendingEngine,
    sessionEngine: record ? (engines.find(e => e.id === record.engine) ?? null) : null,
    engineHasSession: id => !!record?.engineSessions?.[id]?.id,
    setSource,
    setGroup,
    setProvider,
    setModel,
    channel: channelOf(engineId, source),
    subscription,
    pendingAccount:
      !!exec &&
      source === 'self' &&
      (exec.subscription?.engine === engineId ? exec.subscription.id : null) !==
        (subscription?.engine === engineId ? subscription.id : null),
    applyChoice,
    saveAsDefault: () => {
      if (source === 'platform') saveDefault({ source, groupId, model }, engineId)
      else if (source === 'custom') saveDefault({ source, providerId, customModel: model }, engineId)
      else saveDefault({ source, selfModel: model }, engineId)
    },
    blocker,
    engines,
    engine,
    canSwitchEngine,
    selectEngine: id => {
      if (!started || !record) {
        patch({ engine: id, ...panelDefaults(id) })
        return
      }
      if (id === engineId) return
      // 已开始的会话：来源和接口在新引擎上还能用就沿用，否则退回自有账号；界面上的确认由调用方负责
      const p = getPlatformState(id)
      const keepPlatform =
        !!record.platform && p.groups.some(g => g.id === record.platform?.groupId && g.models.length > 0)
      const keepProvider =
        !!record.provider && providersFor(providers.providers, id).some(x => x.id === record.provider?.id)
      const model = keepPlatform
        ? resolvePlatform(p.groups, record.platform!.groupId, record.model).model
        : keepProvider
          ? resolveCustomModel(
              providers.providers.find(x => x.id === record.provider?.id),
              record.model,
            )
          : null
      void b
        .updateSession(record.id, {
          engine: id,
          platform: keepPlatform ? record.platform : null,
          provider: keepProvider ? record.provider : null,
          model,
          ...enginePanelPatch(id),
        })
        .catch(() => undefined)
    },
    effort: record ? record.effort : base.effort,
    // 引擎进程报的当前模型实际支持的档位优先（像素星空经网关的模型不在目录里）；记录换了模型、进程还没跟上时按目录
    efforts: (snap?.flags.efforts && snap.flags.efforts.model === model && engineId === record?.engine
      ? snap.flags.efforts.efforts
      : undefined) ??
      catalogModel(model)?.efforts ??
      engine?.caps.efforts ?? ['low', 'medium', 'high', 'xhigh', 'max'],
    setEffort: effort => patch({ effort }),
    ultracodeSupported: engine?.caps.ultracode ?? false,
    ultracodeAvailable: liveFlags?.ultracodeAvailable ?? null,
    ultracode: record ? record.ultracode : base.ultracode,
    setUltracode: ultracode => patch({ ultracode }),
    fastSupported: engine?.caps.fast ?? false,
    fastAvailable: engineId === 'pixel' ? pixelFast : (liveFlags?.fastAvailable ?? null),
    fastBlocked:
      engineId === 'pixel' && !pixelFast
        ? fastBlockedText(
            liveFlags?.fastBlocked === 'pixel_speed_old_cli' ? 'pixel_speed_old_cli' : 'pixel_speed_unavailable',
          )
        : liveFlags?.fastBlocked && liveFlags.fastAvailable === false
          ? fastBlockedText(liveFlags.fastBlocked)
          : null,
    fastHint:
      engineId === 'pixel'
        ? pixelLiveSpeed?.actualTier
          ? tr('speed.pixelReported', { tier: pixelLiveSpeed.actualTier })
          : tr('speed.pixelCost')
        : liveFlags?.fastBlocked && liveFlags.fastAvailable !== false
          ? fastHintText(liveFlags.fastBlocked)
          : null,
    fastPending: liveFlags?.fastPending === true,
    fast: record ? record.fast : base.fast,
    setFast: fast => patch({ fast, ultrafast: false }),
    ultrafastAvailable,
    ultrafastCost:
      ultrafastAvailable && engineId === 'codex' && source === 'platform' ? platformUltrafastMultiplier(model) : null,
    ultrafast,
    setUltrafast: () => patch({ fast: true, ultrafast: true }),
    thinkingSupported: engine?.caps.thinkingSummaries ?? false,
    thinkingSummaries: record ? record.thinkingSummaries : base.thinkingSummaries,
    setThinkingSummaries: thinkingSummaries => patch({ thinkingSummaries }),
    visualAnswers: (record ?? base).visualAnswers === true,
    setVisualAnswers: visualAnswers => patch({ visualAnswers }),
    longCacheSupported,
    longCache,
    longCacheDefault,
    setLongCache: on => patch({ longCache: on }),
    effortDefaults: panelDefaults(engineId),
    saveEffortDefaults: async () => {
      const current = record ?? base
      // 主进程会广播 engine_config，「默认」标记跟着更新
      await b.setConfig(engineId, {
        defaults: {
          effort: current.effort,
          ultracode: current.ultracode,
          fast: current.fast,
          thinkingSummaries: current.thinkingSummaries,
          ...(longCacheSupported ? { longCache } : {}),
        },
      })
    },
    effortEngine: engineId,
    draftAutoCheck,
    setDraftAutoCheck,
    suggestion: snap?.suggestion ?? null,
    permissionMode: mode,
    permissionModes: engine?.caps.permissionModes ?? ['ask', 'edits', 'plan', 'full'],
    defaultPermissionMode:
      config?.[engineId]?.defaults.permissionMode ??
      (defaults?.engine === engineId ? defaults.permissionMode : null) ??
      'edits',
    setPermissionMode: permissionMode => {
      if (record) void b.updateSession(record.id, { permissionMode }).catch(updateFailed)
      // 新任务：和宿主一样，进计划时记下原来那档（快捷键切进计划也算）
      else
        setDraft({
          ...base,
          permissionMode,
          planReturn: permissionMode !== 'plan' ? null : planning ? (base.planReturn ?? null) : level,
        })
    },
    planning,
    level,
    setLevel: m => {
      if (!planning) {
        if (record) void b.updateSession(record.id, { permissionMode: m }).catch(updateFailed)
        else setDraft({ ...base, permissionMode: m })
      } else if (record) void b.updateSession(record.id, { planReturn: m }).catch(updateFailed)
      else setDraft({ ...base, planReturn: m })
    },
    setPlanning: async on => {
      if (on === planning) return
      // 打开：宿主记下当前档（新任务这里记）；关掉：回到那档，宿主清掉记录
      if (record)
        await b
          .updateSession(record.id, { permissionMode: on ? 'plan' : level })
          .then(() => undefined)
          .catch(updateFailed)
      else setDraft({ ...base, permissionMode: on ? 'plan' : level, planReturn: on ? level : null })
    },
    running: !!snap && snap.state !== 'idle',
    awaitingApproval: !!snap && snap.pending.length > 0,
    backgroundAgents: stopTargets(snap).length,
    backgroundWork: {
      count: snap?.tasks.length || (snap?.background ?? 0),
      names: (snap?.tasks ?? []).map(t => t.description.trim() || t.kind),
    },
    stop: () =>
      record
        ? b.interrupt(
            record.id,
            getStopBackgroundAgents() && ENGINES[engineId].caps.backgroundTasks ? { background: true } : undefined,
          )
        : Promise.resolve(),
    redetect: () => void redetectEngines(),
    goal: async action => {
      // 运行中选了别的引擎（下一条起生效）时也不拦：/goal 交给接下来的引擎
      if (!record || !started || (record.engine !== 'codex' && record.engine !== 'omp')) return null
      if ((record.nextEngine ?? record.engine) !== record.engine) return null
      try {
        return { goal: await b.goal(record.id, action) }
      } catch (error) {
        const code = parseCodedError((error as Error).message)?.code
        if (code === GOAL_NO_PROCESS || code === GOAL_NO_ENGINE) return null
        throw error
      }
    },
    resumeSettings: sessionModel => {
      const picked = resumeModel({
        source,
        model,
        groupId,
        sessionModel,
        groups: platform.groups,
        selfModels: [
          ...selfModelOptions(engineId, catalog?.models).map(o => o.value),
          ...(catalog?.models ?? []).map(m => m.resolved ?? null),
        ],
      })
      const panel = {
        ...(subscription ? { subscription } : {}),
        effort: record ? record.effort : base.effort,
        permissionMode: mode,
        // 先出计划开着：新对话批准后同样回到这一档
        planReturn: planning ? level : null,
        ultracode: record ? record.ultracode : base.ultracode,
        fast: record ? record.fast : base.fast,
        thinkingSummaries: record ? record.thinkingSummaries : base.thinkingSummaries,
        ...(!record && base.visualAnswers ? { visualAnswers: true } : {}),
        ...(base.longCache !== undefined ? { longCache: base.longCache } : {}),
      }
      if (source === 'platform') {
        if (!platform.email) throw new Error(tr('engine.hooks.signInToPixel2'))
        if (!picked.groupId || !picked.model)
          throw new Error(platform.error ?? tr('engine.hooks.platformRoutesAreLoading'))
        return {
          ...panel,
          platform: { groupId: picked.groupId, account: platform.email },
          provider: null,
          model: picked.model,
        }
      }
      if (source === 'custom') {
        if (!providerId) throw new Error(tr('customApi.noEndpointForEngine'))
        return { ...panel, platform: null, provider: { id: providerId }, model: picked.model }
      }
      return { ...panel, platform: null, provider: null, model: picked.model }
    },
    startInTerminal: async () => {
      // 输入框会提示的问题（没登录、没接口、线路还在读、引擎不能用）留给输入框
      if (record || blocker || !freshTuiEngine(engineId) || getMachines().currentId !== 'local') return false
      const usePlatform = source === 'platform',
        useCustom = source === 'custom'
      if ((usePlatform && (platform.loading || !groupId || !model)) || (useCustom && !providerId)) return false
      if (
        engine?.status !== 'ready' &&
        !((usePlatform || useCustom || subscription?.engine === engineId) && engine?.status === 'unauthenticated')
      )
        return false
      const workspace = draftKey ? draftWorkspace(draftKey) : null
      const projectId = workspace?.projectId ?? getEngineState().currentProjectId
      if (!projectId) return false
      // shortcut: 「独立副本」开关在这里不生效（建副本要第一条消息起名字），要支持时照 submit 先建副本
      const created = await b.createSession({
        projectId,
        copyId: workspace?.copyId,
        workspaceSessionId: workspace?.sessionId,
        ...base,
        ultrafast,
        ...newSourcePatch(),
      })
      const drop = (): Promise<void> => b.deleteSession(created.id).catch(() => undefined)
      // 外部终端占着、Pixel 要先下 Node.js 等：回到输入框
      if (await b.tuiCheck(created.id).catch(() => 'unknown')) {
        await drop()
        return false
      }
      try {
        await b.tuiOpen(created.id)
      } catch (err) {
        await drop()
        throw err
      }
      setDraft(null)
      afterNewTask(base.effort)
      onOpenSession?.(created.id)
      return true
    },
    submit: async (text, clientMessageId = crypto.randomUUID(), attachments = [], files = []) => {
      const input = { text, clientMessageId, attachments, ...(files.length ? { files } : {}) }
      // 「独立副本」开着（docs/ui/desktop-parity.md §3.2）：在第一个 await 之前定好要不要；Git 状态到建副本时再看
      const copyTarget =
        !record && draftKey
          ? isolatedTarget(draftKey, draftWorkspace(draftKey)?.projectId ?? getEngineState().currentProjectId)
          : null
      const isolated = copyTarget && isolatedOn(copyTarget.projectId) ? copyTarget : null
      if (
        attachments.length &&
        (engine ?? (await b.engines()).find(info => info.id === engineId))?.caps.imageInput !== true
      )
        throw new Error(tr('composer.attachment.unsupportedEngine'))
      // 平台失败不改用自有（D023）：拦下来让用户自己选
      if (blocker?.kind === 'signin') throw new Error(tr('engine.hooks.signInToPixel2'))
      if (blocker?.kind === 'account')
        throw new Error(tr('engine.hooks.thisConversationUsesS', { p0: blocker.account }))
      if (blocker?.kind === 'no-route') throw new Error(blocker.message)
      if (blocker?.kind === 'custom-none') throw new Error(tr('customApi.noEndpointForEngine'))
      if (blocker?.kind === 'custom-deleted') throw new Error(tr('customApi.endpointDeleted'))
      const usePlatform = source === 'platform'
      const useCustom = source === 'custom'
      if (record && started) {
        await b.send(record.id, input)
        return
      }
      if (usePlatform && (platform.loading || !groupId || !model))
        throw new Error(platform.error ?? tr('engine.hooks.platformRoutesAreLoading'))
      if (useCustom && !providerId) throw new Error(tr('customApi.noEndpointForEngine'))
      const sourcePatch = newSourcePatch()
      if (record) {
        await b.updateSession(record.id, sourcePatch)
        await b.send(record.id, input)
        // 工作区选择里打开、还没发过的会话也算新任务
        afterNewTask(record.effort)
        return
      }
      // 欢迎页：先确认引擎可用、有项目，再创建会话
      const info = engine ?? (await b.engines()).find(e => e.id === engineId)
      if (
        info &&
        info.status !== 'ready' &&
        !((usePlatform || useCustom || subscription?.engine === engineId) && info.status === 'unauthenticated')
      )
        throw new Error(info.message ?? tr('session.ModelSourceMenu.isTemporarilyUnavailable', { p0: info.name }))
      const workspace = draftKey ? draftWorkspace(draftKey) : null
      const projectId = workspace?.projectId ?? getEngineState().currentProjectId ?? (await addProject())
      if (!projectId) throw new Error(tr('engine.hooks.chooseProjectFolderFirst'))
      // 建副本：只在点发送时选的就是这个项目时（期间换了项目就照常开）。Git 状态还没读到（刚换过来的项目、
      // 5 分钟没人看丢了缓存）先读一次；读不到就报错，不悄悄开在项目目录里。不是仓库、子文件夹项目照常开（开关本来就不显示）
      let copy: Awaited<ReturnType<typeof createIsolatedCopy>> | null = null
      const tools = window.pixelsky?.projectTools,
        machines = window.pixelsky?.machines
      if (isolated && isolated.projectId === projectId && draftKey && tools && machines) {
        const ref = { projectId }
        // soft：正在读就等这一轮，不再排一次
        if (!cachedGitStatus(ref)) await refreshGitStatus(ref, true)
        const status = cachedGitStatus(ref)
        if (!status) throw new Error(tr('session.isolated.noStatus'))
        const from = copyBase(status, isolated.path)
        if (from)
          copy = await createIsolatedCopy(
            {
              branches: id => tools.branches(id),
              copyNames: async id => (await machines.workspaces(id)).filter(w => w.copyId).map(w => w.name),
              createCopy: (id, input) => tools.createCopy(id, input),
            },
            draftKey,
            projectId,
            from,
            text,
          )
      }
      // 刚建的副本是空的：会话没开起来就连副本一起删（分支留着）
      const dropCopy = async (): Promise<void> => {
        if (copy) await window.pixelsky?.projectTools.removeCopy(copy.id, true).catch(() => undefined)
      }
      let created: Awaited<ReturnType<typeof b.createSession>>
      try {
        created = await b.createSession({
          projectId,
          copyId: copy ? copy.id : workspace?.copyId,
          workspaceSessionId: copy ? undefined : workspace?.sessionId,
          ...base,
          ultrafast,
          ...sourcePatch,
        })
      } catch (err) {
        await dropCopy()
        throw err
      }
      // 检查开不了不拦这条消息：说一声，会话照常开始
      if (draftAutoCheck) await enableSessionChecks(created.id).catch(updateFailed)
      try {
        await b.send(created.id, input)
      } catch (err) {
        await b.deleteSession(created.id).catch(() => undefined)
        await dropCopy()
        throw err
      }
      setDraft(null)
      setDraftAutoCheck(false)
      afterNewTask(base.effort)
      onOpenSession?.(created.id)
    },
  }
}

// ---------------------------------------------------------------------------
// 输入框下方状态栏
// ---------------------------------------------------------------------------

export interface StatusBarController {
  project: { id: string; name: string; path: string } | null
  projects: Array<{ id: string; name: string; path: string }>
  /** 欢迎页才能换项目 */
  canPickProject: boolean
  selectProject(id: string): void
  addProject(): void
}

export function useStatusBar(sessionId: string | null, draftKey?: string): StatusBarController | undefined {
  const projects = useEngineState(s => s.projects)
  const currentProjectId = useEngineState(s => s.currentProjectId)
  const snap = useEngineState(s => (sessionId ? (s.snapshots[sessionId] ?? null) : null))
  const chosen = useDraftWorkspace(draftKey)
  if (!isLive) return undefined
  const pid = chosen?.projectId ?? snap?.record.projectId ?? (sessionId ? null : currentProjectId)
  const project = projects.find(p => p.id === pid) ?? null
  return {
    // 对话排在最前：草稿里存的名字是空的，按当前语言显示
    project: isChatProject(pid)
      ? { id: pid!, name: tr('sidebar.Sidebar.chatLabel'), path: snap?.record.cwd ?? '' }
      : chosen
        ? { id: chosen.projectId, name: chosen.name, path: chosen.path }
        : project
          ? {
              id: project.id,
              name:
                snap && snap.record.cwd.toLowerCase() !== project.path.toLowerCase()
                  ? project.name + ' / ' + (snap.record.cwd.split(/[\\/]/).pop() || '')
                  : project.name,
              path: snap?.record.cwd ?? project.path,
            }
          : snap
            ? {
                id: snap.record.projectId,
                name: snap.record.cwd.split(/[\\/]/).pop() || snap.record.cwd,
                path: snap.record.cwd,
              }
            : null,
    projects,
    // 新会话，或者从工作区选择里刚打开、还没发过消息的会话（显示欢迎页）才能换；已经开始的会话只显示（issue #11）
    canPickProject: !sessionId || (!!snap && snap.items.length === 0 && snap.state === 'idle'),
    selectProject: setCurrentProject,
    addProject: () => void addProject(),
  }
}
