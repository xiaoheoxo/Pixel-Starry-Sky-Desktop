import type {
  ProjectRecord,
  QueueSettings,
  QueuedMessage,
  SessionRecord,
  SessionState,
  SessionSummary,
  TurnOutcome,
} from './session'
import type { EngineConfig, EngineInfo, EngineJob, EngineLogin } from './engine'
import type { CacheWarning, CompactionProgress, RequestCacheUsage, RequestRetryState, TurnUsage, Usage } from './usage'
import type { Item } from './item'
import type { EngineAccounts } from './accounts'
import type { ApprovalRequest } from './approval'
import type { AgentRuns, BackgroundTask, SubagentStatus } from './agents'

export type EngineEvent =
  | { type: 'context'; context: import('../context').ContextWindow | null }
  | { type: 'request_retry'; retry: RequestRetryState | null }
  /** 压缩请求在本机网关上的进度；null 表示清掉。瞬时事件，不落盘 */
  | { type: 'compaction_progress'; progress: CompactionProgress | null }
  /** 仅主请求的单次缓存计数；瞬时事件，不落盘或写入会话快照。 */
  | { type: 'request_usage'; request: RequestCacheUsage }
  | { type: 'request_cache_reset' }
  | { type: 'status'; state: SessionState }
  /** 会话记录变了（标题、设置、引擎会话 id、最近结果） */
  | { type: 'record'; record: SessionRecord }
  | { type: 'turn_started'; turnId: string; execution?: QueueSettings }
  | { type: 'execution'; settings: QueueSettings }
  | { type: 'item_started'; item: Item }
  | { type: 'item_delta'; itemId: string; field: 'text' | 'output'; delta: string }
  /** 条目完成（完整内容）；id 没出现过时直接追加（例如提示类条目） */
  | { type: 'item_completed'; item: Item }
  | { type: 'approval_request'; request: ApprovalRequest }
  | { type: 'approval_resolved'; requestId: string }
  | { type: 'usage'; usage: Usage }
  /** 引擎报告的运行时能力（例如当前模型能不能开 Ultracode） */
  | { type: 'flags'; flags: SessionFlags }
  /** 后台任务列表变了（整个列表） */
  | { type: 'tasks'; tasks: BackgroundTask[] }
  /** 子智能体条变了（整个列表） */
  | { type: 'subagents'; subagents: SubagentStatus[] }
  /**
   * 还在后台跑、跑完会叫醒主线的子智能体和编排有几个（后台命令、监视器不算）：一轮结束时它们可能还在跑，
   * 这时会话不算做完，不发完成通知、不关进程（docs/ui/notifications.md §7）
   */
  | { type: 'background'; count: number }
  /** 智能体追踪数据变了（整份） */
  | { type: 'runs'; runs: AgentRuns }
  /** 输入建议；null 表示清掉 */
  | { type: 'suggestion'; text: string | null }
  /** 回退：从这条条目起（含）之后全部移除 */
  | { type: 'items_truncated'; fromItemId: string }
  /** 整个条目列表换掉（接着引擎自己的会话时加载更早的 / 补上，docs/ui/claude-resume.md §4.8） */
  | { type: 'items_reset'; items: Item[] }
  | { type: 'commands'; commands: import('../extensions').SkillCommand[] }
  /** 线程的目标（Codex /goal，docs/ui/codex-goal.md）；null 表示没有。临时状态，不落盘 */
  | { type: 'goal'; goal: import('./goal').SessionGoal | null }
  /** 会话里 MCP 服务器的状态（docs/ui/connectors.md）；null 表示清掉（换引擎） */
  | { type: 'mcp'; report: import('./mcp').McpReport | null }
  | { type: 'queue'; items: QueuedMessage[]; paused: boolean }
  | { type: 'input_ack'; id: string; state: 'consumed' | 'cancelled' | 'uncertain'; mode?: 'normal' | 'guidance' }
  /** usage：这一轮的用量（引擎报告了才有，docs/ui/usage.md §6.1）；background：结束时还在后台跑的（见 background 事件） */
  | {
      type: 'turn_completed'
      turnId: string
      outcome: TurnOutcome
      error: string | null
      usage?: TurnUsage
      background?: number
      /** 宿主补的：正常结束但计划还有没勾完的步骤（docs/ui/session-stall.md §3），通知据此写「停在半截」 */
      planLeft?: import('../planLeft').PlanLeft | null
    }

