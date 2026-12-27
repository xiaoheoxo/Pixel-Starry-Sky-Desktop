// 协作频道的数据类型（docs/ui/channels.md §9，Phase B 的改动见 docs/ui/channels-phase-b.md §10.1）。
// 主进程（main/core/channels/）和渲染层共用；演示数据（mock/channels.ts）只填界面要用的字段。
import type { CheckRun } from './checks'
import type {
  ApprovalRequest,
  CostState,
  Effort,
  EngineId,
  FileAttachment,
  FileChange,
  ImageAttachment,
  Item,
  PeekScope,
  SearchFragment,
  SessionSettings,
  TodoStep,
} from '@pixelsky/protocol'

export type ChannelAgentStatus = 'idle' | 'running' | 'waiting' | 'offline'

/** 频道的提醒级别（docs/ui/channels-local-ai.md §3.1 #13） */
export type ChannelNotify = 'all' | 'important' | 'mute'

/** 一步做的事：只留显示要用的字段（和对话里工具行的说法一样） */
export type ChannelStepBody =
  | (Pick<Extract<Item, { kind: 'command' }>, 'kind' | 'command' | 'description'> & {
      /** 非 0 退出的退出码 */
      exitCode?: number
    })
  | { kind: 'file_change'; changes: Array<Pick<FileChange, 'kind' | 'path' | 'added' | 'removed'>> }
  | Pick<Extract<Item, { kind: 'tool' }>, 'kind' | 'tool' | 'name' | 'title'>

/**
 * 任务卡上「正在做什么」的一步（docs/ui/channels-live-activity.md）。
 * at 是主进程第一次看到这一步的时间（条目本身不带时间），endedAt 是第一次看到做完的时间
 */
export type ChannelStep = {
  id: string
  at: number
  running: boolean
  /** 失败或被拒绝 */
  failed?: boolean
  /** 没做完就断了（被打断、断线重连）：不算失败，也不算做完 */
  stopped?: boolean
  endedAt?: number
  /** 子智能体这一步：它最近在做什么（它自己的工具调用不单独算一步） */
  inner?: ChannelStepBody
} & ChannelStepBody

/** 两步之间在等什么：看结果、准备下一步、思考（和对话状态行的 waitingFor 同一套） */
export type ChannelWait = 'result' | 'next' | 'thinking'

/** 进行中的任务在做什么：最近几步（先后顺序）、AI 最近说的一句 */
export interface ChannelActivity {
  steps: ChannelStep[]
  say: { text: string; at: number } | null
  /** 计划当前这一步的文字 */
  plan?: string | null
  /** 两步之间在等什么、从什么时候开始；有步骤在跑时不看它 */
  wait?: { kind: ChannelWait; at: number } | null
}

// ── Phase C：多人团队（docs/ui/channels-phase-c.md §5.3） ──

export type TeamRole = 'owner' | 'member' | 'observer'
/** 团队频道里别人 @ 我的 AI 成员时：approve = 要我同意（默认）；team = 团队成员可直接派活 */
/**
 * 团队频道里 AI 成员的派活规则（docs/multica-learn.md §4、§11.3）：owner 只有我（别人 @ 只当文字）、approve 要我同意（默认）、
 * listed 指定的人直接派（其余要同意）、team 团队成员都能直接派
 */
export type AgentPolicy = 'owner' | 'approve' | 'listed' | 'team'

export interface TeamMemberInfo {
  /** owner key（u:123 / e:邮箱），也是团队频道里的成员 id */
  id: string
  role: TeamRole
  online: boolean
  /** 毫秒时间戳 */
  lastSeenAt: number | null
  email?: string
}

export interface TeamInviteInfo {
  id: string
  email: string
  role: Exclude<TeamRole, 'owner'>
  expiresAt: number
}

export interface TeamInfo {
  id: string
  name: string
  /** 我的角色 */
  role: TeamRole
  members: TeamMemberInfo[]
  /** 待接受的邀请；只有所有者能看到 */
  invites: TeamInviteInfo[]
  /** 主人不在线时排队的活最多等几小时（1 / 6 / 24 / 72，docs/multica-learn.md §2）；旧云端没有 */
  queueGraceHours?: number
}

/** 别人邀请我（频道页最上面的邀请卡） */
export interface PendingInvite {
  id: string
  teamId: string
  teamName: string
  /** 邀请人的显示名 */
  inviter: string
  role: Exclude<TeamRole, 'owner'>
  expiresAt: number
}

/** signed-out 没登录；unavailable 云端没有团队接口（404）；offline 连不上、正在重试 */
export type TeamsConnection = 'signed-out' | 'unavailable' | 'connecting' | 'online' | 'offline'

export interface HumanMember {
  id: string
  kind: 'human'
  name: string
  /** 当前用户自己 */
  you?: boolean
  role?: TeamRole
  /** Phase C：平台用户（owner key） */
  userId?: string
  /** Phase C：团队成员才有 */
  online?: boolean
  lastSeenAt?: number | null
}

/**
 * AI 成员派活时用的会话设置；没写的用引擎默认值。额度来源（docs/ui/channels-local-ai.md §3.1 #1）：
 * 自有账号可用 subscription 固定本机订阅；platform 是像素星空平台（分组 + 账号），provider 是自定义接口，两个不能同时有。
 * effort / fast / ultracode 不写 = 跟随引擎设置里的默认（docs/ui/channels-pipeline.md 第 19 项）
 */
export type AgentSettings = Partial<
  Pick<
    SessionSettings,
    'model' | 'effort' | 'permissionMode' | 'platform' | 'provider' | 'subscription' | 'fast' | 'ultracode'
  >
>

/** AI 成员的配置（全局，可以加进多个频道；docs/ui/channels-phase-b.md §2.2），存在 members.json */
export interface AgentConfig {
  id: string
  name: string
  engine: EngineId
  /** 'local' 或 ssh-…（D055）；和 projectId 的机器前缀一致 */
  machineId: string
  projectId: string
  /** 项目的 Git 副本；null 是主工作树 */
  copyId: string | null
  settings: AgentSettings
  /** 职责说明，每次派活都带上 */
  instructions: string
  /** per-task：每项活新开会话；shared：一直用同一个会话 */
  mode: 'per-task' | 'shared'
  /** mode=shared 时用的会话 */
  sharedSessionId: string | null
  /**
   * 每项活一个 Git 副本（docs/ui/channels-local-rest.md §3.1）：只在 mode=per-task、本机成员、没绑 copyId 时生效；
   * 活做完卡片上可以查看改动、合并回去、开 PR。没写是关
   */
  copyPerTask?: boolean
  /**
   * 同一个目录里别的成员有活在做时（docs/multica-learn.md §10、§11.2）：queue 排队等（没写按这个）、
   * copy 给这张卡建 Git 副本并行（建不了照排队）、together 照常一起跑
   */
  sameDir?: SameDirPolicy
  /**
   * 在哪干活：没写是跟着频道（派活时在频道工作区的主目录开会话，频道没设工作区时用 projectId）；
   * true 是一直在自己的项目里。绑了副本、从已有会话加入的、远程成员总是在自己的项目里
   */
  pinDir?: boolean
  /**
   * 从已有的会话加入频道的成员（docs/ui/import-collab.md 第 5 项②）：sharedSessionId 是你自己开的那个会话，
   * 频道派来的活就在里面接着做；没写是频道自己建的成员
   */
  bound?: boolean
  /**
   * 这个成员能用的扩展（docs/ui/channels-collab-v2.md §5）：没写或 null 是跟随全局（设置 › 扩展里开着的都用）；
   * only 是只用列出的扩展（MCP、技能、插件的 id），没列的这个成员的会话里不挂。频道工具（pixelsky_channel）总是有
   */
  tools?: AgentTools | null
  /** 头像（docs/ui/channels-side-panels.md §3.1）；没写是引擎图标 */
  avatar?: AgentAvatar
  /** 花费守则（docs/ui/member-page.md §2.3）；没写是不限 */
  limits?: AgentLimits
  /** 「今天放开」那天（本机日期 YYYY-MM-DD）：这天不再按每天上限拦；只由 liftCap 写，saveMember 不收 */
  capLiftedOn?: string
  createdAt: number
}

/** 成员的花费守则（docs/ui/member-page.md §2.3）。只管本机成员；不报花费的引擎走平台线路才管（shared/channels/memberLimits.ts） */
export interface AgentLimits {
  /** 每天花费上限（美元，本机时间 0:00 分天）：到了以后手上这项做完，后面的排着，第二天 0:00 自动开始 */
  dailyUsd?: number
  /** 花到上限的 80% 时在它干活的频道里提醒一次；没写是开 */
  warnAt80?: boolean
}

export type SameDirPolicy = 'queue' | 'copy' | 'together'

export type AgentAvatarStyle = 'engine' | 'letter' | 'gradient' | 'icon' | 'emoji' | 'pixel'
/** 清单和校验在 shared/channels/avatar.ts */
export interface AgentAvatar {
  style: AgentAvatarStyle
  /** AVATAR_COLORS 里的键 */
  color: string
  /** letter / gradient：最多 2 个字；空 = 名字第一个字 */
  text?: string
  /** icon：AVATAR_ICONS 里的键 */
  icon?: string
  /** emoji：AVATAR_EMOJIS 里的一个 */
  emoji?: string
  /** pixel：第几张图案，1–6 */
  seed?: number
}
/** 这个频道里每个 AI 成员手上的活（只有本机频道给；键是成员 id） */
export interface ChannelAgentLoad {
  running: boolean
  waiting: boolean
  queued: number
}

