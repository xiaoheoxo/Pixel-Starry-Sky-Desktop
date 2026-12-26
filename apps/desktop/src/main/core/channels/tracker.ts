// 协作频道任务的状态跟踪（docs/ui/channels-phase-b.md §5.1）：会话事件 / 会话快照 → 任务卡的变化。
// 纯函数：输入一项活的运行信息和一个事件，返回新的运行信息、要改的任务卡字段，以及这一轮是不是结束了。
import { codexPlainText, diffStat } from '@pixelsky/protocol'
import type {
  ApprovalRequest,
  ChannelOrigin,
  EngineEvent,
  Item,
  MessageInput,
  PermissionMode,
  SessionSnapshot,
} from '@pixelsky/protocol'
import type {
  ChannelActivity,
  ChannelStep,
  ChannelStepBody,
  ChannelTask,
  ChannelWait,
  ChannelWakeupTag,
  FlowBrief,
  FlowTemplate,
  FlowTemplateFill,
  FlowResult,
  FlowStep,
} from '../../../shared/types/channels'
import type { CopyPlan } from './flow'

/** 团队频道派来的活（Phase C §9.1）：任务卡在云端，状态写回云端；本机运行信息照存 runs.json */
export interface TeamRunRef {
  teamId: string
  channelId: string
  /** 云端任务卡消息 id（也是 TaskRun.taskId） */
  messageId: string
  /** 频道 AI 成员 id（ta_…）：发结果时用 */
  agentId?: string
  /** 派活的人（owner key）：结果里需要决定时 @ 他 */
  author?: string
  title?: string
  /** 最近一次已处理的追加要求（消息 id） */
  follow?: string | null
  /** 这一轮的运行凭证（开工前核对时云端发的，docs/multica-learn.md §11.3）：写回优先用它；旧云端没有 */
  runToken?: string | null
  /** 这一轮的收尾（任务卡字段 + 结果消息）还没写回云端时留着，重连后补发 */
  final?: { patch: Record<string, unknown>; result?: { text: string; mentions: string[]; round?: number } }
}

/** 记下原始内容和实际作者，不能从格式化的提示词里反推。 */
export type ChannelPost = Omit<ChannelOrigin['sources'][number], 'end'> & { text: string }

