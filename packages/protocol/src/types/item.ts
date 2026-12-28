import type { EngineId } from './base'
import type { Question } from './approval'
import type { ChannelOrigin, FileAttachment, ImageAttachment, TurnOutcome } from './session'
import type { TurnUsage } from './usage'

export type ItemStatus = 'running' | 'completed' | 'failed' | 'declined' | 'interrupted'

/** 显示时去掉的外层 shell（Codex 命令）：line 原始整行，shell 外壳名（小写、无 .exe：powershell / pwsh / bash / sh / zsh / cmd …），extra 引出脚本的开关以外的参数 */
export interface CommandWrapper {
  line: string
  shell: string
  extra: string[]
}

export interface FileChange {
  path: string
  /** 编辑输入的新内容片段，用于编辑器定位；旧记录可能缺失。 */
  newText?: string
  kind: 'add' | 'update' | 'delete'
  /** unified diff 的正文（@@ 行和 +/-/空格 开头的行，没有文件头）；拿不到时为空字符串 */
  diff: string
  added: number
  removed: number
}

export interface TodoStep {
  text: string
  status: 'pending' | 'in_progress' | 'completed'
}

export type ToolKind = 'read' | 'search' | 'web' | 'mcp' | 'task' | 'other'

/** 报错提示的归类：界面据此给一键按钮、侧栏给状态图标（覆盖按文字猜的老办法）；overflow 是上下文超限 */
export type NoticeErrorKind = 'auth' | 'balance' | 'route' | 'busy' | 'overflow'

/**
 * 报错提示的结构化信息，引擎在认出 API 报错时填：kind 归类（认不出就没有）、code 引擎给的原始错误代码、status HTTP 状态码。
 * 没有这个字段的（旧会话、旧引擎）界面按文字猜
 */
export interface NoticeError {
  kind?: NoticeErrorKind
  code?: string
  status?: number
}

/** 后台任务结束提示的结构化信息；label 是任务说明（可能为空），summary 是结束时的摘要 */
export interface NoticeTask {
  toolUseId?: string
  /** 子智能体自己的 id（追踪里的 AgentRun.id）；点完成小框直接打开它的对话。老记录、其他类型没有 */
  agentId?: string
  kind: 'agent' | 'workflow' | 'bash' | 'monitor' | 'remote_agent'
  status: 'completed' | 'failed' | 'stopped'
  label: string
  summary?: string
}

/**
 * 额度用完自动换了账号（docs/ui/engine-accounts-claude.md §3）：界面按它拼文字、给「换回去」「关闭自动切换」按钮；
 * text 里仍有一句完整的中文，给旧版本、手机端、搜索和引擎接力用
 */
export interface NoticeAccountSwitch {
  sessionOnly?: boolean
  engine: 'codex' | 'claude'
  /** 原账号 id */
  from: string
  /** 换到的账号 id */
  to: string
  /** 邮箱或备注；账号被移除后也能显示 */
  fromName: string
  toName: string
  /** 用完的是哪个窗口；不知道为 null */
  window: 'five_hour' | 'seven_day' | null
  /** 原账号恢复时间（毫秒）；不知道为 null */
  resetsAt: number | null
  /** 换之前读到的换到的账号还剩多少（百分比，docs/ui/feature-gaps-batch3.md §1）；读不到、旧提示没有 */
  toLeft?: number | null
}

/**
 * 额度用完、开着自动换账号，但别的账号换之前一个个读过都不能用（docs/ui/feature-gaps-batch3.md §1）：
 * 每个账号为什么不行。expired 已登出、used 也用完了（resetsAt 几点恢复）、error 读不到
 */
export interface NoticeAccountsBlocked {
  engine: 'codex' | 'claude'
  accounts: Array<{ id: string; name: string; reason: 'expired' | 'used' | 'error'; resetsAt: number | null }>
}

/** 服务方把模型换掉了（docs/ui/feature-gaps-batch3.md §3）：选的、实际返回的、来源（平台 / 自定义接口名）；stopped：按设置停下了这一轮 */
export interface NoticeModelSwap {
  requested: string
  actual: string
  source: string
  stopped: boolean
}

/**
 * 订阅额度都用完、自动改用平台的提示（docs/ui/engine-accounts.md §5.2）：界面按它拼文字、给「换回订阅」「关闭自动改用平台」。
 * back：额度恢复后已经换回了订阅
 */