/** 「每项活一个 Git 副本」是否生效：只在每项活新开会话、本机成员、没绑副本时（派活和「和谁共用目录」用同一个判断） */
export const usesTaskCopies = (c: Pick<AgentConfig, 'copyPerTask' | 'mode' | 'machineId' | 'copyId'>): boolean =>
  c.copyPerTask === true && c.mode === 'per-task' && c.machineId === 'local' && !c.copyId

/** 成员跟着频道换目录（派活时在频道工作区主目录开会话）：没固定、本机、没绑副本、不是从已有会话加入的 */
export const followsChannel = (c: Pick<AgentConfig, 'pinDir' | 'machineId' | 'copyId' | 'bound'>): boolean =>
  c.pinDir !== true && c.machineId === 'local' && !c.copyId && c.bound !== true

/** 成员只用这些扩展（id 来自设置 › 扩展里像素星空管理的条目） */
export interface AgentTools {
  mode: 'only'
  ids: string[]
}
/** 只用这些扩展时最多勾这么多个 */
export const AGENT_TOOLS_MAX = 100

export interface AgentMember {
  id: string
  kind: 'agent'
  name: string
  engine: EngineId
  model: string | null
  /** 'local' 或 ssh-…（D055） */
  machineId: string
  /** 机器显示名 */
  machine: string
  /** 项目显示名 */
  project?: string | null
  status: ChannelAgentStatus
  /** 当前任务标题 */
  task?: string | null
  /** 当前任务的会话 */
  sessionId?: string | null
  /** Phase C：AI 成员属于哪个真人（owner key） */
  ownerId?: string
  /** Phase C：团队频道里的 ta_…（和 id 相同） */
  teamAgentId?: string
  /** Phase C：主人的显示名（别人的 AI 成员显示「· 林夏的」） */
  ownerName?: string
  /** Phase C：是我自己的 AI 成员（本机频道里的成员都是） */
  mine?: boolean
  /** Phase C：别人 @ 它时要不要我同意 */
  policy?: AgentPolicy
  /** policy 是 listed 时能直接派活的人（团队成员 id） */
  allow?: string[]
  // 以下只有真实数据才有（主进程按任务汇总后推过来）
  config?: AgentConfig
  /** 当前任务之外还在排队的活 */
  queued?: number
  /** 成员配置有问题（项目不存在等），派活会直接失败 */
  warning?: string | null
  /** 最近一项结束的活 */
  last?: { status: ChannelTaskStatus; at: number } | null
  /** 最近 30 天（日历日，和用量页一致）；days 是每天结束了几项，30 格，最后一格是今天 */
  stats?: { total: number; done: number; failed: number; stopped?: number; days?: number[] }
  /** 最近 30 天和今天的用量、耗时（毫秒，每轮 durationMs 之和；docs/ui/channels-local-rest.md §3.2）；算不到时没有 */
  usage?: { month: FlowUsage; today: FlowUsage; ms: number } | null
  /** 和这些成员用同一个工作目录（同时改文件可能冲突） */
  sharesDirWith?: string[]
  /** 从已有会话加入的成员：绑定的会话（标题是会话现在的标题；会话被删了是 null） */
  boundSession?: { id: string; title: string } | null
  /** 头像：界面一律读这个，不读 config.avatar（演示成员、团队里别人的成员没有 config）；null / 没写是引擎图标 */
  avatar?: AgentAvatar | null
}

export type ChannelMember = HumanMember | AgentMember

/** 频道工作区里的一个文件夹（docs/ui/channel-workspace.md）：AI 成员能进的目录，带一句用途；只读的只看不改 */
export interface ChannelFolder {
  path: string
  note?: string | null
  readOnly?: boolean
}

/** 成员在这个频道里负责什么（docs/ui/channel-workspace.md）：派活时带上，不改成员自己的职责 */
export interface ChannelRole {
  duty?: string | null
}

export interface Channel {
  id: string
  name: string
  topic: string | null
  /** 工作区主目录的显示名：项目名，没登记成项目时是文件夹名 */
  project?: string | null
  /** 工作区主目录对应的项目，没登记时 null：添加 AI 成员时预选（只有真实数据有） */
  projectId?: string | null
  /** 工作区文件夹，第一个是主目录（只有本机频道有）；没设过时是默认项目的文件夹 */
  folders?: ChannelFolder[]
  /** 成员在这个频道里负责什么（键是成员 id，只有本机频道有） */
  roles?: Record<string, ChannelRole>
  /** local = 本机 AI 协作；team = 团队频道（Phase C） */
  scope: 'local' | 'team'
  /** 频道说明：每次派活都带上（docs/ui/channels-local-ai.md §3.1 #9；只有本机频道有） */
  notes?: string | null
  /** 置顶的消息 id（先后顺序），派活时作为资料带上 */
  pinned?: string[]
  /** 关联的本机对话 id（先后顺序）：只留标题和简要信息，派活时带索引并允许用 session_read 读原文 */
  linkedSessions?: string[]
  /** 这个频道的系统提醒（§3.1 #13）：全部 / 只提醒要我处理的（等你确认、失败）/ 不提醒；没写是全部 */
  notify?: ChannelNotify
  /** 归档的时间（§3.1 #11）：收进列表底部「已归档」，只读，可恢复；没归档是 null / 没写 */
  archivedAt?: number | null
  /**
   * 团队频道的「我的协作」（docs/ui/channels-unify.md §7.2）：这份只有我的频道挂在哪个团队频道下面（不单独进列表）；
   * sideMirror：AI 成员的结果、流程的开始和结束发不发到团队频道
   */
  sideOf?: string | null
  sideMirror?: boolean
  /** 团队频道一条消息能带的附件（docs/ui/channels-unify.md §9）；没写是云端还不支持，输入框不给加附件 */
  attach?: ChannelAttachLimits
  /** 允许 AI 成员互相派活（docs/ui/import-collab.md 第 5 项①，§3.2 #4）：AI 回复里的 @成员 会派活；没写是关 */
  relay?: boolean
  /** 互相派活什么时候停下等你（docs/ui/relay-limits-mockup.html）；没写按「标准」 */
  relayRules?: RelayRules
  /** 频道最近 30 天的用量合计（按任务卡记下的轮次算；只有本机频道有） */
  usage?: FlowUsage | null
  /** 审查打回上限（docs/ui/channels-local-rest.md §3.3 d）：同一步被打回这么多次后停下等你；没写按 3，只影响之后新建的流程 */
  maxRejects?: number
  /** 进行中的活多久没新动静就提醒（分钟）；没写按 15 */
  stalledMinutes?: number
  /** 牵头成员（docs/ui/channels-pipeline.md §8.3）：不带 @ 的需求由它接手；null / 没写是不启用 */
  lead?: string | null
  /** 不带 @ 的话默认交给谁（docs/ui/channels-simplify.md §5.2）；null / 没写是牵头（没设牵头就没人接） */
  replyTo?: ChannelReplyTo | null
  /**
   * 不带 @ 的消息里一件简单的活，牵头直接派给职责最合适的成员（docs/ui/channels-auto-route.md）；
   * false：都拆成流程草稿（原来的做法）。没写按开
   */
  leadRoute?: boolean
  /** 牵头经手的活，成员交回结果（没 @ 别人）时叫牵头决定下一步（docs/multica-learn.md §11.2）；没写按开 */
  leadWake?: boolean
  /** 牵头只分派和协调、不自己改文件（只是提示词里的一句）；没写按关 */
  leadDispatchOnly?: boolean
  /** 牵头派活自动放行（docs/ui/channels-lead-auto-approve.md）：生效的规则（全局一律人工复核时 on 是 false）；只有本机频道有 */
  leadAuto?: LeadAutoRules
  /** 仅本机频道的当前牵头可以回顾其他会话。更换牵头后重新授权。 */
  leadReview?: LeadReviewRules
  /** 这个频道设过自动放行（升级前的频道没设过：设了牵头时提示一次可以打开） */
  leadAutoSet?: boolean
  /** @ 一个 AI 派新活时先让它出计划，商量好、点开工才动手；默认由成员自主决定 */
  planFirst?: boolean
  /** 每天定时运行的流程（§10.3），只有本机频道 */
  schedules?: FlowSchedule[]
  /** 事项唤醒（docs/multica-learn.md §11.6），只有本机频道：活着的和最近结束的 */
  wakeups?: ChannelWakeup[]
  /** 主动提醒的规则开关（docs/ui/channels-collab-v2.md §6）；没写的按默认（shared/channels/alerts.ts） */
  alerts?: Partial<Record<ChannelAlertRule, boolean>>
  /** 每日简报几点发（0–23，默认 9） */
  digestHour?: number
  /** Phase C：团队频道属于哪个团队 */
  teamId?: string
  memberIds: string[]
  unread: number
  /** 未读里有人 @你 */
  mentioned?: boolean
  createdAt: number
  /** 最后一条消息的时间，列表按它排序（只有真实数据有） */
  lastAt?: number
  /** 只列手上有活的 AI 成员（键是成员 id）；只有本机频道有，团队频道退回用成员的全局状态 */
  load?: Record<string, ChannelAgentLoad>
}

/** approval：团队频道里等 AI 成员的主人同意（Phase C §4.2） */
export type ChannelTaskStatus = 'queued' | 'approval' | 'running' | 'waiting' | 'done' | 'failed' | 'stopped'

interface ChannelMessageBase {
  id: string
  channelId: string
  /** 毫秒时间戳 */
  at: number
}