/** 一项活这一轮的运行信息，存在 runs.json，重启后用来对账 */
export interface TaskRun {
  taskId: string
  channelId: string
  memberId: string
  /** waiting：等成员空出来；sent：已经发给会话；ended：这一轮结束了（留着给重试、追加要求用） */
  phase: 'waiting' | 'sent' | 'ended'
  /** 进入等待的时间：同一个成员的活按它排队 */
  queuedAt: number
  round: number
  sessionId: string | null
  /** 在哪个项目里干活（跟着频道的成员是频道主目录，开会话时定下）；还没开会话、旧数据没有 */
  projectId?: string
  /** 这一轮发给会话的消息 id：`ch-<任务 id>-<轮次>` */
  clientMessageId: string | null
  /** 接着原会话时发的内容 */
  prompt: string
  /** 会话没有了、要新开一个时发的内容（带最近讨论） */
  freshPrompt: string
  posts?: ChannelPost[]
  followUpPosts?: ChannelPost[]
  /** 这一轮的 user 条目出现过（引擎开始做了） */
  started: boolean
  /** 这一轮真正开始的时间（不含排队；断线重连、自动重试不重算），运行记录算用时；旧数据没有 */
  startedAt?: number
  turnId: string | null
  requests: ApprovalRequest[]
  /** file_change 条目 id → 改动统计 */
  diff: Record<string, { added: number; removed: number }>
  /** file_change 条目 id → 改了哪些文件（AI 互相派活时交接用）；旧数据没有 */
  files?: Record<string, string[]>
  /** 这一轮最后一条 assistant 回复 */
  reply: string | null
  /**
   * 这一轮生成的图（Codex 生图、在成员会话里点的云端生图）：条目 id + 图片 id，结果发回频道时经 engine:image 读出来带上
   * （docs/ui/channel-image-gen.md §3.2）；runs.json 里不存图片。旧数据没有
   */
  images?: GeneratedImageRef[]
  progress: { done: number; total: number } | null
  /** 这一轮「正在做什么」（任务卡上显示）；旧数据没有 */
  activity?: ChannelActivity | null
  /** 这一轮还没做完时追加的要求，做完后接着发 */
  followUps: string[]
  /** 最后一个错误通知（对账时当失败原因） */
  notice: string | null
  /**
   * 这一轮报了失败、还没定：引擎断线自动重连 / 额度用完换账号时会先发 failed 再把这条留在队首续做，
   * 等紧跟着的队列事件——这条还在队列里就接着等续做那一轮，不在了（或标了失败）才按失败收尾。值是失败原因
   */
  failing?: string | null
  /** 团队频道派来的活（本机频道的活没有） */
  team?: TeamRunRef
  /** 这一轮要带上哪些消息的附件（发的时候再读，runs.json 里不存图片）；团队的活是云端附件的 id（docs/ui/channels-unify.md §9） */
  attach?: string[]
  /** 这一轮还没做完时追加的要求带的附件，做完后跟着 followUps 一起发 */
  followUpAttach?: string[]
  /** 这项活用频道工具（docs/ui/channels-collab-v2.md §1）做过的事：串里回复几次、提议几次、直接交给了谁 */
  tools?: { replies: number; proposals: number; handover: string[] }
  // ── 流程（docs/ui/channels-pipeline.md §4）；flow 之外的几项跟着 nextRound 带到下一轮，done 每轮重来 ──
  /** 流程里的一步：流程卡消息 id、步骤 id（拆流程的活是空串） */
  flow?: { messageId: string; stepId: string }
  /** 拟计划这一轮在共用会话里临时切成了计划模式（D368）：原来的权限，这一轮结束时切回；只这一轮 */
  planHold?: PermissionMode
  /** 这一轮调过 task_done（第一次算数） */
  done?: FlowResult & {
    steps?: FlowStep[]
    brief?: FlowBrief
    questions?: { q: string; options: string[] }[]
    /** 拟计划的成员起的短标题 */
    title?: string
    /** 按模板拆的：模板和填的空 */
    template?: FlowTemplate
    fill?: FlowTemplateFill
  }
  /** 问了别的成员、还在等回答 */
  ask?: { to: string; question: string; at: number }
  /** 等的回答在这一轮还没结束时就到了：这一轮结束后接着发 */
  answer?: { from: string; text: string }
  /** 这一轮是在回答别人的问题（不算这一步的交付） */
  answering?: FlowQuestion
  /** 排着等回答的问题（这一步还在做时问过来的） */
  inbox?: FlowQuestion[]
  /** 已经提醒过一次「做完了就 task_done」 */
  reminded?: boolean
  /** 会话里还在后台跑、跑完会叫醒主线的子智能体数（引擎的 background 事件）；流程这一轮结束时还有就等引擎自己开的那一轮 */
  background?: number
  /** 这一步在哪做（第 11 项）：开始时定下，开会话时才建副本 */
  copyPlan?: CopyPlan
  /** 在原步骤的新会话里续做，工作区确定后拼到最新的步骤提示词后。 */
  handoff?: string
  /** 同一个目录有别人在做、成员设置是「用副本并行」或点了「改用副本马上开始」：这一轮给卡建副本（§11.2） */
  forceCopy?: boolean
  /**
   * 队友派来的活的限制（docs/multica-learn.md §11.4）：capped 是被降级前的权限，copy 是这件活自己的副本，
   * isolate 是不带我的 MCP。几轮之间接着用
   */
  guard?: { capped?: string; copy?: { id: string; branch: string; path: string }; isolate?: boolean }
  /** 事项唤醒开的这一轮（docs/multica-learn.md §11.6）：回 [silent] 不发消息、不覆盖摘要；只这一轮，下一轮不带 */
  wakeup?: ChannelWakeupTag
  /** 排着的这一轮不是唤醒轮（追加要求）时已经并进来的唤醒规则：再到点不重复拼 */
  wakeupMerged?: string[]
}

/** 流程里一个成员问另一个成员的问题 */
export interface FlowQuestion {
  from: string
  /** 提问的那一步的任务卡 */
  fromTaskId: string
  question: string
}

