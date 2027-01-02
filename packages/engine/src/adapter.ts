// 引擎适配器接口：每种引擎（Claude Code、以后的 Codex）实现一份，EngineHost 只认这个接口。
import type {
  AgentRuns,
  SubagentUsage,
  AgentRun,
  ApprovalDecision,
  Effort,
  ImageAttachment,
  FileAttachment,
  InterruptOptions,
  Item,
  McpOp,
  McpOpResult,
  TaskOutput,
  EngineCatalog,
  EngineEvent,
  EngineInfo,
  EngineUpdateResult,
  PermissionMode,
  SessionRecord,
  SessionSettings,
} from '@pixelsky/protocol'
import type { ChatSeed } from './chat-log'
import type { GenTimer } from './genTimer'
import type { NativeSessionList, ListOptions, LiveState, NativeRead, NewerTurns, ReadOptions } from './native/types'
import type { AccountQuotaPatch, QuotaReading } from './quota'
import type { OneShotReply, OneShotRequest } from './oneshot'

/** 要启动的程序：可执行文件 + 固定在前面的参数（例如用 node 跑 cli.js 时是 [cli.js]） */
export interface Launcher {
  command: string
  args: string[]
}

/** 临时读一次某个订阅账号（docs/ui/engine-accounts.md §3）：没登录时 signedIn 为假 */
export interface AccountProbe {
  signedIn: boolean
  email: string | null
  plan: string | null
  /** 不是订阅登录（API Key、自己的接口）时为 null */
  quota: QuotaReading | null
}

/** 正在跑的授权登录命令（docs/ui/model-channels.md §3） */
export interface LoginProcess {
  /** 往命令的 stdin 写（粘贴授权码） */
  write(text: string): void
  kill(): void
  done: Promise<import('./exec').ExecResult>
}

/** 适配器向 EngineHost 汇报的通道 */
export interface SessionContext {
  /** 对话进程启动时固定的全局偏好，改变后下一轮接回原对话。 */
  autoVisuals?: boolean
  /** 由宿主接收主请求的生成进度，独立运行的适配器只计时。 */
  genTimer?: GenTimer
  extensions?: import('@pixelsky/protocol').ExtensionLaunch
  /** 本轮的请求重试策略，创建会话连接时固定，null 跟随引擎。 */
  maxRetries?: number | null
  /** 当前的会话记录（cwd、设置、引擎会话 id 都从这里取最新值） */
  record(): SessionRecord
  /**
   * 条目、审批、用量、一轮结束等事件。
   * 适配器不发 status / record 事件：运行状态和会话记录由 EngineHost 维护。
   */
  emit(event: EngineEvent): void
  /** 宿主里这个会话当前的智能体追踪（运行时快照）：引擎新开会话连接时拿来接着更新，不用再读一遍磁盘 */
  runs?(): AgentRuns
  /** 引擎分配（或确认）了自己的会话 id */
  setEngineSessionId(id: string): void
  /**
   * 引擎自己改了权限模式（例如计划模式下用户同意了计划）。chosen：这是用户在审批里明确选的（Codex 的「全部放行」），
   * 不是引擎批准计划后自己退回的档，宿主不换成进计划前那档（docs/ui/plan-mode-split.md §7）
   */
  setPermissionMode(mode: PermissionMode, chosen?: boolean): void
  /** 引擎实际生效的 Ultracode 状态和我们记录的不一样（例如当前模型不支持） */
  setUltracode(on: boolean): void
  /** Fast 模式开不了（账号或接口不支持），把记录里的开关关掉 */
  setFast(on: boolean): void
  /** Ultrafast 用不了了（换了模型或线路），记录退回 Fast */
  setUltrafast?(on: boolean): void
  /** 引擎把推理强度夹到了当前模型支持的档位（像素星空：选的档位这个模型没有），记录跟着改成实际用的 */
  setEffort?(effort: Effort): void
  /** 回退截断点已在新进程生效 */
  clearPendingRewind?(): void
  /** 分叉第一次启动成功（或改成新会话）后清掉 pendingFork */
  clearPendingFork?(): void
  /** 关进程时暂停了 Codex 目标：记下它的 updatedAt（record.goalHeldAt），null 清掉 */
  holdGoal?(updatedAt: number | null): void
  /**
   * 原来的引擎会话接不上（恢复 / 回退 / 分叉失败），已经改开了新会话：宿主把这一轮之前的整段聊天做成回放
   * （userItemId 是这一轮自己的用户消息，不算在内），连同要显示的提示一起给适配器注进新会话；没有可带的返回 null
   */
  lostSeed?(userItemId: string, sees: boolean): { seed: ChatSeed; notice: Item } | null
  /**
   * 回放没能送进新会话（例如 /compact 时注入失败、这次没压缩）：当前引擎的游标清空、这一轮结束时也不推进，
   * 下一条普通消息把整段聊天当交接带过去（进程重启了也一样）
   */
  forgetSeen?(): void
  /** 引擎报了配置类警告（用户 config.toml 引起、不影响使用）：不进对话，交给宿主放进引擎信息 */
  reportConfigWarning?(text: string): void
  /** 对话里顺带收到了账号额度（Claude rate_limit_event、Codex account/rateLimits/updated）；宿主核对来源后合并 */
  reportQuota?(patch: AccountQuotaPatch): void
}