/** 从消息通道（QQ、微信）发进来的（docs/ui/one-click-connectors.md）：哪个平台、最初那条消息的 id；由它引出的流程和任务都带着 */
export interface ChannelChatOrigin {
  via: 'qq' | 'wechat'
  root: string
}

export interface ChannelTextMessage extends ChannelMessageBase {
  kind: 'message'
  chat?: ChannelChatOrigin
  authorId: string
  text: string
  format: 'plain' | 'markdown'
  replyToId?: string | null
  mentions?: string[]
  /** AI 成员发回的任务结果：对应的任务卡 */
  taskId?: string | null
  /**
   * 讨论串（docs/ui/channels-collab-v2.md §3）：发在哪张任务卡 / 哪条消息的串里；有这个字段的消息不在主时间线显示，
   * 只在串里。任务结果（taskId）仍在主时间线，串里也列出来
   */
  threadId?: string | null
  /** AI 成员用频道工具 task_propose 提议的派活（§1）：要你点「派出去」才派 */
  proposal?: ChannelProposal | null
  /** AI 成员用 member_update / member_remove 提议改、移出成员（docs/ui/channels-member-tools.md）：要你点才生效 */
  memberChange?: ChannelMemberChange | null
  /** 主动提醒（docs/ui/channels-collab-v2.md §6）：系统发的，authorId 是 SYSTEM_AUTHOR */
  alert?: ChannelAlert | null
  /** 流程（docs/ui/channels-pipeline.md §4）：这条消息就是流程卡，步骤和状态都在这里 */
  flow?: ChannelFlow | null
  /** 全部步骤交付后由软件汇总的频道消息，replyToId 指向流程卡。 */
  flowReceipt?: true
  /** 带的图片和文件：消息里只有说明，图片数据和文件全文另存，按需用 channels:attachments 读 */
  attached?: ChannelAttachedMeta
  /** 频道里云端生图发的（docs/ui/channel-image-gen.md §3.1）：图在 attached 里，正文是提示词 */
  generated?: ChannelGenerated | null
  /** 事项唤醒（docs/multica-learn.md §11.6）：第一次叫时那条 @ 成员的系统消息、唤醒那一轮发回的结果 */
  wakeup?: ChannelWakeupTag | null
  /** 你的话成了追加要求（docs/ui/channels-collab-v2.md §3.1）：交给了哪个成员、算第几轮，气泡下面写「已交给」 */
  handed?: { memberId: string; round: number } | null
  /** 你不带 @ 的话成了对一份提案的补充（交给拆它的成员改）：气泡下写「已补充到」，点了跳到那张提案卡 */
  refined?: { messageId: string; title: string } | null
  /** 从对话发来的会话快照（docs/ui/feature-gaps-batch4.md §3）：卡片字段；全文是附件 snapshot.md。团队频道没有这个字段，藏在正文的标记里 */
  snapshot?: ChannelSnapshot | null
}

/** 会话快照卡（shared/channels/snapshot.ts 校验）：发送那一刻的静态内容，之后会话再变不跟 */
export interface ChannelSnapshot {
  v: 1
  /** 会话标题 */
  title: string
  /** 第几轮；整个会话时为 null */
  turn: number | null
  /** 整个会话一共几轮（整个会话时卡片写「共 N 轮」） */
  turns: number
  /** 问（截断） */
  question: string
  /** 答的开头（截断） */
  answer: string
  /** 改了几个文件、加减行数 */
  files: number
  added: number
  removed: number
  /** 源会话（远端会话带机器前缀）：发的人在这台电脑上点「从这里分叉」用 */
  sessionId: string
  /** 这一轮开头那条用户消息：分叉从它开始 */
  itemId?: string
}

/** 事项唤醒的条件（docs/multica-learn.md §11.6）：到某个时间（只一次）、定期检查、等某件事结束 */
export type WakeupFreq = 'hourly' | 'daily' | 'weekdays'
export type WakeupWhen =
  | { kind: 'at'; at: number }
  /** hourly 只用 minute；时间按这台电脑的时区（团队卡上的按挂规则的人的时区 tz，IANA 名） */
  | { kind: 'every'; freq: WakeupFreq; hour: number; minute: number; tz?: string }
  /** 盯的任务卡做完且产出检查跑完（failed / stopped：失败、停下也算）；盯的是流程卡时只认「全部交付」 */
  | { kind: 'ended'; failed?: boolean; stopped?: boolean }
export type WakeupKind = WakeupWhen['kind']

/** 消息、运行记录上的「唤醒」标记：哪条规则、什么条件 */
export interface ChannelWakeupTag {
  ruleId: string
  kind: WakeupKind
}

/**
 * 一条事项唤醒规则（docs/multica-learn.md §11.6）：盯着一张任务卡或流程卡，到点 / 那件事结束时叫一个 AI 成员。
 * 每条规则一张唤醒卡：第一次叫时派给成员（回复被盯的卡），以后都在这张卡上开下一轮；被盯的卡不动
 */
export interface ChannelWakeup {
  id: string
  /** 盯的卡：任务卡或流程卡（流程那条消息）的 id */
  on: string
  /** 叫谁（AI 成员 id） */
  memberId: string
  /** 唤醒卡：第一次叫时建 */
  card: string | null
  /** 谁挂的：SELF_ID，或 AI 成员 id（频道工具 schedule_wakeup） */
  by: string
  when: WakeupWhen
  /** 唤醒指令 */
  text: string
  /** 截止：定期检查到这里结束，等结束的最多等到这里；到某个时间的没有 */
  until: number | null
  /** 下次到点（绝对时间）；等结束的是 null */
  next: number | null
  /** 叫过几次 */
  fired: number
  /**
   * done：正常结束；expired：等到截止也没等到；cancelled：取消了或失效了（endNote 写原因）；
   * pending：团队卡上要叫的成员要主人同意，等主人同意一次（docs/multica-learn.md §12 第 11 问）
   */
  state: 'pending' | 'active' | 'done' | 'expired' | 'cancelled'
  endNote?: string | null
  /** 团队卡：要叫的成员的主人（等同意时由他同意，他也能取消） */
  owner?: string
  /** 等结束：挂规则时被盯的卡已经是结束的那一轮（轮次），这一轮不算 */
  sig?: string | null
  /** AI 挂的：挂的时候那张卡在哪条接力上、第几跳。唤醒卡接着算这条接力的跳数，换一张卡不会绕过防刷规则 */
  relay?: { chain: string; hop: number }
  createdAt: number
  /** 最近一次叫的时间 / 结束的时间 */
  lastAt?: number | null
}

/**
 * 挂 / 取消唤醒（channels:wakeup）：取消给 id（一条）或 on（这张卡上的全部，看板事项验收完时用，只有本机频道）；
 * approve：团队卡上等同意的规则，成员的主人同意（approve 为 false 是不同意）
 */
export type WakeupOp =
  | { op: 'add'; on: string; memberId: string; when: WakeupWhen; text: string; until?: number | null }
  | { op: 'cancel'; id?: string; on?: string }
  | { op: 'approve'; id: string; approve?: boolean }

/** 频道里云端生图的说明（消息上的一行小字） */
export interface ChannelGenerated {
  /** 分组名 */
  group: string
  size: string
  n: number
  quality: string
  /** 估价（美元）；这一档没配单价时 null */
  estimate: number | null
  /** 实扣（美元）：查到后补上；没查到一直没有 */
  cost?: number | null
  /** 放不进频道的张数（太大、超过上限） */
  dropped?: number
}

/** 频道里正在生成的图（docs/ui/channel-image-gen.md §3.1）：只在主进程内存里，界面在时间线底部画一行 */
export interface ChannelImagePending {
  id: string
  channelId: string
  /** 发在哪个讨论串里 */
  threadId: string | null
  prompt: string
  size: string
  n: number
  startedAt: number
  /** failed：失败了等你点「关闭」或「重试」 */
  status: 'running' | 'failed'
  error?: string | null
}

/** 流程里一步的类型：干活、审查某一步、汇总 */
export type FlowStepKind = 'work' | 'review' | 'summary'

/** 流程里一步的临时设置（第 20 项）：不写的跟随成员 */
export type FlowStepSettings = Partial<Pick<SessionSettings, 'model' | 'effort' | 'fast' | 'ultracode'>>

/** 一步交付里要用户拍板的一件事：问题、按钮选项、AI 建议哪项、用户已选的答案 */
export interface FlowDecision {
  q: string
  options: string[]
  suggested?: number
  answer?: string
}

/** 一步交付的内容（task_done） */
export interface FlowResult {
  summary: string
  /** 一句话交付摘要（交付气泡上只露这一句）；不填时用 summary */
  headline?: string
  /** 要点，一条一句（task_done 的 points）；细节多时 summary 只写一两句，展开的放这里 */
  points?: string[]
  files: string[]
  /** 还没做完、没验证到的（task_done 的 open） */
  open?: string[]
  /** 要用户拍板的事（task_done 的 decide），回执上带按钮 */
  decide?: string[]
  /** 结构化的待拍板项（带选项按钮和已选答案）；旧数据只有 decide 时由前端按文本解析 */
  decisions?: FlowDecision[]
  /** 审查步骤：通过 / 打回 */
  verdict?: 'pass' | 'reject'
  issues?: string[]
}