/** 新的一轮运行信息（团队执行端用；本机频道在 service.ts 里自己拼） */
export function newTaskRun(
  init: Pick<TaskRun, 'taskId' | 'channelId' | 'memberId' | 'queuedAt' | 'round' | 'prompt' | 'freshPrompt'> &
    Partial<Pick<TaskRun, 'sessionId' | 'team' | 'wakeup' | 'attach' | 'posts'>>,
): TaskRun {
  return {
    sessionId: null,
    clientMessageId: null,
    phase: 'waiting',
    started: false,
    turnId: null,
    requests: [],
    diff: {},
    reply: null,
    progress: null,
    followUps: [],
    notice: null,
    ...init,
  }
}

/** 成员这一轮里生成的一张图（docs/ui/channel-image-gen.md §3.2） */
export interface GeneratedImageRef {
  itemId: string
  imageId: string
}

/** 一轮最多带回频道几张（频道附件的上限 MAX_IMAGE_COUNT） */
export const RUN_IMAGES_MAX = 5

/** 生成图片的工具条目：Codex 内置生图、云端生图（docs/ui/image-gen.md） */
const GENERATED = new Set(['imageGeneration', 'cloudImage'])

/** 完成的生图条目：把图记进这一轮（去重，只留最近 RUN_IMAGES_MAX 张） */
function withImages(run: TaskRun, item: Item): TaskRun {
  if (item.kind !== 'tool' || !GENERATED.has(item.name) || item.status !== 'completed' || !item.images?.length)
    return run
  const known = run.images ?? []
  const fresh = item.images
    .map(image => ({ itemId: item.id, imageId: image.id }))
    .filter(ref => !known.some(k => k.itemId === ref.itemId && k.imageId === ref.imageId))
  if (!fresh.length) return run
  return { ...run, images: [...known, ...fresh].slice(-RUN_IMAGES_MAX) }
}

export interface Finish {
  status: 'done' | 'failed' | 'stopped'
  error?: string | null
  note?: 'cancelled' | null
}

export interface Tracked {
  run: TaskRun
  patch: Partial<ChannelTask> | null
  finish: Finish | null
}

export const clientMessageId = (taskId: string, round: number): string => `ch-${taskId}-${round}`

/** 只有频道服务知道消息的来源。没有原文的旧任务、远端旧版本和定时唤醒仍走原来的引擎输入。 */
export function channelInput(
  run: Pick<TaskRun, 'taskId' | 'channelId' | 'round' | 'posts' | 'wakeup'>,
  prompt: string,
  channel: Pick<
    ChannelOrigin,
    'channelName' | 'taskAt' | 'assigneeId' | 'assigneeName' | 'lead' | 'tools' | 'flow'
  > | null,
): MessageInput {
  const id = clientMessageId(run.taskId, run.round)
  if (!channel || !run.posts?.length || run.wakeup) return { text: prompt, clientMessageId: id }
  let text = ''
  const sources = run.posts.map(({ text: body, ...source }) => {
    if (text && body) text += '\n\n'
    text += body
    return { ...source, end: text.length }
  })
  return {
    text,
    clientMessageId: id,
    origin: { kind: 'channel', channelId: run.channelId, taskId: run.taskId, round: run.round, ...channel, sources },
    channelPrompt: prompt,
  }
}
/** 这条用户消息是频道发进会话的（包括它的 -retry-、-reconnect-），不是用户在会话里说的 */
/** 程序自己发进会话的消息（PR 检查没过自动修、定时任务）的 id 开头：不当成你说的话 */
export const AUTO_SENT = 'auto-'
export const isChannelSent = (itemId: string): boolean => itemId.startsWith('ch-')

const STARTED = new Set<Item['kind']>(['todo', 'command', 'file_change', 'tool', 'reasoning'])

const isRunUser = (run: TaskRun, item: Item): boolean =>
  item.kind === 'user' &&
  !!run.clientMessageId &&
  (item.id === run.clientMessageId ||
    item.id.startsWith(`${run.clientMessageId}-retry-`) ||
    item.id.startsWith(`${run.clientMessageId}-reconnect-`))

const isReconnect = (run: TaskRun, item: Item): boolean => item.id.startsWith(`${run.clientMessageId}-reconnect-`)

const firstLine = (text: string | null | undefined): string | null => text?.split('\n')[0]?.trim() || null