/** 引擎运行时才知道的能力；null 表示还不知道（引擎还没启动） */
export interface SessionFlags {
  contextAvailable?: boolean
  /** 运行中也能取明细（控制请求或本地读取），不进对话、不占队列 */
  contextLive?: boolean
  compactAvailable?: boolean
  /** 经过验证且当前进程声明所需能力，才能开启引导 */
  steerAvailable?: boolean
  /** Dot delivery acknowledged, but no reply yet. A display hint only; it cannot expire delivery. */
  dotReplyWaitingSince?: number
  ultracodeAvailable: boolean | null
  /** Fast 模式现在能不能开 */
  fastAvailable: boolean | null
  /** Fast 模式实际状态：off / on / cooldown（限流后暂停） */
  fastState: 'off' | 'on' | 'cooldown' | null
  /** Fast 模式开不了的原因（CLI 给的代码，例如 not_first_party） */
  fastBlocked: string | null
  /** Codex：这一轮跑着时改了 Fast，下一轮才生效 */
  fastPending?: boolean
  /** Pixel 当前进程确认的速度能力与上游回报；模型不符时不能用于开放开关。 */
  pixelSpeed?: {
    model: string | null
    fast: boolean
    ultrafast: boolean
    requestedTier?: string
    actualTier?: string | null
  }
  /**
   * 引擎进程里当前模型实际支持的推理强度（像素星空：Pi 的 get_available_thinking_levels）。
   * model 是会话记录里的模型名：记录换了模型、进程还没跟上时不算数，界面改按模型目录。没报告时省略
   */
  efforts?: { model: string | null; efforts: import('./base').Effort[] }
  /**
   * Codex 开着 Agnes 派遣时，这个进程最近一次检查的结果（docs/ui/codex-subagent-model.md §11）：
   * issue 为 null 是正常；「建议」档没用上时不进对话，界面在输入框旁和设置卡上显示
   */
  agnes?: { at: number; issue: AgnesIssue | null }
}

/** Agnes 派遣没用上的原因：foreign 登记指向别处（location）、hooks 钩子没信任、settings 设置改了要重开会话、route 线路不支持、setup 其它（message） */
export interface AgnesIssue {
  kind: 'foreign' | 'hooks' | 'settings' | 'route' | 'setup'
  location?: string
  message?: string
}

/** 一个会话在界面上需要的全部状态 */
export interface SessionSnapshot {
  commands?: import('../extensions').SkillCommand[]
  /** 线程的目标（Codex /goal）；没有或引擎没报告时省略或为 null，不落盘 */
  goal?: import('./goal').SessionGoal | null
  /** 会话里 MCP 服务器的状态；引擎还没报告时省略或为 null */
  mcp?: import('./mcp').McpReport | null
  /** 最近主请求 / 引擎诊断，独立于计费累计用量。旧快照无此字段时为未知。 */
  context?: import('../context').ContextWindow | null
  /** 当前模型请求的重试等待，完成/成功响应后清空，不落盘。 */
  retry?: RequestRetryState | null
  /** 正在进行的压缩在本机网关上的进度，压缩结束或这一轮结束时清空，不落盘。 */
  compaction?: CompactionProgress | null
  record: SessionRecord
  state: SessionState
  items: Item[]
  pending: ApprovalRequest[]
  usage: Usage | null
  flags: SessionFlags
  tasks: BackgroundTask[]
  subagents: SubagentStatus[]
  /** 还在后台跑、跑完会叫醒主线的子智能体和编排数；没有时省略或为 0 */
  background?: number
  runs: AgentRuns
  /** 输入建议；没有时为 null */
  suggestion: string | null
  queue: QueuedMessage[]
  queuePaused: boolean
  execution: QueueSettings | null
  /** 正在进行的一轮；空闲时为 null */
  turnId: string | null
}

/** 打开会话的结果：快照 + 序号。界面只应用 seq 比它大的会话事件，避免打开过程中到达的事件漏掉或重复 */
export interface OpenedSession {
  snapshot: SessionSnapshot
  seq: number
}

/** 主进程广播给所有窗口的事件 */
export type HostEvent =
  | { kind: 'auto_visuals'; enabled: boolean }
  | { kind: 'retry_settings'; settings: { maxRetries: number | null } }
  /** 设置 › 本机引擎改了（输入框的引擎菜单按 hidden 过滤） */
  | { kind: 'engine_config'; config: EngineConfig }
  /** 按通道模型明细或联网目录开关改了 */
  | { kind: 'model_metadata'; metadata: import('../modelDetails').ModelMetadataSettings }
  | { kind: 'cache_warning'; warning: CacheWarning }
  /** 单个会话的输出进度，避免随流式内容反复广播整份会话列表。 */
  | { kind: 'route_progress'; sessionId: string; progress: import('../usage').RouteProgress }
  /** seq：这个会话的事件序号，每个事件加一 */
  | { kind: 'session'; sessionId: string; seq: number; event: EngineEvent }
  | { kind: 'sessions'; sessions: SessionSummary[] }
  | { kind: 'projects'; projects: ProjectRecord[] }
  /** 像素星空记的「始终允许」规则变了（整份，docs/ui/always-allow-scopes.md） */
  | { kind: 'approval_rules'; rules: import('./approval').ApprovalRule[] }
  | { kind: 'engines'; engines: EngineInfo[] }
  /** 安装 / 更新引擎的进度（设置 › 本机引擎） */
  | { kind: 'engine_job'; job: EngineJob }
  /** 导入引擎自己的会话时读文件的进度（大文件才发）；token 是调用方给 importNativeSession 的 */
  | { kind: 'native_import'; token: string; read: number; total: number }
  /** 引擎授权登录的进度（设置 › 模型通道） */
  | { kind: 'engine_login'; login: EngineLogin }
  /** 订阅账号列表变了（添加、切换、移除、自动切换，docs/ui/engine-accounts.md） */
  | { kind: 'engine_accounts'; accounts: EngineAccounts }
  /** 旁聊查了一步（只在内存里显示，不推给手机） */
  | { kind: 'side_step'; sessionId: string; step: import('./session').SideStep }
  /** 写入了新的用量记录（或清空了），用量页据此刷新 */
  | { kind: 'usage_recorded' }