/** 一个会话对应的引擎连接。进程按需启动；close() 之后这个对象不再使用 */
export interface EngineSession {
  /**
   * 开始新的一轮。EngineHost 已经发出了用户消息条目和 turn_started，
   * 适配器负责在这一轮结束时发 turn_completed（带同一个 turnId），出错也要发。
   * seed：跨引擎接力时这一轮之前要补进上下文的聊天，只发给 seedsHistory 的适配器；
   * 注入进原生会话，注入不了就把 seed.fallback 加在 text 前面发，seed.fallbackImages 排在 attachments 前面一起发。
   * handoffImages：不注入的引擎走文字交接时，text 里说明过的更早消息的图片，排在 attachments 前面；
   * 当前模型不能看图就丢掉它们（attachments 不能丢，照旧报错）
   */
  send(
    text: string,
    turnId: string,
    userItemId: string,
    attachments?: ImageAttachment[],
    seed?: ChatSeed,
    handoffImages?: ImageAttachment[],
    files?: FileAttachment[],
  ): void
  /** 用户发了新的一轮，send 之前调（断线重连自动发的「继续」不调）；清单按轮次的引擎才实现 */
  newRound?(): void
  /** opts.background：连同后台子智能体一起停；没有后台任务的引擎忽略 */
  interrupt(opts?: InterruptOptions): Promise<void>
  answer(requestId: string, decision: ApprovalDecision): void
  /** 自动审核拦下的一步，用户同意再试（只有 Codex）：下一轮重试时仍要过审查 */
  approveReview?(itemId: string): Promise<void>
  /** 改模型 / 强度 / 权限 / 开关：进程在跑就实时生效，否则下次启动时生效 */
  update(patch: Partial<SessionSettings>, strict?: boolean): Promise<void>
  /**
   * 这个进程换不到这个模型、要换一个进程（接上原对话）才行：oh-my-pi 经网关时，启动时只注册了当时的模型
   * （云端线路只有会话的模型，自定义 API 是接口当时的模型）。宿主派发前据此换进程，运行中换模型时不当作已生效
   */
  restartsForModel?(model: string | null): boolean
  /** 这条消息带音频，线路的音频设置变了，需要换进程才能生效 */
  restartsForAudio?(record: SessionRecord): boolean
  steer?(text: string, userItemId: string, attachments?: ImageAttachment[], files?: FileAttachment[]): Promise<void>
  /**
   * 上下文明细。flags.contextLive 时运行中也可调用；否则仅宿主确认会话空闲后调用。
   * summary 用最近请求的计数加本地估算，full 调 Token 计数接口。
   */
  context?(
    detail?: import('@pixelsky/protocol').ContextDetailLevel,
  ): Promise<import('@pixelsky/protocol').ContextDiagnostic>
  /** 停止一个后台任务；没有后台任务的引擎不实现（caps.backgroundTasks 为 false） */
  stopTask?(taskId: string): Promise<void>
  /** 读一个后台任务的输出（只给最后一段）；没有后台任务的引擎不实现 */
  taskOutput?(taskId: string): Promise<TaskOutput>
  /**
   * 目标模式（Codex /goal，docs/ui/codex-goal.md）：看 / 设 / 暂停 / 继续 / 清除，返回之后的目标（没有为 null）。
   * 不占轮次：引擎在跑时也马上生效；没有目标模式的引擎不实现
   */
  goal?(action: import('@pixelsky/protocol').GoalAction): Promise<import('@pixelsky/protocol').SessionGoal | null>
  /**
   * 借这个会话活着的进程主动读一次账号额度（docs/ui/account-quota.md §3.4）；没有进程、走网关时返回 null
   * （宿主改用适配器的临时读取），绝不为它起会话进程
   */
  accountQuota?(): Promise<QuotaReading> | null
  /**
   * 会话里的 MCP 服务器：取最新状态或做一个操作（docs/ui/connectors.md），同时发 mcp 事件更新快照。
   * 不支持的操作抛出原因；引擎不报告 MCP 状态时不实现
   */
  mcp?(op: McpOp): Promise<McpOpResult>
  /** quick：应用正在退出（包括更新重启），只给进程很短的时间自己退，不等它收尾（docs/release-update.md §11） */
  close(opts?: CloseOptions): Promise<void>
  /**
   * 起进程落实待办（回退 / 分叉 / 压缩前副本 / seed），不发消息。
   * 切终端（TUI）前用：起一次再关，让记录文件变成终端 --resume 能接上的样子（docs/ui/tui-toggle.md §5.3）
   */
  warm?(): Promise<void>
  /**
   * 把跨引擎接力的 seed 挂到下次 spawn（injectSeed）落实；切 TUI 前由宿主在 warm 之前调用
   * （docs/ui/tui-toggle.md §5.3「换引擎接力的 seed」）
   */
  queueSeed?(seed: import('./chat-log').ChatSeed): void
  /** 还有未写入原生记录的 seed（warm / inject 失败时仍为真） */
  hasQueuedSeed?(): boolean
}