export interface FlowStep {
  id: string
  title: string
  memberId: string
  /** 这些步骤都交付了才开始 */
  deps: string[]
  kind: FlowStepKind
  /** kind 是 review：审哪一步 */
  target?: string | null
  settings?: FlowStepSettings | null
  /** 开始后对应的任务卡 */
  taskId: string | null
  /** asking：问了别的成员、在等回答；gated：交付了，等你确认（第 12 项） */
  status: 'pending' | 'running' | 'asking' | 'gated' | 'delivered' | 'failed' | 'stopped'
  /** 被审查打回过几次 */
  rejects: number
  result?: FlowResult | null
  /** 交付后先等你确认，再开始依赖它的步骤（第 12 项） */
  gate?: boolean
  /** 这一步用的 Git 副本（第 11 项，并行时才建）；分支名给汇合步骤合并用 */
  copy?: { id: string; branch: string; path: string } | null
  /** 汇合步骤因为主目录有你自己没提交的改动，改在副本里合并：要合并的那几步（步骤 id）；copy 是汇合副本 */
  mergeFrom?: string[]
  /** 汇合步骤：要合并的分支里，两步以上都改了的文件（steps 是步骤 id），最多 20 个 */
  overlap?: { path: string; steps: string[] }[]
  /** 这一步跑过的轮次（`会话 id:轮次 id`，§10.1），按它从用量记录里算这一步的 token 和花费；流程只有本机成员，不带机器前缀 */
  turns?: string[]
  /** 这一步的用量（主进程按 turns 算好缓存，用量记录变了再刷新） */
  usage?: FlowUsage | null
  /** 这一步用 user_ask 问你、还没回答的问题（status 是 asking） */
  question?: { text: string; at: number } | null
  /** 按模板拆的流程里这一步是干什么的：调研（交结论、不改代码）/ 写改动说明 / 按说明修改；没有就是手写的步骤 */
  role?: FlowStepRole | null
  /** 这一步要交付什么（一句话，卡片正文写它） */
  goal?: string | null
  /** 审查步骤：可选的，软件按改动大小决定叫不叫 AI 审（见 shared/channels/flowTemplate.ts reviewSkippable） */
  optional?: boolean
  /** 可选的审查被软件跳过了（检查通过、改动小） */
  skipped?: boolean
}

export type FlowStepRole = 'research' | 'brief' | 'change'

/** 流程模板：简单（直接修改）、标准（调研 → 修改）、复杂（并行调研 → 汇总 → 并行修改） */
export type FlowTemplate = 'small' | 'std' | 'big'

/** 拟计划的成员按模板填的空（成员都换成了 id）；换模板时软件按它重新展开步骤 */
export interface FlowTemplateFill {
  research: { title: string; goal: string; memberId: string }[]
  changes: { title: string; goal: string; memberId: string }[]
  /** 审核人；null 是不审 */
  reviewer: string | null
  /** 主 Agent（拟计划的成员）：几个调研步时由它写改动说明 */
  planner: string
  /** 改动说明那一步的标题 */
  briefTitle?: string
}

/** 一步（或几步加起来）的用量（docs/ui/channels-pipeline.md §10.1）：字段和用量页的 UsageTotals 同名 */
export interface FlowUsage {
  input: number
  cacheRead: number
  cacheWrite: number
  output: number
  /** 有费用的记录的费用合计（是下限：costKnown 小于 records 时显示「≥」） */
  costUsd: number
  costKnown: number
  /** 其中平台实扣的记录条数 */
  costActual?: number
  records: number
  /** 记下的轮次数；其中一条用量记录都没找到的（还没结束、中断了没记） */
  turns: number
  unrecorded: number
  /** 没有费用的记录各是什么原因 */
  why: Partial<Record<CostState, number>>
}

/** 流程停下的原因：失败、做完没交付、打回到上限、等回答超时、到护栏上限（第 13 项）、汇合前主目录有没提交的改动（第 11 项） */
export type FlowPause = 'failed' | 'no-delivery' | 'reject-limit' | 'ask-timeout' | 'limit' | 'dirty'

/** 流程的护栏（第 13 项）：null 不限 */
export interface FlowLimits {
  rounds: number | null
  minutes: number | null
  /** 已知花费上限（美元，§10.2）；只按有价格的部分算；没写 / null 不限 */
  costUsd?: number | null
}

/** 每天定时运行的流程（docs/ui/channels-pipeline.md §10.3） */
export interface FlowSchedule {
  id: string
  title: string
  /** 每天几点（本地时间，0–23） */
  hour: number
  /** 建定时那一刻的步骤快照 */
  steps: FlowStepInput[]
  /** 无人看着时三项都必须设 */
  limits: { rounds: number; minutes: number; costUsd: number }
  isolate?: boolean
  enabled: boolean
  /** 上次到点处理的时间（跳过、失败也算） */
  lastRunAt: number
  lastFlowMessageId: string | null
  /** 上次没开成的原因；成功时清空 */
  lastError?: string | null
}

/** 存定时时界面传来的（运行时的字段由主进程按 id 保留） */
export type FlowScheduleInput = Pick<FlowSchedule, 'title' | 'hour' | 'steps' | 'limits' | 'enabled'> &
  Partial<Pick<FlowSchedule, 'id' | 'isolate'>>

/** 分工提案的要点：聊出来定下的（by 是谁说的：成员 id 或 SELF_ID）和开工前还要人定的（required 没定完不能开工） */
export interface FlowBrief {
  goal: string
  /** suggested：拟计划的 AI 替你定的（界面标「建议」），by 是它 */
  facts: { k: string; v: string; by: string; suggested?: boolean }[]
  open: { q: string; required: boolean }[]
}

export interface FlowLand {
  status: 'pending' | 'merged' | 'conflict' | 'failed'
  branch: string
  /** 主目录路径（显示用） */
  path: string
  projectId: string
  files?: string[]
  error?: string
  commit?: string
}

/** 流程（docs/ui/channels-pipeline.md §4）：挂在一条文字消息上 */
export interface ChannelFlow {
  title: string
  /** planning：成员在拆；draft：等你确认 */
  status: 'planning' | 'draft' | 'running' | 'paused' | 'done' | 'stopped'
  /** limit：超的是哪一项；path：dirty 时是哪个项目的主目录 */
  paused?: { reason: FlowPause; stepId: string; limit?: 'rounds' | 'time' | 'cost'; path?: string } | null
  /** 从主目录分副本时主目录有你自己没提交的改动（项目路径）：没带进副本，流程卡上提示一次，不停下 */
  wip?: string | null
  /**
   * 汇合改在副本里做了：流程做完后把这个分支压成一个提交合并回主目录。pending 还没合（主目录有改动、没试过），
   * merged 合进去了，conflict 和主目录冲突（files），failed 别的原因（error）
   */
  land?: FlowLand | null
  steps: FlowStep[]
  /** 审查最多打回几次，超了停下 */
  maxRejects: number
  /** 发起这个流程的那条消息带的附件（消息 id）：每一步开工时都带上 */
  attach?: string[]
  /** 拆流程的成员和要求（status 是 planning 时）；auto：牵头成员按你不带 @ 的消息自动拆的（§8.3） */
  planner?: {
    memberId: string
    request: string
    taskId: string | null
    auto?: boolean
    /** 你 @ 它派的活：先出计划（planFirst） */
    mention?: boolean
    /** 牵头自动处理的那条消息（只拆出一步时按它直接派活） */
    sourceId?: string
    /** 拟计划这一轮用的模型、推理强度（在流程卡上换的）；不写跟随成员 */
    settings?: FlowStepSettings | null
    /** 拟计划期间你接着补充的原话（换人拟计划时交给新成员） */
    notes?: { from: string; text: string }[]
  } | null
  /** 拟计划的成员开工前一次问完的问题；answer 是你的回答（都答了才接着出计划） */
  questions?: { q: string; options: string[]; answer?: string }[] | null
  /** 你回答这些问题时在频道里发的那条消息（「1. …」）：界面把之后的计划排在它后面 */
  answersId?: string | null
  /** 成员之间问过的问题（算进接力规则） */
  asks?: { from: string; to: string; at: number }[]
  /** 护栏（第 13 项）；没写 = 不限（第二批之前的流程） */
  limits?: FlowLimits | null
  /** 护栏的计数起点：开始运行或上次继续时的时间和已用轮次 */
  since?: { at: number; rounds: number; cost?: number } | null
  /** 并行步骤用独立的 Git 副本（第 11 项）；没写 = 开 */
  isolate?: boolean
  /** 牵头 / 拆流程的成员交回的要点；草稿期间在频道里接着说会更新 */
  brief?: FlowBrief | null
  /** 按哪个模板拆的、拟计划的成员填的空（换模板时按它重新展开）；手写 / 自定义的流程没有 */
  template?: FlowTemplate | null
  fill?: FlowTemplateFill | null
  /** 提案第几版（拆流程的成员每交回一次加一） */
  rev?: number
  /** 牵头自动拆 / @ 先出计划的那一轮没做完就关掉的（不留空草稿）：卡上写明，error 是那一轮的错误 */
  planFailed?: { error: string | null } | null
}

/** 建 / 改流程草稿时的一步（channels:flow） */
export type FlowStepInput = Pick<FlowStep, 'id' | 'title' | 'memberId' | 'deps' | 'kind'> &
  Partial<Pick<FlowStep, 'target' | 'settings' | 'gate' | 'role' | 'goal' | 'optional'>>

/** 建 / 改草稿时一起改的流程设置 */
export interface FlowOptions {
  limits?: FlowLimits | null
  isolate?: boolean
}