function progressOf(item: Extract<Item, { kind: 'todo' }>): TaskRun['progress'] {
  if (!item.steps.length) return null
  return { done: item.steps.filter(s => s.status === 'completed').length, total: item.steps.length }
}

/** 频道工具 MCP 服务的名字（main/channels/channel-mcp.ts 的 CHANNEL_SERVER_NAME；core 不反向依赖那边） */
export const CHANNEL_TOOLS = 'pixelsky_channel'

/** 任务卡上留最近几步：显示 3 行，但连续读文件要合成一行，得多留一些（docs/ui/channels-live-activity.md） */
export const ACTIVITY_STEPS = 12
/** AI 说的那一句最多这么长（第一行；界面再按宽度省略） */
const SAY_MAX = 200
/** 一步的命令 / 标题最多这么长 */
const STEP_TEXT_MAX = 300

const clip = (text: string, max: number): string => (text.length > max ? text.slice(0, max) : text)

type StepItem = Extract<Item, { kind: 'command' | 'file_change' | 'tool' }>

const isStepItem = (item: Item): item is StepItem =>
  item.kind === 'command' || item.kind === 'file_change' || item.kind === 'tool'

/** 一步做的事；输出、diff 不进任务卡 */
function bodyOf(item: StepItem): ChannelStepBody {
  if (item.kind === 'command')
    return {
      kind: 'command',
      command: clip(item.command, STEP_TEXT_MAX),
      description: item.description,
      ...(item.exitCode ? { exitCode: item.exitCode } : {}),
    }
  if (item.kind === 'file_change')
    return {
      kind: 'file_change',
      changes: item.changes.slice(0, 20).map(c => ({ kind: c.kind, path: c.path, added: c.added, removed: c.removed })),
    }
  return { kind: 'tool', tool: item.tool, name: item.name, title: clip(item.title, STEP_TEXT_MAX) }
}

/** 条目 → 任务卡上的一步 */
function stepOf(item: StepItem, at: number): ChannelStep {
  const running = item.status === 'running'
  const failed =
    item.status === 'failed' || item.status === 'declined' || (item.kind === 'command' && !running && !!item.exitCode)
  return {
    id: item.id,
    at,
    running,
    ...(failed ? { failed } : {}),
    ...(item.status === 'interrupted' ? { stopped: true } : {}),
    ...(running ? {} : { endedAt: at }),
    ...bodyOf(item),
  }
}

/** 记下一步：同一步（开始 → 完成）原地更新、保留第一次看到的时间；新的一步接在后面，只留最近几步 */
function withStep(activity: ChannelActivity | null | undefined, step: ChannelStep): ChannelActivity {
  const steps = activity?.steps ?? []
  const i = steps.findIndex(s => s.id === step.id)
  const next =
    i >= 0
      ? steps.map((s, j) =>
          j === i
            ? {
                ...step,
                at: s.at,
                ...(s.endedAt ? { endedAt: s.endedAt } : {}),
                ...(s.inner ? { inner: s.inner } : {}),
              }
            : s,
        )
      : [...steps, step].slice(-ACTIVITY_STEPS)
  return { ...activity, steps: next, say: activity?.say ?? null }
}

/** 子智能体的工具调用：记到派出它的那一步上（那一步已经滚出去了就不记） */
function withInner(activity: ChannelActivity | null | undefined, item: StepItem): ChannelActivity | null | undefined {
  const parent = activity?.steps.find(s => s.id === item.subagentCall)
  if (!activity || !parent) return activity
  return { ...activity, steps: activity.steps.map(s => (s === parent ? { ...s, inner: bodyOf(item) } : s)) }
}

const withWait = (run: TaskRun, kind: ChannelWait, at: number): TaskRun => ({
  ...run,
  activity: { steps: [], say: null, ...run.activity, wait: { kind, at } },
})

/**
 * 频道自己的工具（task_done 等）不算一步。Claude、Pixel 叫 mcp__pixelsky_channel__task_done，Codex 叫 pixelsky_channel / task_done；
 * 只看名字：标题可能是用户的文件路径、搜索词
 */
const isChannelTool = (item: StepItem): boolean => item.kind === 'tool' && item.name.includes(CHANNEL_TOOLS)