export interface NoticePlatformFallback {
  engine: 'codex' | 'claude'
  kind: 'platform' | 'back'
  /** 用完的订阅账号（邮箱或备注） */
  fromName: string
  /** 改用的线路名和模型 */
  group: string
  model: string
  /** 改用平台前的模型（换回订阅用）；null 是引擎默认 */
  selfModel: string | null
  /** 用完的是哪个窗口；不知道为 null */
  window: 'five_hour' | 'seven_day' | null
  /** 订阅额度恢复时间（毫秒）；不知道为 null */
  resetsAt: number | null
}

/** 分支合并卡片的内容（docs/ui/branch-merge.md §5.2） */
export interface NoticeBranchMerge {
  /** 分支会话 id 和标题 */
  sessionId: string
  title: string
  /** 带回来的摘要；只合并了代码时为 null */
  summary: string | null
  /** 代码：committed 压成一个提交、applied 放进了工作区、none 没有代码要合并（同目录或没改动）、skipped 没合并代码 */
  code: 'committed' | 'applied' | 'none' | 'skipped'
  /** 压成一个提交时的提交信息 */
  commitMessage?: string | null
  files: {
    path: string
    status: 'added' | 'modified' | 'deleted'
    additions: number | null
    deletions: number | null
  }[]
  /** 合并时删了副本和分支 */
  copyRemoved: boolean
  gitBranch: string | null
}

/** 自动审核对这一步的判断（docs/ui/codex-auto-review.md）；overridden：用户点了「仍要执行」 */
export interface ItemReview {
  status: 'reviewing' | 'approved' | 'denied' | 'timedOut' | 'aborted'
  risk?: 'low' | 'medium' | 'high' | 'critical'
  rationale?: string
  overridden?: boolean
  /** 无感的显示（Claude 的自动模式）：拦下只写一行淡字，点开才看原因，没有「仍要执行」 */
  quiet?: boolean
}

export type Item = ItemVariant & {
  /**
   * 大字段（图片数据、长输出）在内存里截掉了，要完整内容时按 id 从磁盘读回（itemCut.ts、Store.body、engine:item）。
   * 永不写盘：写条目文件前 Store 先补全，补不全就不写
   */
  cut?: true
  /** 命令 / 工具的 output 只留了头尾（cutItem）：原来的字符数（UTF-16 长度）；没截 output 时没有。同样永不写盘 */
  cutChars?: number
}