/** 流程卡上的操作（channels:flow） */
export type FlowAction =
  | ({
      type: 'create'
      title: string
      steps?: FlowStepInput[]
      planner?: { memberId: string; request: string }
    } & FlowOptions)
  | ({
      type: 'update'
      messageId: string
      title?: string
      steps?: FlowStepInput[]
      brief?: FlowBrief
      /** 换了模板（步骤已按它展开好） */
      template?: FlowTemplate
    } & FlowOptions)
  | { type: 'start' | 'pause' | 'resume' | 'stop' | 'discard'; messageId: string }
  /** 人工关卡：通过，或打回（note 必填：要改什么） */
  | { type: 'gate'; messageId: string; stepId: string; decision: 'approve' | 'reject'; note?: string }
  /** 回答拟计划的成员一次问完的问题（按顺序，每个都要答） */
  | { type: 'answers'; messageId: string; answers: string[] }
  /** 换拟计划的成员、模型、推理强度：由它重新出计划（开工前） */
  | { type: 'replan'; messageId: string; memberId: string; settings?: FlowStepSettings | null }
  /** 回答一步用 user_ask 问你的问题 */
  | { type: 'answer'; messageId: string; stepId: string; text: string }
  /** 在交付消息上点按钮拍板（task_done 的 decide / decisions） */
  | { type: 'decide'; messageId: string; stepId: string; index: number; choice: string }
  /** 草稿里换一步的成员（执行人或一个审核人） */
  | { type: 'setMember'; messageId: string; stepId: string; memberId: string }
  /** 原卡改派。画布上的排队任务如果已经开工，不能沿用排队时的操作直接中断。 */
  | { type: 'reassignStep'; messageId: string; stepId: string; memberId: string; from: string; queued: boolean }
  /** 草稿里定一步的审核人（可以几个；空数组是不审） */
  | { type: 'setReviewers'; messageId: string; stepId: string; memberIds: string[] }
  /** 开工后删一步还没开始的：依赖它的改接它的上游，审它的一起删（shared/channels/flowEdit.ts） */
  | { type: 'removeStep'; messageId: string; stepId: string }
  /** 汇合在副本里做的流程做完后：把汇合分支合并回主目录（自动合不进去时点） */
  | { type: 'land'; messageId: string }

/** 系统消息（主动提醒、每日简报）的作者 */
export const SYSTEM_AUTHOR = 'system'

/** 主动提醒的规则（§6）：可能删掉别人的改动、等你回答太久、很久没进展、@ 了没人接、每日简报 */
export type ChannelAlertRule = 'conflict' | 'waiting' | 'stalled' | 'unclaimed' | 'digest' | 'costWarn' | 'costCap'

/** 一条主动提醒：open 还等你处理，done 处理过了（点了按钮或情况已经变了） */
export interface ChannelAlert {
  rule: ChannelAlertRule
  state: 'open' | 'done'
  taskId?: string | null
  /** conflict：被先暂停的那项活 */
  heldTaskId?: string | null
  /** costWarn / costCap：哪个 AI 成员花到了（docs/ui/member-page.md §2.3） */
  memberId?: string | null
  /** 同一件事只提醒一次：规则 + 任务 + 这个（审批请求 id、轮次等） */
  sig?: string
}

/** 提议的派活：给谁、做什么；open 等你决定，sent 已派出（taskId 是派出的卡），dismissed 不要了 */
/** AI 能改的成员设置（docs/ui/channels-member-tools.md §4）；null 是跟随默认 */
export interface MemberChangeFields {
  model?: string | null
  effort?: Effort | null
  instructions?: string
}

/**
 * 成员改动卡（docs/ui/channels-member-tools.md §2）：open 等你点；done 改了 / 移出了；dismissed 没采用；
 * stale 失效（why：replaced 被新的替代、changed 卡发出来后你改过、gone 成员不在了）；undone 改回去 / 加回来了
 */
export interface ChannelMemberChange {
  op: 'update' | 'remove'
  memberId: string
  /** update：发卡时的值和要改成的值，只含要改的几项 */
  from?: MemberChangeFields
  to?: MemberChangeFields
  reason: string
  state: 'open' | 'done' | 'dismissed' | 'stale' | 'undone'
  why?: 'replaced' | 'changed' | 'gone' | null
  /** 你在设置对话框里调整过再保存的：不能「改回去」 */
  adjusted?: boolean
  /** 改的是「一直用同一个会话」的成员：改之前那个会话的模型、强度（「改回去」时放回去） */
  session?: { id: string; model?: string | null; effort?: Effort | null }
  decidedAt?: number | null
}

export type MemberChangeAction = 'accept' | 'dismiss' | 'undo' | 'adjusted'

export interface ChannelProposal {
  /** 主 Agent 发起的异步任务，人工批准后仍能找到原任务。 */
  parentTaskId?: string
  assigneeId: string
  request: string
  state: 'open' | 'sent' | 'dismissed'
  /** 牵头的提议没自动派出、转回等你的原因（docs/ui/channels-lead-auto-approve.md）：完全放行的成员、一次超了、这小时用量到了、连续轮数到了、
   * 聊天里派来的活要交给聊天不能派的成员 */
  held?: 'full' | 'batch' | 'hour' | 'rounds' | 'chat' | null
  /** 自动放行直接派出的：时间线上不单独显示（任务卡上写了） */
  auto?: boolean
  taskId?: string | null
  /** 提议的成员手上那项活带的附件（消息 id）：派出去时一起带上 */
  attach?: string[]
}

/** 团队频道一条消息能带的附件：图片几张、文件几个、单张图多大、单个文件转成文字后多大（字节） */
export interface ChannelAttachLimits {
  images: number
  files: number
  imageBytes: number
  fileBytes: number
}

/** 消息带的附件说明（团队频道的内容存在云端，看的时候再取） */
export interface ChannelAttachedMeta {
  images: Omit<ImageAttachment, 'dataBase64'>[]
  files: Omit<FileAttachment, 'text' | 'tail'>[]
}

/** 消息带的附件全文 */
export interface ChannelAttachments {
  images: ImageAttachment[]
  files: FileAttachment[]
}

/** 派给 AI 成员的一项活；状态变化时原地更新，不追加新消息 */
export interface ChannelTask extends ChannelMessageBase {
  /** /回顾 专用的只读任务，不复用成员自己的会话。 */
  review?: boolean
  /** 交接请求已发出，原会话确认停止前仍由原成员负责。 */
  transferTo?: string | null
  /** 改派前的轮次仍计入原成员的用量。 */
  priorTurns?: Record<string, string[]>
  /** 仅关联本频道内由主 Agent 派出的子任务。 */
  parentTaskId?: string
  /** 主会话这一轮已经退出，仍有派活待确认或成员未交回。 */
  assignmentWait?: 'approval' | 'results' | null
  /** 仅用于展示，更新计划不创建流程、派活或改变执行权限。 */
  agentPlan?: TodoStep[]
  kind: 'task'
  /** 这项活还带着哪些消息的附件：交活的成员手上的、追加要求带的（run.attach 只管当前这一轮发什么） */
  attach?: string[]
  /** 聊天里派的（消息通道）：要确认的事和结果回到聊天 */
  chat?: ChannelChatOrigin
  authorId: string
  assigneeId: string
  title: string
  status: ChannelTaskStatus
  sessionId?: string | null
  summary?: string | null
  diff?: { added: number; removed: number } | null
  // 以下只有真实数据才有
  /** 派活的那条消息 */
  sourceMessageId?: string
  /** 第几轮，从 1 开始；追加要求、重试时加 1 */
  round?: number
  /** 失败原因（第一行） */
  error?: string | null
  /** 这一轮结束的原因代码（失败 / 过期时有，docs/multica-learn.md §2） */
  reason?: RunReason | null
  /** 跑过的每一轮（最多 20 条，旧的在前）；旧卡片没有 */
  runs?: ChannelRun[]
  /** stopped 的补充：cancelled = 还没开始就取消了；rejected = 主人没同意；expired = 排队太久过期（Phase C） */
  note?: 'cancelled' | 'rejected' | 'expired' | null
  /** 回复里「需要你决定：」那一行 */
  decision?: string | null
  /** 等你确认的请求（waiting 时）；同时有几项时是第一项 */
  request?: ApprovalRequest | null
  /** 同时等你确认的项数（AI 一次并行调用几个要审批的工具，docs/ui/approval-stack.md） */
  waitingCount?: number
  /** 进行中这一轮的计划进度 */
  progress?: { done: number; total: number } | null
  /** 进行中这一轮「正在做什么」：最近几步和 AI 最近说的一句（只在内存里，不写盘） */
  activity?: ChannelActivity | null
  /** 排队中：同一个成员前面还有几项活 */
  ahead?: number
  /** 机器断开了，重连后继续跟踪 */
  disconnected?: boolean
  /** 这一轮结束的时间 */
  /** 真正开始做的时间（不含排队，§8.2）；旧卡片没有 */
  startedAt?: number | null
  endedAt?: number | null
  /** Phase C：AI 成员的主人（owner key）；只有主人能同意、回答、打开会话 */
  ownerId?: string
  /** Phase C：派活的人或主人点了取消 / 停止 / 重试，等主人那台电脑执行 */
  pendingAction?: Exclude<
    ChannelTaskAction,
    'continue' | 'unlimit' | 'fix' | 'reassign' | 'merge' | 'pr' | 'resolve' | 'copyNow'
  > | null
  /** Phase C：主人的电脑不在线（queued 时显示「上线后开始」） */
  ownerOffline?: boolean
  /** Phase C：AI 成员绑的执行机不在线（queued 时显示「执行机离线，上线后开始」，docs/multica-learn.md §11.7） */
  runnerOffline?: boolean
  /**
   * 牵头按职责分派的（docs/ui/channels-auto-route.md）：谁分的、一句为什么；moved：你改派过；
   * auto：牵头用 task_propose 派、频道开着自动放行直接派出的（docs/ui/channels-lead-auto-approve.md）
   */
  routedBy?: { memberId: string; note: string; moved?: boolean; auto?: boolean } | null
  /** 牵头同一轮派出的一批（牵头那张卡 id:轮次）：一批都交回后才叫牵头一次；自动放行按它数一次几项、连续几轮 */
  batch?: string | null
  /** 接着用成员在这个频道最近的对话做的（不新开）：当时的上下文占比，不知道时 null */
  reused?: { context: number | null } | null
  /** 自动派出的活同时开工数满了，排着等空位 */
  autoQueued?: boolean
  /** 成员今天的花费到了每天上限（docs/ui/member-page.md §2.3），排着等第二天 0:00 或「今天放开」 */
  capWait?: boolean
  /**
   * 队友派来的活在主人这边的限制（docs/multica-learn.md §11.4，只有主人看得到）：capped 是被降级前的权限，
   * copy 是这件活自己的副本分支
   */
  guard?: { capped?: string | null; copy?: string | null } | null
  /** 牵头被成员交回的结果叫起来的卡（docs/multica-learn.md §11.2）：哪些成员交回的（名字，并进来的接在后面） */
  wake?: { from: string[] } | null
  /** 团队卡：云端支持事项唤醒（卡上带着 wakeups 字段，docs/multica-learn.md §11.6）；旧云端、本机卡没有 */
  teamWakeups?: boolean
  /**
   * 排队中、在等同一个目录里别人的活做完（§10）：哪个成员、哪项活；canCopy 时可以「改用副本马上开始」
   */
  dirWait?: { memberId: string; title: string; canCopy: boolean } | null
  /** AI 成员互相派活的一跳（authorId 是交活的成员）；held：超了防刷规则，停下等你点「继续」 */
  relay?: ChannelRelay | null
  /** 做完后的产出检查（docs/ui/channels-collab-v2.md §8）：running 时还在跑；项目关了频道检查时没有 */
  checks?: CheckRun | null
  /** 从任务看板的事项派出来的（docs/ui/channels-collab-v2.md §9）：卡片上显示「事项：标题」，状态写回事项 */
  issue?: { id: string; title: string } | null
  /** 流程里的一步（docs/ui/channels-pipeline.md §4）：流程卡消息 id、步骤 id；拆流程的活 stepId 是空串 */
  flow?: { messageId: string; stepId: string } | null
  /** 这张卡跑过的轮次（会话 id:轮次 id），按它汇总成员用量（docs/ui/channels-local-rest.md §3.2）；旧卡片没有 */
  turns?: string[]
  /**
   * 这张卡自己的 Git 副本（成员开了 copyPerTask 时建；docs/ui/channels-local-rest.md §3.1）。
   * baseCommit 是分出副本时的提交，baseBranch 是当时主目录所在的分支（合并回这里；分离 HEAD 时是 null）
   */
  copy?: TaskCopy | null
  /** 副本目录已经删掉（合并后、PR 关闭后）：不能再追加、重试 */
  copyRemoved?: boolean
  /** 落地结果：合并了、开了 PR、合并时有冲突 */
  land?: TaskLand | null
}