/** 断线重连接着做：做过的步骤留着（AGENTS.md：重连不算新的一轮），断线时还在跑的那几步不会再有结果，不能一直转 */
function resumedActivity(activity: ChannelActivity | null | undefined, now: number): ChannelActivity | null {
  if (!activity) return null
  return {
    ...activity,
    steps: activity.steps.map(s => (s.running ? { ...s, running: false, stopped: true, endedAt: now } : s)),
    wait: { kind: 'thinking', at: now },
  }
}

/** 这一轮里的条目更新「正在做什么」（docs/ui/channels-live-activity.md） */
function absorbStep(run: TaskRun, item: StepItem, now: number): TaskRun {
  // 子智能体的 subagent 只有名字、没有 subagentCall 时（旧数据、别的引擎）也不单独算一步
  if (item.subagent || item.subagentCall) return { ...run, activity: withInner(run.activity, item) }
  const next = isChannelTool(item) ? run : { ...run, activity: withStep(run.activity, stepOf(item, now)) }
  return item.status === 'running' ? next : withWait(next, 'result', now)
}

/** 这一轮里的条目：更新回复、改动、进度、正在做什么、错误通知 */
function absorb(run: TaskRun, item: Item, now: number): TaskRun {
  if (isStepItem(item)) run = absorbStep(run, item, now)
  run = withImages(run, item)
  switch (item.kind) {
    case 'reasoning':
      return withWait(run, 'thinking', now)
    case 'assistant': {
      const text = item.text.trim()
      if (!text) return run
      const line = clip(firstLine(codexPlainText(text)) ?? '', SAY_MAX)
      const say = run.activity?.say?.text === line ? run.activity.say : { text: line, at: now }
      return withWait({ ...run, reply: item.text, activity: { steps: [], ...run.activity, say } }, 'next', now)
    }
    case 'file_change': {
      if (item.status === 'running') return run
      // 被拒绝 / 失败的改动没有写到文件上，不算（和会话里的改动卡片一样只算完成的）
      if (item.status !== 'completed') {
        if (!(item.id in run.diff)) return run
        const { [item.id]: _dropped, ...diff } = run.diff
        const { [item.id]: _paths, ...files } = run.files ?? {}
        return { ...run, diff, files }
      }
      return {
        ...run,
        diff: { ...run.diff, [item.id]: diffStat(item.changes) },
        files: { ...run.files, [item.id]: item.changes.slice(0, 50).map(c => c.path) },
      }
    }
    case 'todo': {
      const plan = item.steps.find(s => s.status === 'in_progress')?.text ?? null
      return { ...run, progress: progressOf(item), activity: { steps: [], say: null, ...run.activity, plan } }
    }
    case 'notice':
      return item.level === 'error' ? { ...run, notice: item.text } : run
    default:
      return run
  }
}

/** 这一轮改过的文件（去重，按先后） */
export function changedFiles(run: Pick<TaskRun, 'files'>): string[] {
  return [...new Set(Object.values(run.files ?? {}).flat())]
}

/** 这一轮的改动合计；没有改动时 null */
export function diffTotal(run: Pick<TaskRun, 'diff'>): { added: number; removed: number } | null {
  let added = 0,
    removed = 0
  for (const s of Object.values(run.diff)) {
    added += s.added
    removed += s.removed
  }
  return added || removed ? { added, removed } : null
}

const waitingPatch = (requests: ApprovalRequest[]): Partial<ChannelTask> =>
  requests.length
    ? { status: 'waiting', request: requests[0], waitingCount: requests.length }
    : { status: 'running', request: null, waitingCount: 0 }

