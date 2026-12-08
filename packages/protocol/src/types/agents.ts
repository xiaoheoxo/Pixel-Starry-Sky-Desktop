/** 后台任务（后台命令、多智能体编排、监视任务等） */
export interface BackgroundTask {
  id: string
  /** CLI 的任务类型：local_workflow / local_bash / local_agent / monitor … */
  kind: string
  description: string
  /** 最新进度（一句话），没有时为 null */
  message: string | null
}

/** 子智能体条上的一项 */
export interface SubagentStatus {
  id: string
  label: string
  /** running / completed / failed / stopped */
  status: string
  /** 最新进度（摘要或正在用的工具）；有过摘要后不再被工具名盖掉 */
  message: string | null
  /** 后台子智能体（Agent 工具 run_in_background）；前台的不带 */
  background?: boolean
  /**
   * 进度卡片「正在做什么」那一行用的（docs/ui/progress-card.md §9）：
   * summary 是 Claude Code 给的最新进度摘要（新摘要来之前一直留着），result 是结束时的结果摘要，
   * lastTool 是最近一次用的工具名（工具调用没传到界面时兜底），task 是任务说明的开头，
   * toolUseId 是派出它的 Agent 工具调用（对应它那些工具条目的 subagentCall）
   */
  summary?: string
  result?: string
  lastTool?: string
  task?: string
  toolUseId?: string
}

/** 智能体追踪里的一个智能体（编排里的智能体，或 Agent 工具派出的子智能体） */
export interface AgentRun {
  /** 子进程实际使用的推理强度；未报告时缺省，不支持推理时 null。 */
  effort?: import('./base').Effort | null
  /** 还在排队的编排智能体可能还没有 id（空字符串） */
  id: string
  label: string
  /** 子智能体类型（general-purpose 等），编排智能体没有 */
  type: string
  /** 类型的显示名（像素星空子智能体的类型，设置 › 子智能体）；子智能体小框上显示 */
  typeLabel?: string
  model: string
  /** 主模型调度（像素星空）：chosen 主模型自己选的，default 用规则标的默认；老记录、其他情况没有 */
  modelSource?: 'chosen' | 'default' | 'agnes' | 'agnes-match'
  /** 走的是主模型分组以外的模型 */
  outsideGroup?: boolean
  /** 原始状态词，界面统一归成 运行中 / 已完成 / 失败 / 已停止 / 排队中 */
  state: string
  /** 毫秒时间戳；不知道时为 0 */
  startedAt: number
  /**
   * 最近一次有动静（进度、回复、调工具、拿到工具结果）的时间，毫秒；运行中才有意义，用来提示「N 分钟没动静」
   * （docs/ui/subagent-list-nav.md §2.3）。只有 Claude 填，引擎最多每 5 秒更新一次
   */
  lastAt?: number
  durationMs: number
  tokens: number
  toolCalls: number
  /** 所属阶段（编排智能体） */
  phase: number | null
  /** 任务说明的开头 */
  prompt: string
  /** 结果的开头 */
  result: string
  /** 派出它的工具调用 id（Agent 工具） */
  toolUseId: string | null
}

/** 一个子智能体自己花掉的量（从它的记录里加出来，四项互不包含），docs/ui/agent-trace-usage.md */
export interface SubagentUsage {
  model: string
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  /** 最后一次请求（docs/ui/subagent-list-nav.md §2.5）：at 是记录里这条回复最后一行的时间，ms 从它前面那一行算起，算不出为 null */
  last?: {
    at: number
    model: string
    input: number
    output: number
    cacheRead: number
    cacheWrite: number
    ms: number | null
  }
}

/** 一次多智能体编排（Workflow） */
export interface WorkflowRun {
  id: string
  name: string
  description: string
  status: string
  startedAt: number
  durationMs: number
  tokens: number
  toolCalls: number
  phases: { index: number; title: string }[]
  agents: AgentRun[]
  /** 启动它的工具调用 id（Workflow 工具） */
  toolUseId: string | null
}

export interface AgentRuns {
  workflows: WorkflowRun[]
  agents: AgentRun[]
}

/** 后台任务的输出（只给最后一段） */
export interface TaskOutput {
  output: string
  truncated: boolean
}