/**
 * 一轮结束的原因（docs/multica-learn.md §2、§11.1）：平台的（云端或执行端判的）和引擎的（按报错归类）。
 * 云端以后加的代码、别的版本写的，界面当 other
 */
export type RunReason =
  | 'machine_offline'
  | 'queue_expired'
  | 'session_gone'
  | 'not_deployed'
  | 'not_allowed'
  | 'requester_left'
  | 'project_blocked'
  | 'engine.auth'
  | 'engine.quota'
  | 'engine.model'
  | 'engine.busy'
  | 'engine.context'
  | 'other'

/** 任务卡的一次执行（docs/multica-learn.md §1）：每轮结束记一条，旧的不覆盖 */
export interface ChannelRun {
  /** 第几轮 */
  n: number
  status: 'done' | 'failed' | 'stopped'
  startedAt: number | null
  endedAt: number
  reason?: RunReason | null
  error?: string | null
  engine?: string | null
  model?: string | null
  /** 在哪台电脑上跑的（团队卡给别人看） */
  machine?: string | null
  /** 本机的会话（团队卡里别人的没有） */
  sessionId?: string | null
  /** 事项唤醒开的这一轮（docs/multica-learn.md §11.6）；silent：连续几次回 [silent]（合成这一条） */
  wakeup?: (ChannelWakeupTag & { silent?: number }) | null
}

export interface TaskCopy {
  id: string
  /** 副本从哪个项目分出来的（跟着频道的成员可能不是它自己的项目）；旧数据没有，按成员的项目算 */
  projectId?: string
  branch: string
  path: string
  baseCommit: string
  baseBranch: string | null
}

/** 任务卡的落地结果；pr.state 是最后看到的 PR 状态（侧栏检测不到时用它） */
export type TaskLand =
  | { kind: 'merged'; commit: string; base: string; at: number }
  | {
      kind: 'pr'
      url: string
      number?: number | null
      state?: 'open' | 'draft' | 'merged' | 'closed' | null
      at: number
    }
  | { kind: 'conflict'; files: string[]; at: number }

/** 把事项交给频道成员（channels:dispatchIssue） */
export interface IssueDispatch {
  /** 事项 id（远端机器上的带机器前缀） */
  id: string
  title: string
  note: string
  memberId: string
  acceptance: string[]
}

/**
 * AI 互相派活（docs/ui/import-collab.md 第 5 项①）：chain 是这条接力最早那张卡的 id，hop 从 1 数；
 * held = hops：这条链从你上次发言 / 点「继续」以来接满了规定的跳数；pair：同一对成员规定时间内互派满了次数；
 * duration：这条链从开始（或上次放行）以来运行满了规定时间。limit 是停下时的那个上限（跳数 / 次数 / 分钟），界面照着写
 */
export interface ChannelRelay {
  chain: string
  hop: number
  /** chat：这条链是聊天里派的，接手的成员不是询问模式（不会回聊天里问你），放行只能在电脑上 */
  held?: 'hops' | 'pair' | 'duration' | 'chat' | null
  limit?: number
}

/**
 * 频道的接力规则（docs/ui/relay-limits-mockup.html）：到哪个上限就停下等你。null 是不限。
 * hops：一条接力最多几跳；pair：同一对成员 windowMinutes 分钟内最多互派几次；maxMinutes：一条接力最长运行几分钟；
 * notify：停下时 @你（按频道的提醒设置发系统通知）
 */
export interface RelayRules {
  hops: number | null
  pair: number | null
  windowMinutes: number
  maxMinutes: number | null
  notify: boolean
}

export type RelayPreset = 'careful' | 'standard' | 'long'

/** 谨慎是原来写死的规则；新建和原来的频道都按「标准」；长期任务不限次数、最长 4 小时 */
export const RELAY_PRESETS: Readonly<Record<RelayPreset, RelayRules>> = {
  careful: { hops: 6, pair: 4, windowMinutes: 10, maxMinutes: null, notify: true },
  standard: { hops: 20, pair: 6, windowMinutes: 10, maxMinutes: null, notify: true },
  long: { hops: null, pair: null, windowMinutes: 10, maxMinutes: 240, notify: true },
}
export const DEFAULT_RELAY_RULES: RelayRules = RELAY_PRESETS.standard
/** 可选的互派计数时间窗口、最长运行（分钟） */
export const RELAY_WINDOWS = [10, 30, 60] as const
export const RELAY_DURATIONS = [30, 60, 240, 480, 1440] as const
export const RELAY_HOPS_MAX = 200
export const RELAY_PAIR_MAX = 100

/** 频道生效的接力规则 */
export function relayRulesOf(channel: { relayRules?: RelayRules | null }): RelayRules {
  return channel.relayRules ?? DEFAULT_RELAY_RULES
}

/** 规则正好是哪个预设（不看 notify）；都不是为 null（自定义） */
export function relayPresetOf(rules: RelayRules): RelayPreset | null {
  const same = (a: RelayRules, b: RelayRules) =>
    a.hops === b.hops &&
    a.pair === b.pair &&
    a.maxMinutes === b.maxMinutes &&
    (a.pair === null || a.windowMinutes === b.windowMinutes)
  return (Object.keys(RELAY_PRESETS) as RelayPreset[]).find(p => same(rules, RELAY_PRESETS[p])) ?? null
}

/** 检查并整理界面 / IPC 传来的规则；不对时抛中文错误 */
export function cleanRelayRules(raw: unknown): RelayRules {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const count = (v: unknown, max: number, label: string): number | null => {
    if (v === null) return null
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > max)
      throw new Error(`${label}要在 1～${max} 之间`)
    return v
  }
  const windowMinutes = r.windowMinutes
  if (!RELAY_WINDOWS.includes(windowMinutes as never)) throw new Error('互派次数的时间窗口不对')
  const maxMinutes = r.maxMinutes
  if (maxMinutes !== null && !RELAY_DURATIONS.includes(maxMinutes as never)) throw new Error('最长运行时间不对')
  if (typeof r.notify !== 'boolean') throw new Error('到上限时的提醒设置不对')
  return {
    hops: count(r.hops, RELAY_HOPS_MAX, '跳数'),
    pair: count(r.pair, RELAY_PAIR_MAX, '互派次数'),
    windowMinutes: windowMinutes as number,
    maxMinutes: maxMinutes as number | null,
    notify: r.notify,
  }
}