/** 一个会话事件。只处理已经发出去的这一轮；别的轮次（用户自己在会话里发的）不管 */
export function trackEvent(run: TaskRun, event: EngineEvent, now = Date.now()): Tracked {
  const none: Tracked = { run, patch: null, finish: null }
  if (run.phase !== 'sent') return none
  if (event.type === 'queue') {
    if (run.failing !== undefined) {
      const item = event.items.find(q => q.id === run.clientMessageId)
      // 还在队列里、没标失败：引擎要接着做（自动重连 / 换账号重发），等续做那一轮的 user 条目
      if (item && item.status !== 'failed')
        return { run: { ...run, failing: undefined, turnId: null }, patch: null, finish: null }
      const error = run.failing ?? firstLine(item?.error)
      return { run: { ...run, failing: undefined }, patch: null, finish: { status: 'failed', error } }
    }
    if (run.started) return none
    const item = event.items.find(q => q.id === run.clientMessageId)
    if (item?.status === 'failed')
      return { run, patch: null, finish: { status: 'failed', error: firstLine(item.error) } }
    // 还没开始就从队列里消失了：在会话里被撤回
    if (!item) return { run, patch: null, finish: { status: 'stopped', note: 'cancelled' } }
    return none
  }
  if (event.type === 'item_completed' && isRunUser(run, event.item)) {
    // 断线重连自动发的「继续」是同一轮接着做（AGENTS.md 反复出现的缺陷）：已经累计的改动和进度留着
    const resumed = run.started && isReconnect(run, event.item)
    const next: TaskRun = {
      ...run,
      started: true,
      startedAt: run.startedAt ?? now,
      turnId: (event.item.kind === 'user' && event.item.turnId) || run.turnId,
      requests: [],
      diff: resumed ? run.diff : {},
      images: resumed ? run.images : [],
      reply: null,
      progress: resumed ? run.progress : null,
      activity: resumed ? resumedActivity(run.activity, now) : null,
      notice: null,
    }
    // 第一轮真正开始的时间（不含排队）：卡片和流程算耗时用（docs/ui/channels-pipeline.md §8.2）
    // 断线重连、重试自动发的那条不算重新开始
    const startedAt = run.round === 1 && event.item.id === run.clientMessageId ? { startedAt: now } : {}
    return {
      run: next,
      patch: {
        status: 'running',
        request: null,
        progress: next.progress,
        activity: next.activity ?? null,
        ...startedAt,
      },
      finish: null,
    }
  }
  if (event.type === 'background')
    return (run.background ?? 0) === event.count
      ? none
      : { run: { ...run, background: event.count }, patch: null, finish: null }
  if (!run.started) return none
  if (event.type === 'turn_started')
    return run.turnId ? none : { run: { ...run, turnId: event.turnId }, patch: null, finish: null }
  if (event.type === 'item_completed' || event.type === 'item_started') {
    // 开始时就要记的：待办进度、正在跑的一步；其余等完成
    if (event.type === 'item_started' && !STARTED.has(event.item.kind)) return none
    const next = absorb(run, event.item, now)
    if (next === run) return none
    const patch: Partial<ChannelTask> = {}
    if (next.progress !== run.progress) patch.progress = next.progress
    if (event.item.kind === 'todo' && !run.flow && !run.team) {
      patch.agentPlan = event.item.steps
        .slice(0, 50)
        .map(s => ({ text: s.text.slice(0, STEP_TEXT_MAX), status: s.status }))
    }
    if (next.activity !== run.activity) patch.activity = next.activity ?? null
    return { run: next, patch: Object.keys(patch).length ? patch : null, finish: null }
  }
  if (event.type === 'approval_request') {
    if (run.requests.some(r => r.requestId === event.request.requestId)) return none
    const requests = [...run.requests, event.request]
    return { run: { ...run, requests }, patch: waitingPatch(requests), finish: null }
  }
  if (event.type === 'approval_resolved') {
    if (!run.requests.some(r => r.requestId === event.requestId)) return none
    const requests = run.requests.filter(r => r.requestId !== event.requestId)
    return { run: { ...run, requests }, patch: waitingPatch(requests), finish: null }
  }
  if (event.type === 'turn_completed') {
    if (run.turnId && event.turnId !== run.turnId) return none
    const next = { ...run, requests: [] }
    // 流程这一轮（拟计划、步骤）把活交给了后台子智能体就结束了（「等结果」）：先不收尾。子智能体跑完引擎自己开一轮，
    // 那一轮算这一轮的接着做，task_done 照样认；不然交付落在没人跟踪的一轮里，频道一直等不到
    if (event.outcome === 'completed' && run.flow && !run.team && (run.background ?? 0) > 0)
      return { run: { ...next, turnId: null }, patch: null, finish: null }
    if (event.outcome === 'completed') return { run: next, patch: null, finish: { status: 'done' } }
    if (event.outcome === 'interrupted') return { run: next, patch: null, finish: { status: 'stopped' } }
    // 先不收尾，等紧跟着的队列事件（宿主每轮结束都会发）看引擎会不会续做
    return { run: { ...next, failing: firstLine(event.error ?? run.notice) }, patch: null, finish: null }
  }
  return none
}