type ItemVariant =
  | {
      kind: 'user'
      id: string
      text: string
      attachments?: ImageAttachment[]
      /** 带的文本文件（text 是用户写的话，不含文件内容） */
      files?: FileAttachment[]
      createdAt: number
      turnId?: string
      mode?: 'normal' | 'guidance'
      /** 处理这条消息的引擎（跨引擎接力）；旧条目没有，按会话当前引擎处理 */
      engine?: EngineId
      /** 连接中断后宿主自动发的「继续」是第几次重连：界面显示成一行小字，不当成用户说的话 */
      reconnect?: number
      /** 这条「继续」是限流 / 额度用完后到点自动发的（docs/ui/rate-limit-resume.md）：开始等的时间和到点的时间（毫秒） */
      limit?: { since: number; at: number }
      /** 发送失败后用户点了「关掉」：没送到，留在对话里变淡，标「未送达」 */
      dismissed?: boolean
      /** 在终端（TUI）模式里发出的用户消息（docs/ui/tui-toggle.md §5.4） */
      source?: 'tui'
      origin?: ChannelOrigin
    }
  /** 助手回复，Markdown；questions 为异步提问（如 Codex request_user_input_async）附带的结构化问题，不阻塞当前轮次 */
  | {
      kind: 'assistant'
      id: string
      text: string
      status: ItemStatus
      questions?: Question[]
      /** 回复生成时是否把数值表格增强为图表，切换偏好不重排历史。 */
      visualTables?: boolean
    }
  /**
   * 思考过程，界面默认折叠。durationMs：引擎算好的思考用时（Codex 的思考条目要等想完才发，界面自己计时只有 0 秒）；
   * 没有时界面按亲眼看到的运行时间算
   */
  | { kind: 'reasoning'; id: string; text: string; status: ItemStatus; durationMs?: number }
  | {
      kind: 'command'
      id: string
      command: string
      /** Codex 命令显示时去掉了外层 shell：原始整行和外壳信息；没拆过（或旧数据）没有 */
      wrapper?: CommandWrapper
      /** 命令说明（Claude 的 description），可能没有 */
      description: string | null
      output: string
      exitCode: number | null
      status: ItemStatus
      /** 是哪个子智能体调用的（名字）；主智能体调用时没有 */
      subagent?: string
      /** 派出这个子智能体的 Agent 工具调用 id（对应智能体追踪的 AgentRun.toolUseId，docs/ui/subagent-changes.md §2.3） */
      subagentCall?: string
      /** 后台子智能体的工具：这一轮结束时还在跑，不跟着这一轮收尾 */
      background?: boolean
      review?: ItemReview
      /** 命中了像素星空记的「始终允许」规则，没问就放行（docs/ui/always-allow-scopes.md） */
      autoAllowed?: import('./approval').AutoAllowed
    }
  | {
      kind: 'file_change'
      id: string
      changes: FileChange[]
      status: ItemStatus
      subagent?: string
      subagentCall?: string
      background?: boolean
      review?: ItemReview
    }
  | {
      kind: 'tool'
      id: string
      tool: ToolKind
      /** 原始工具名，例如「Read」「mcp__github__search」 */
      name: string
      /** 一行摘要，例如文件路径、搜索词、网址 */
      title: string
      output: string
      status: ItemStatus
      subagent?: string
      subagentCall?: string
      background?: boolean
      review?: ItemReview
      /** 结果里的图片（例如 Read 了一张图片），有大小上限；超出的只在 output 里留「[图片]」 */
      images?: ImageAttachment[]
      /** 命中了像素星空记的「始终允许」规则，没问就放行（docs/ui/always-allow-scopes.md） */
      autoAllowed?: import('./approval').AutoAllowed
    }
  | {
      kind: 'todo'
      id: string
      steps: TodoStep[]
      /** 上一轮没做完、这一轮开了新清单的步骤：不算进这一轮的进度（docs/ui/progress-card.md §11） */
      carried?: TodoStep[]
      status: ItemStatus
      /** 这一轮里清单改了几次（同一轮的多次更新合成一行时才有，至少 2） */
      updates?: number
      /**
       * 每一步从哪里开始（reduce 按更新先后记下，docs/ui/auto-fold.md §3）：step 是进行中的那一步，null 表示没有进行中的；
       * afterItemId 是它开始时最后一条条目的 id。清单合成一行后没有别的办法知道工具调用属于哪一步
       */
      stepMarks?: { step: string | null; afterItemId: string | null }[]
    }
  /** detail：引擎给出的原始报错详情（附加说明、错误类型、HTTP 状态码等），界面默认折叠 */
  /**
   * task：后台任务（子智能体、编排、后台命令……）结束的提示带的结构化信息，界面据此画完成小框（docs/ui/subagent-box.md §4.4）；
   * 没有这个字段的（旧会话、旧引擎）只显示 text
   */
  | {
      kind: 'notice'
      id: string
      level: 'info' | 'warn' | 'error'
      text: string
      detail?: string | null
      task?: NoticeTask
      error?: NoticeError
      /** 提示右边的按钮（接着引擎自己的会话：加载更早的 / 补上终端里新聊的 N 轮）；count 是轮数 */
      action?: { kind: 'native-earlier' | 'native-sync'; count: number }
      /** 额度用完自动换了账号 */
      account?: NoticeAccountSwitch
      /** 额度用完想换账号，别的账号都不能用 */
      blocked?: NoticeAccountsBlocked
      /** 订阅额度都用完、自动改用了平台（或恢复后换回了订阅） */
      fallback?: NoticePlatformFallback
      /** 服务方换了模型 */
      swap?: NoticeModelSwap
      /** 合并回来的分支（docs/ui/branch-merge.md §5.2）：显示成「分支合并」卡片 */
      merge?: NoticeBranchMerge
    }
  /**
   * 压缩上下文（docs/ui/compaction.md）：进行中显示动画和计时，结束后显示「压缩前 → 压缩后」和用时。
   * trigger：手动 /compact 还是自动；引擎没说时为 null。几个大小、用时拿不到时为 null
   */
  | {
      kind: 'compaction'
      id: string
      status: ItemStatus
      trigger: 'manual' | 'auto' | null
      startedAt: number
      durationMs: number | null
      preTokens: number | null
      postTokens: number | null
      error?: string | null
      /** 经过本机网关时的汇总（详情里显示）：实际请求的模型、首字用时、摘要输出的 token、一共发了几次请求 */
      model?: string | null
      firstTokenMs?: number | null
      outputTokens?: number | null
      requests?: number
      /** oh-my-pi 的交接（/handoff，docs/omp-engine.md §13.2）：代替前面历史的那份交接文档；还在写、没写成时是空的 */
      handoff?: string
    }
  /** 一轮结束后的统计（耗时、token、费用、模型），显示在这一轮回复下方（docs/ui/usage.md §4） */
  | { kind: 'turn_stats'; id: string; turnId: string; outcome: TurnOutcome; usage: TurnUsage }

export type ItemKind = Item['kind']