/**
 * 牵头派活自动放行（docs/ui/channels-lead-auto-approve.md）：牵头用 task_propose 派的活直接派出，不出提议卡。
 * 省 Token 的几项不让活停下：同时开工几项（其余排队）、成员接着用最近的对话、牵头被叫醒时回到派活的对话；
 * 到上限的转回提议卡等你：一次几项、最近 60 分钟自动派出的活用了多少 token、牵头连续派了几轮、派给完全放行的成员
 */
export interface LeadAutoRules {
  on: boolean
  concurrent: number
  /** 接着用多少分钟内用过的对话；0 是不接着用 */
  reuseMinutes: number
  /** 只接着用上下文占用不到这么多 % 的对话 */
  reuseContext: number
  leadSame: boolean
  perBatch: number
  /** 自动派出的活最近 60 分钟最多用多少 token（输入 + 输出 + 缓存写入） */
  hourTokens: number
  rounds: number
  guardFull: boolean
  /**
   * 派活不用我确认（docs/ui/channel-no-confirm-mockup.html）：一次的项数、连续轮数、完全放行的成员都不拦，
   * 只留每小时用量上限；开着就等于 on 也开着（on 原样留着，关掉后回到原来的设置）
   */
  free?: boolean
}

/** 全局策略：新频道默认开 / 默认关 / 一律人工复核（所有频道都关，频道设置里改不了） */
export type LeadAutoPolicy = 'on' | 'off' | 'locked'

export interface LeadReviewRules {
  scope: PeekScope
  days: number
  read: boolean
  unfinished: boolean
  conflicts: boolean
  daily: boolean
  send: boolean
  excluded: string[]
}

export const DEFAULT_LEAD_REVIEW: LeadReviewRules = {
  scope: 'off',
  days: 7,
  read: false,
  unfinished: true,
  conflicts: true,
  daily: false,
  send: false,
  excluded: [],
}

export function cleanLeadReview(raw: unknown): LeadReviewRules {
  const r = raw as Partial<LeadReviewRules> | null
  if (
    !r ||
    !['off', 'project', 'all'].includes(r.scope ?? '') ||
    typeof r.days !== 'number' ||
    !Number.isInteger(r.days) ||
    r.days < 1 ||
    r.days > 30 ||
    !Array.isArray(r.excluded) ||
    r.excluded.some(id => typeof id !== 'string' || !id.trim())
  )
    throw new Error('牵头回顾设置无效')
  return {
    scope: r.scope === 'project' || r.scope === 'all' ? r.scope : 'off',
    days: r.days,
    read: r.read === true,
    unfinished: r.unfinished === true,
    conflicts: r.conflicts === true,
    daily: r.daily === true,
    send: r.send === true,
    excluded: [...new Set(r.excluded)],
  }
}

export const DEFAULT_LEAD_AUTO: LeadAutoRules = {
  on: true,
  concurrent: 3,
  reuseMinutes: 30,
  reuseContext: 50,
  leadSame: true,
  perBatch: 8,
  hourTokens: 500_000,
  rounds: 2,
  guardFull: true,
}
export const LEAD_AUTO_LIMITS = {
  concurrent: [1, 10],
  reuseMinutes: [0, 240],
  reuseContext: [10, 90],
  perBatch: [1, 50],
  hourTokens: [10_000, 100_000_000],
  rounds: [1, 10],
} as const

/** 频道生效的规则：没设过的（升级前的频道）按关；全局「一律人工复核」时关 */
export function leadAutoOf(channel: { leadAuto?: LeadAutoRules | null }, policy: LeadAutoPolicy): LeadAutoRules {
  const rules = leadAutoSaved(channel, policy)
  return rules.free ? { ...rules, on: true } : rules
}

/** 给设置界面看的：on 和 free 分开写，存回来不会把原来关着的 on 带成开 */
export function leadAutoSaved(channel: { leadAuto?: LeadAutoRules | null }, policy: LeadAutoPolicy): LeadAutoRules {
  const rules = channel.leadAuto ?? { ...DEFAULT_LEAD_AUTO, on: false }
  return policy === 'locked' ? { ...rules, on: false, free: false } : rules
}

/** 牵头一轮最多能派几项（写在提示词里，也是工具的次数上限） */
export const leadAutoBatch = (rules: LeadAutoRules): number =>
  rules.free ? LEAD_AUTO_LIMITS.perBatch[1] : rules.perBatch

/** 检查并整理界面 / IPC 传来的规则；不对时抛中文错误 */
export function cleanLeadAuto(raw: unknown): LeadAutoRules {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const num = (key: keyof typeof LEAD_AUTO_LIMITS, label: string): number => {
    const v = r[key]
    const [min, max] = LEAD_AUTO_LIMITS[key]
    if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max)
      throw new Error(`${label}要在 ${min}～${max} 之间`)
    return v
  }
  const flag = (key: 'on' | 'leadSame' | 'guardFull'): boolean => {
    if (typeof r[key] !== 'boolean') throw new Error('自动放行的设置不对')
    return r[key] as boolean
  }
  return {
    on: flag('on'),
    concurrent: num('concurrent', '同时开工的项数'),
    reuseMinutes: num('reuseMinutes', '接着用对话的分钟数'),
    reuseContext: num('reuseContext', '接着用对话的上下文占比'),
    leadSame: flag('leadSame'),
    perBatch: num('perBatch', '一次最多派的项数'),
    hourTokens: num('hourTokens', '每小时的 token 上限'),
    rounds: num('rounds', '连续派活的轮数'),
    guardFull: flag('guardFull'),
    // 旧数据、旧预设没有这一项
    ...(r.free === true ? { free: true } : {}),
  }
}

export function cleanLeadAutoPolicy(raw: unknown): LeadAutoPolicy {
  if (raw !== 'on' && raw !== 'off' && raw !== 'locked') throw new Error('自动放行的全局策略不对')
  return raw
}

export interface ChannelEvent extends ChannelMessageBase {
  kind: 'event'
  event:
    | 'joined'
    | 'added'
    | 'removed'
    | 'renamed'
    | 'topic'
    | 'left'
    | 'agentAdded'
    | 'agentRemoved'
    | 'archived'
    | 'restored'
    | 'sessionLinked'
  actorId: string
  targetId?: string | null
  value?: string | null
}

export type ChannelMessage = ChannelTextMessage | ChannelTask | ChannelEvent

/** 频道消息搜索的一条结果（docs/ui/channels-local-ai.md §3.1 #8）：本机频道的文字消息和任务卡标题 */
export interface ChannelSearchHit {
  channelId: string
  messageId: string
  kind: 'message' | 'task'
  /** 发消息的人；任务卡是接活的成员 */
  authorId: string
  at: number
  snippet: SearchFragment[]
}

export interface ChannelSearchResult {
  /** 新的在前 */
  hits: ChannelSearchHit[]
  /** 命中的比 hits 多（只给最近的这些） */
  truncated: boolean
}

/** 主进程推给渲染层的频道状态（channels:state / channels:changed） */
export interface ChannelsSnapshot {
  self: HumanMember
  channels: Channel[]
  /** 自己 + 所有 AI 成员（包括不在任何频道里的） */
  members: ChannelMember[]
  /** 频道开出来的会话 → 频道名（侧栏、看板上显示 `# 频道名`） */
  sessionChannels: Record<string, string>
  /**
   * 本机频道开出来的会话 → 最近一张任务卡（docs/ui/channels-local-ai.md §3.1 #12）：
   * 这些会话的系统提醒按频道的说法写，点开回到频道定位到卡片
   */
  sessionTasks?: Record<
    string,
    {
      channelId: string
      taskId: string
      memberId: string
      /** 这张卡最近一轮是事项唤醒开的（docs/multica-learn.md §11.6）：回 [silent] 的不弹「做完了」 */
      wakeup?: boolean
    }
  >
  /** 加入了频道的会话（docs/ui/import-collab.md 第 5 项②）→ 在哪些频道里、是哪个成员（会话菜单「退出频道」、标题旁的 # 频道） */
  sessionBindings?: Record<string, { channelId: string; memberId: string }[]>
  /** 「需要你」（docs/ui/channels-collab-v2.md §2）：本机频道里等你处理的事，新的在前 */
  needs?: ChannelNeed[]
  /** 标为已处理、状态还没变的（「已处理 N 件」里能恢复），新的在前 */
  needsDone?: ChannelNeed[]
  /** 「需要你 › 跟进中」：还在排队或运行的活，新的在前 */
  following?: ChannelFollow[]
  /** 频道里正在生成（或刚失败）的云端生图（docs/ui/channel-image-gen.md §3.1） */
  imagePending?: ChannelImagePending[]
  // ── Phase C ──
  teams: TeamInfo[]
  invites: PendingInvite[]
  teamsConnection: TeamsConnection
  /** 上次和云端同步成功的时间 */
  teamsSyncedAt: number | null
  /** 队友派来的活的限制（这台电脑的设置，所有团队通用）；旧版本没有 */
  teammate?: TeammateRules
  /** 牵头派活自动放行的全局策略（docs/ui/channels-lead-auto-approve.md §2.2） */
  leadAutoPolicy?: LeadAutoPolicy
  /** 收件箱（docs/multica-learn.md §11.5）：没归档的，新的在前；inboxSupported 为 false 是云端还没有收件箱 */
  inbox?: TeamInboxItem[]
  inboxSupported?: boolean
}

/** 收件箱里一行的种类（最近一次是什么事） */
export type TeamInboxKind = 'mention' | 'reply' | 'assigned' | 'approval' | 'failed' | 'done' | 'review' | 'rejected'