export interface CloseOptions {
  quick?: boolean
}

/**
 * 回退的截断点：at 是最后保留的位置（null = 回到会话开头）。
 * unchanged：被移除的消息都没进过引擎的记录，引擎那边什么都不用动（宿主不改待执行的回退 / 分叉）
 */
export interface RewindAnchor {
  at: string | null
  unchanged?: true
}

/** 应用退出时给引擎进程自己退出的时间：Claude Code 空闲时关掉 stdin 约 0.6 秒就退，在忙时常常 5 秒也不退 */
export const QUICK_CLOSE_MS = 1_000

/** 终端（TUI）模式要启动的交互式进程（docs/ui/tui-toggle.md §5.2） */
export interface TuiLaunch {
  command: string
  args: string[]
  env: NodeJS.ProcessEnv
  cwd: string
  /** 已有或新分配的引擎会话 id（新对话 --session-id 时由宿主写入 engineSessionId） */
  engineSessionId: string
}

/** 旁聊能查东西时带的：图片、用户附上的文件路径（项目外的也让读）、每查一步报一次 */
export interface SideLook {
  images: import('@pixelsky/protocol').ImageAttachment[]
  paths: string[]
  step(step: import('@pixelsky/protocol').SideStep): void
}

export interface EngineAdapter {
  /** 检测引擎状态；结果会缓存，force 时重新检测 */
  info(force?: boolean): Promise<EngineInfo>
  /** 固定到某个已保存账号的连接，按会话自身检测，避免被全局当前账号覆盖。 */
  infoForSession?(record: SessionRecord): Promise<EngineInfo>
  /**
   * 保存前校验用户替换的命令和追加的参数（docs/ui/engine-launch.md §3）：命令找不到、不能直接启动，
   * 或参数里有像素星空自己控制的参数时抛出原因。command 为 null 时不查命令。
   */
  checkLaunch?(command: string | null, args: readonly string[]): void
  createSession(ctx: SessionContext): EngineSession
  /** 重开会话时补齐旧条目的本地资源；不需要修改时返回原对象，补齐结果由宿主保存。 */
  restoreItem?(record: SessionRecord, item: Item): Item
  /** 智能体追踪：从引擎保存的文件读出这个会话以前的编排和子智能体（不需要进程在跑） */
  loadRuns?(record: SessionRecord): AgentRuns
  /** 桌面端打开会话时异步读取跟踪数据，避免在主线程整读长历史。 */
  loadRunsAsync?(record: SessionRecord): Promise<AgentRuns>
  /** 智能体追踪：读一个子智能体的对话（只读） */
  subagentTranscript?(record: SessionRecord, agentId: string): Item[] | Promise<Item[]>
  /** 智能体追踪：每个子智能体花掉的量（键是子智能体 id）；读不出的引擎不实现。agents 是追踪里现有的子智能体（按 id 找文件的引擎用） */
  subagentUsage?(
    record: SessionRecord,
    agents: readonly AgentRun[],
  ): Record<string, SubagentUsage> | Promise<Record<string, SubagentUsage>>
  /** 引擎实际报上来的可选项（输出风格等）；不发消息、不花钱，force 时不用缓存 */
  catalog?(force?: boolean, account?: string): Promise<EngineCatalog>
  /** 检查更新并安装（Claude Code：claude update；Codex：npm install -g）；宿主随后重新检测。onLine 收每一行输出 */
  update?(onLine?: (line: string) => void): Promise<EngineUpdateResult>
  /**
   * 没装时一键安装（Claude Code：官方安装器；Codex：npm install -g），只在 info.installable 为真时调用；
   * 宿主随后重新检测。onLine 收每一行输出
   */
  install?(onLine?: (line: string) => void): Promise<EngineUpdateResult>
  /** 授权登录（docs/ui/model-channels.md §3）：起登录命令后马上返回，宿主管超时、取消、之后的重新检测 */
  login?(method: 'browser' | 'device', onLine: (line: string) => void): Promise<LoginProcess>
  /** 取消授权：claude auth logout / codex logout */
  logout?(): Promise<EngineUpdateResult>
  /** 订阅账号多开（docs/ui/engine-accounts.md）：dir 是账号目录，null 是原来的目录 */
  accountLogin?(dir: string | null, method: 'browser' | 'device', onLine: (line: string) => void): Promise<LoginProcess>
  accountLogout?(dir: string | null): Promise<EngineUpdateResult>
  accountProbe?(dir: string | null, options?: { quotaDetails: boolean }): Promise<AccountProbe>
  /** 这个账号目录现在还有没有引擎进程在用（换账号之前开的对话）：移除账号前查，在用就不让移除（会话会因登录失效而失败） */
  accountInUse?(dir: string): boolean
  /**
   * 删除账号（只在像素星空里生效）：删掉账号目录里本机保存的登录凭据，不跑退出登录命令、不联网，
   * 别处登录的同一账号不受影响。调用方保证这时没有进程在用这个目录
   */
  accountForget?(dir: string): void
  /** Codex 用户原本的配置目录（不含当前切换的账号）。 */
  codexHome?(record?: SessionRecord): string
  /** npm 上的包名：宿主定时查最新版本，界面提示「有新版本」（docs/ui/engine-update.md） */
  readonly npmPackage?: string
  /** 不在 npm 上的引擎自己查最新版本（Antigravity：官方安装器的清单）；查不到返回 null。有它时不看 npmPackage */
  latestVersion?(): Promise<string | null>
  /**
   * 更新要替换正在用的程序（Windows 上 npm 换不了被占用的 codex.exe）：宿主先关掉这个引擎空闲的进程，
   * 有任务在跑就不更新
   */
  readonly updateNeedsIdle?: boolean
  /**
   * 回退：按要移除的用户消息（按顺序）在引擎记录里找截断点。
   * 返回 null 表示这些消息都没进入引擎上下文；at 为 null 表示回到会话开头（换新的引擎会话）。
   */
  rewindAnchor?(record: SessionRecord, userItemIds: string[]): RewindAnchor | null | Promise<RewindAnchor | null>
  /** 引擎自己分配会话 id（Codex）：宿主不能预先塞 randomUUID，新会话的 engineSessionId 用 null，启动时由引擎新建 */
  readonly enginePicksSessionId?: boolean
  /**
   * 跨引擎接力能把别的引擎期间的聊天直接注入原生会话（send 的 seed）。
   * 不支持的引擎由宿主把交接材料加在消息前面发
   */
  readonly seedsHistory?: boolean
  /**
   * 回退恢复代码：预览或还原到这条用户消息之前的文件（docs/ui/rewind-fork-sidechat.md §1）。
   * 还原时先预览，把要动的文件交给 beforeRestore（存一份当前内容），再还原；返回预览出的文件列表
   */
  rewindFiles?(
    record: SessionRecord,
    userItemId: string,
    dryRun: boolean,
    beforeRestore?: (files: string[]) => void,
  ): Promise<RewindFilesReply>
  /**
   * 这条用户消息在引擎记录里排在最近一次上下文压缩之前（Claude Code 只保留压缩之后的代码检查点，GitHub #82）；
   * 用来把「没有检查点」说清楚
   */
  beforeCompaction?(record: SessionRecord, userItemId: string): boolean | Promise<boolean>
  /** 接着引擎自己留下的会话（docs/ui/claude-resume.md）：列出这个文件夹的会话（第一步），尾部信息靠返回的 details 补 */
  nativeSessions?(cwd: string, opts?: ListOptions): Promise<NativeSessionList>
  /** 把引擎自己的一个会话读成条目（流式，能取消）；记录不在了返回 null */
  readNativeSession?(cwd: string, id: string, opts?: ReadOptions): Promise<NativeRead | null>
  /** 引擎自己的会话用过的所有工作目录（设置 › 项目 › 从其他工具导入；只有记录不能直接读文件的引擎实现） */
  nativeProjects?(): Promise<string[]>
  /** 补上：after 之后新增的轮次；after 不在当前分支上或记录不在了返回 null */
  newerNativeTurns?(
    cwd: string,
    id: string,
    after: string,
    opts?: { turns?: number; afterTurn?: boolean },
  ): Promise<NewerTurns | null>
  /**
   * 切到终端（since）之后在终端里改了的模型、强度（docs/ui/tui-toggle.md §13.1），终端模式里定时看、切回时再看一次，不读条目。
   * launched 是切过去时会话的设置。只给变了的；记录不在返回 null
   */
  tuiSettings?(
    cwd: string,
    id: string,
    since: number,
    launched: { model: string | null; effort: string | null },
    record: SessionRecord,
  ): Promise<import('./native/types').SettingsChange | null>
  /**
   * 终端模式里定时看一眼智能体（docs/ui/tui-toggle.md §13.3）：和 loadRuns 一样，加上 since 之后没跑完的
   * （live：终端还开着，算运行中；否则算已停止）。和上次一样时可以返回 null
   */
  tuiRuns?(record: SessionRecord, since: number, live: boolean): AgentRuns | null | Promise<AgentRuns | null>
  /**
   * 终端模式里定时看一眼上下文占用（docs/ui/tui-toggle.md §13.2）：记录里最后一次请求的计数，window 读不到为 null（宿主按模型补）。
   * 读不到返回 null
   */
  tuiContext?(
    cwd: string,
    id: string,
    record: SessionRecord,
  ): Promise<Pick<
    import('@pixelsky/protocol').ContextWindow,
    'model' | 'used' | 'window' | 'input' | 'cacheRead' | 'cacheWrite' | 'output'
  > | null>
  /**
   * 终端模式按位置补轮次（Antigravity 的回放没有稳定 id §12.7；oh-my-pi 沿 parentId §12.8）：切到终端时记下记录里的位置，
   * 切回时从那往后取。fresh：会话是这次切换时新建的（还是空的）。tuiMark 读不到返回 null；
   * newerSinceMark 对不上（终端里 /rewind、/clear、/tree 过）或读不到返回 null。有这一对时宿主不再用 newerNativeTurns 按 id 找
   */
  tuiMark?(cwd: string, id: string, fresh: boolean): Promise<import('@pixelsky/protocol').TuiMark | null>
  /**
   * 终端模式里 since 之后的用量（不走平台线路的会话读引擎自己的记录，docs/ui/tui-toggle.md §14）；
   * 按模型分，没有费用由宿主估算。没有的引擎不实现
   */
  tuiUsage?(record: SessionRecord, since: number): Record<string, import('@pixelsky/protocol').ModelTurnUsage>
  newerSinceMark?(cwd: string, id: string, mark: import('@pixelsky/protocol').TuiMark): Promise<NewerTurns | null>
  /** 这个会话在引擎那边的记录还在不在（接力发现记录没了时把聊天写进新的引擎会话用） */
  hasNativeSession?(record: SessionRecord): boolean
  /** 这些会话现在有没有别的进程开着（不含像素星空自己起的进程）；id 不在结果里的按没开着算 */
  nativeLive?(rows: readonly { id: string; mtimeMs: number }[]): Map<string, LiveState>
  /** 不借会话进程读一次账号额度（Claude：临时进程；Codex：只读 app-server）。不支持的引擎不实现 */
  accountQuota?(): Promise<QuotaReading>
  /** 用一张重置卡（Codex account/rateLimitResetCredit/consume，docs/ui/codex-reset-card.md）；creditId 不给由 Codex 挑。不支持的引擎不实现 */
  consumeResetCredit?(
    creditId: string | null,
    idempotencyKey: string,
  ): Promise<import('@pixelsky/protocol').ResetCreditOutcome>
  /** 应用退出时关掉适配器自己的常驻进程（Codex 的只读 app-server、Claude 的额度临时进程）；quick 同会话的 close：最多等 1 秒 */
  close?(opts?: CloseOptions): Promise<void>
  /** 旁聊：带着会话上下文单独问一次，不写记录（§3）；给了 look 能看图、用只读工具，没给就没有工具 */
  sideQuestion?(record: SessionRecord, prompt: string, signal: AbortSignal, look?: SideLook): Promise<string>
  /** 旁聊带不了引擎自己的会话（Antigravity）：宿主把对话整理成文字放在 prompt 前面 */
  readonly sideTranscript?: boolean
  /** 引擎自己的 HTML 导出（oh-my-pi，docs/omp-engine.md §13.3）：返回整个网页 */
  exportHtml?(record: SessionRecord): Promise<string>
  /** 不带会话、用引擎自己的登录单独问一次（AI 写提交信息，docs/ui/ai-commit-channels.md）；出错抛 OneShotError */
  oneShot?(req: OneShotRequest, signal: AbortSignal): Promise<OneShotReply>
  /** 电脑从待机唤醒（docs/ui/claude-login-recovery.md §1 第 2 条）：sleptMs 是待机了多久 */
  resumed?(sleptMs: number): void
  /** 当前账号登录凭据的到期时间（写日志用，不含凭据本身）；读不到的引擎不实现 */
  loginTimes?(): Record<string, unknown>
  /**
   * 终端（TUI）模式：拼交互式启动命令与 env（docs/ui/tui-toggle.md §5.2）。
   * Claude：已有记录用 --resume，没有则用 --session-id 开新的并返回 engineSessionId（宿主写入记录）。
   * Codex：codex resume <线程>，必须已有线程（宿主的 tuiBlock 先拦下没有线程的新对话）
   */
  tuiLaunch?(
    record: SessionRecord,
    extensions?: import('@pixelsky/protocol').ExtensionLaunch,
  ): TuiLaunch | Promise<TuiLaunch>
}

/** 恢复代码的结果；files 是绝对路径 */
export type RewindFilesReply =
  | { ok: true; files: string[]; insertions: number; deletions: number }
  | { ok: false; reason: 'no-checkpoint' | 'failed'; message: string }