/**
 * 重启 / 重连后对账（§5.1）：按会话快照推算这一轮现在的状态。
 * snapshot 为 null 表示会话已经没有了。
 */
export function reconcileRun(run: TaskRun, snapshot: SessionSnapshot | null, now = Date.now()): Tracked {
  if (run.phase !== 'sent') return { run, patch: null, finish: null }
  if (!snapshot) return { run, patch: null, finish: { status: 'failed', error: '会话已删除' } }
  // 从这一轮最后一次真正开始（不是断线重连的「继续」）的那条起算，重连前的改动也算进来
  let at = -1
  for (let i = snapshot.items.length - 1; i >= 0; i--)
    if (isRunUser(run, snapshot.items[i])) {
      if (at < 0) at = i
      if (!isReconnect(run, snapshot.items[i])) {
        at = i
        break
      }
    }
  if (at < 0) {
    const queued = snapshot.queue.find(q => q.id === run.clientMessageId)
    if (queued?.status === 'failed')
      return { run, patch: null, finish: { status: 'failed', error: firstLine(queued.error) } }
    if (queued) return { run, patch: { status: 'queued' }, finish: null }
    return { run, patch: null, finish: { status: 'stopped', note: 'cancelled' } }
  }
  const user = snapshot.items[at] as Extract<Item, { kind: 'user' }>
  let next: TaskRun = {
    ...run,
    started: true,
    turnId: user.turnId ?? run.turnId,
    diff: {},
    images: [],
    reply: null,
    progress: null,
    activity: null,
    notice: null,
  }
  let last = true
  for (const item of snapshot.items.slice(at + 1)) {
    // 断线重连的「继续」：同一轮接着做，换成它的轮次编号
    if (item.kind === 'user' && isReconnect(run, item)) {
      next = {
        ...next,
        turnId: item.turnId ?? next.turnId,
        reply: null,
        activity: resumedActivity(next.activity, now),
        notice: null,
      }
      continue
    }
    // 下一条不是这一轮的 user 条目：这一轮已经过去了
    if (item.kind === 'user' && item.turnId !== next.turnId) {
      last = false
      break
    }
    next = absorb(next, item, now)
  }
  const active = last && snapshot.state !== 'idle' && (!snapshot.turnId || snapshot.turnId === next.turnId)
  if (active) {
    const requests = snapshot.pending
    return {
      run: { ...next, requests },
      patch: { ...waitingPatch(requests), progress: next.progress, activity: next.activity ?? null },
      finish: null,
    }
  }
  next = { ...next, requests: [] }
  const outcome = last ? snapshot.record.lastOutcome : null
  // 失败了但还排在队列里、队列没暂停：引擎在等着自动重连续做（和 trackEvent 的 queue 分支一样）。
  // 暂停了（重启后等你点继续）、状态不确定的照旧按失败收尾，能重试
  if (
    outcome === 'failed' &&
    !snapshot.queuePaused &&
    snapshot.queue.some(q => q.id === run.clientMessageId && q.status === 'queued')
  )
    // 记上 failing：之后引擎放弃重连（队列项标失败或消失）时，queue 事件照实时路径收尾
    return {
      run: { ...next, turnId: null, failing: firstLine(next.notice) },
      patch: { status: 'running', request: null },
      finish: null,
    }
  if (outcome === 'failed')
    return { run: next, patch: null, finish: { status: 'failed', error: firstLine(next.notice) } }
  if (outcome === 'interrupted') return { run: next, patch: null, finish: { status: 'stopped' } }
  // 正常结束但没有回复文字（只改了文件）也算做完，和实时路径一致。lastOutcome 可能是上一轮的（崩溃时没写），
  // 只认这一轮自己的统计行（turn_stats，一轮结束时写）
  const ended = snapshot.items
    .slice(at + 1)
    .some(i => i.kind === 'turn_stats' && i.turnId === next.turnId && i.outcome === 'completed')
  return { run: next, patch: null, finish: next.reply || ended ? { status: 'done' } : { status: 'stopped' } }
}