/** 收件箱里的一行（docs/multica-learn.md §11.5）：一个人、一件事（任务卡或消息串的根） */
export interface TeamInboxItem {
  teamId: string
  /** 任务卡 id，或消息串第一条的 id */
  key: string
  channelId: string
  kind: TeamInboxKind
  /** 触发的人（成员 id）或 AI 成员（ta_…） */
  actor: string
  text: string
  /** 上次读过之后合并了几条 */
  count: number
  at: number
  read: boolean
  archived: boolean
  snoozeUntil: number | null
  muted: boolean
}

/** 改收件箱的一行：不写的不改；snoozeUntil 为 null 是取消延后 */
export interface TeamInboxPatch {
  read?: boolean
  archived?: boolean
  snoozeUntil?: number | null
  muted?: boolean
}

/** 队友派来的活的限制（docs/multica-learn.md §8、§11.4）：只在主人这台电脑上生效；权限上限固定「自动改文件」（D324） */
export interface TeammateRules {
  /** 只在这些项目里接队友的活；null 是所有项目 */
  projects: string[] | null
  /** 每件活一个 Git 副本（能建的时候） */
  copy: boolean
  /** 不带我的 MCP：只用项目里的 MCP 配置，像素星空的扩展不挂 */
  isolateMcp: boolean
}

export const DEFAULT_TEAMMATE: TeammateRules = { projects: null, copy: true, isolateMcp: true }

/** 设置里存的值整理成合法的（不认识的字段丢掉，缺的按默认） */
export function cleanTeammate(raw: unknown): TeammateRules {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const projects = Array.isArray(r.projects)
    ? [...new Set(r.projects.filter((p): p is string => typeof p === 'string' && !!p))].slice(0, 500)
    : null
  return {
    projects,
    copy: typeof r.copy === 'boolean' ? r.copy : DEFAULT_TEAMMATE.copy,
    isolateMcp: typeof r.isolateMcp === 'boolean' ? r.isolateMcp : DEFAULT_TEAMMATE.isolateMcp,
  }
}

/**
 * 等你处理的一件事（docs/ui/channels-collab-v2.md §2）。key 认这件事（稍后处理按它记），sig 是它现在的状态：
 * 状态变了（新的审批请求、又失败了一次）稍后处理就不算数，马上重新出现
 */
export interface ChannelNeed {
  key: string
  kind: 'approval' | 'proposal' | 'member' | 'held' | 'decision' | 'checks' | 'failed' | 'alert' | 'flow'
  /** kind 是 flow 时：草稿等你确认（null）、停下的原因，gate（一步交付了等你确认，第 12 项），或 ask（一步在问你） */
  pause?: FlowPause | 'gate' | 'ask' | null
  /** kind 是 flow、pause 是 gate 时：等你确认的那一步 */
  stepId?: string | null
  /** pause 是 limit 时：超的是哪一项 */
  limit?: 'rounds' | 'time' | 'cost' | null
  /** kind 是 alert 时：哪条规则（决定有哪些按钮） */
  rule?: ChannelAlertRule
  sig: string
  channelId: string
  at: number
  /** 哪个 AI 成员（提议是提议给谁） */
  memberId: string | null
  /** kind 是 proposal 时：谁提的 */
  fromId?: string
  taskId?: string | null
  messageId?: string | null
  sessionId?: string | null
  /** 一句话：任务标题、提议的要求、提醒的内容 */
  text: string
  /** 补充：要你决定的事、失败原因、停下的原因、检查没过的项 */
  detail?: string | null
  /** 等你确认的请求（能就地允许 / 拒绝的直接处理） */
  request?: ApprovalRequest | null
  /** kind 是 proposal 时：这小时用量到上限、一起等着的有几项（「派活不用我确认」开着时合成一件） */
  count?: number
  /** kind 是 checks 时：文本检查发现了几处 */
  findings?: number
  /** 找不到目标（§2.1）：会话不在了、成员删了、提醒对应的任务卡不在了；这类折叠成一组，不算侧栏数字 */
  gone?: NeedGone | null
}

export type NeedGone = 'session' | 'member' | 'task'

/** 标为已处理 / 恢复的一件事（channels:markNeeds） */
export interface NeedMark {
  channelId: string
  key: string
  sig: string
}

/** 跟进中的一项活 */
export interface ChannelFollow {
  channelId: string
  taskId: string
  memberId: string
  title: string
  status: ChannelTaskStatus
  at: number
  sessionId: string | null
}

/** channels:message 推送：新消息或任务卡更新 */
export interface ChannelMessagePush {
  channelId: string
  message: ChannelMessage
}

export interface ChannelInput {
  name: string
  topic?: string | null
  projectId?: string | null
  /** 工作区文件夹，第一个是主目录（只有本机频道） */
  folders?: ChannelFolder[]
  /** 新建时加进来的已有 AI 成员 */
  memberIds?: string[]
  /** Phase C：建在哪个团队里；不写是本机频道 */
  teamId?: string | null
}

/** 把已有的会话加入频道（docs/ui/import-collab.md 第 5 项②）：channelId 不写时新建一个叫 channelName 的频道 */
export interface JoinSessionInput {
  sessionId: string
  channelId?: string | null
  channelName?: string
  /** 成员名字（频道里 @ 它用） */
  name: string
  /** 职责说明，派活时带上 */
  instructions?: string
}

/** machineId 由主进程按 projectId 推出来 */
/** avatar：没写沿用原来的，null 清掉（回到引擎图标） */
export type AgentInput = Omit<
  AgentConfig,
  'id' | 'createdAt' | 'sharedSessionId' | 'machineId' | 'avatar' | 'capLiftedOn'
> & {
  id?: string
  avatar?: AgentAvatar | null
}

/** 不带 @ 的话默认交给谁（docs/ui/channels-simplify.md §5.2）：只接 @；交给这个成员（本频道的 AI 成员） */
export type ChannelReplyTo = { kind: 'mention' } | { kind: 'member'; memberId: string }

/**
 * 这条话发出去交给谁（docs/ui/channels-simplify.md §5.1）：输入框上方的预演，和发送用同一个判断。
 * follow：追加给引用 / 串里那张卡的负责人（answer：是在回答它的问题）；members：@ 到的（plan：先出计划；picked：这一条改成交给它）；
 * refine：补充到在拟的提案；lead：牵头；member：频道默认的成员；none：没人接，why 是原因
 */
export type ChannelRoute =
  | { kind: 'follow'; memberId: string; title: string; answer: boolean }
  /** plan：只 @ 了一个本机 AI 时有，输入框的「拟计划」开关 */
  | { kind: 'members'; memberIds: string[]; plan?: RoutePlan; picked?: boolean }
  | { kind: 'refine'; memberId: string; title: string }
  | { kind: 'lead'; memberId: string; plan?: RoutePlan }
  | { kind: 'member'; memberId: string; plan?: RoutePlan }
  | { kind: 'none'; why: ChannelRouteNone }

/**
 * 输入框的「拟计划」开关（交给一个本机 AI 时）：on 是默认（它在这个频道里第一次接活时开，之后关）。
 * last：关着发出去接着它的哪一件；running 时追加进正在做的这一轮，否则新开一张卡、接着用那件的对话
 */
export interface RoutePlan {
  on: boolean
  last?: { title: string; running: boolean } | null
}

export type ChannelRouteNone = 'short' | 'slash' | 'thread' | 'reply' | 'mention' | 'noLead' | 'note' | 'locked'

/** 只改这一条交给谁：note 只记一笔（不交给牵头、不补充提案），其余是成员 id（等于这条 @ 了它） */
export type ChannelRoutePick = 'note' | string

/** 把会话或某一轮发到频道（docs/ui/feature-gaps-batch4.md §3）：只留言，不派给任何人 */
export interface PostSnapshotInput {
  snapshot: ChannelSnapshot
  /** 卡片的文字版（Markdown）：旧版本、手机、搜索看这个 */
  text: string
  /** 全文（Markdown，已按需打码），作附件 snapshot.md */
  full: string
  clientId: string
}

export interface PostInput {
  text: string
  /** 本机频道的 /回顾 命令。route 必须是当前牵头。 */
  review?: boolean
  /** 只改这一条交给谁（docs/ui/channels-simplify.md §5.1） */
  route?: ChannelRoutePick | null
  /** 输入框的「拟计划」开关（你点过才传）：不传按默认，交给的 AI 在这个频道里第一次接活时拟计划，之后不拟 */
  plan?: boolean | null
  replyToId?: string | null
  /** 发在这张任务卡 / 这条消息的讨论串里：串里 @ 同一个成员 = 追加要求，不 @ 只是留言 */
  threadId?: string | null
  /** 防止重复发送 */
  clientId: string
  /** 图片和文本文件（只有本机频道支持） */
  attachments?: ImageAttachment[]
  files?: FileAttachment[]
}

/** continue：放行被防刷规则拦下的那一跳 */
/** continue：放行被拦下的接力（计数重新算）；unlimit：放行并且这条接力以后不再拦；fix：把产出检查没过的部分发回去让它修 */
/** reassign：改派给另一个成员（第三个参数是成员 id），只有本机频道 */
/** merge：把这张卡的副本压成一个提交合并回去；pr：推送副本分支并开 PR；resolve：让成员处理合并冲突（docs/ui/channels-local-rest.md §3.1） */
export type ChannelTaskAction =
  | 'cancel'
  | 'stop'
  | 'retry'
  | 'continue'
  | 'unlimit'
  | 'fix'
  | 'reassign'
  | 'merge'
  | 'pr'
  | 'resolve'
  | 'copyNow'

/** 成员面板排队控制（docs/ui/channels-local-ai.md #5）：上移 / 下移 / 先做这个 */
export type ChannelQueueAction = 'up' | 'down' | 'first'
