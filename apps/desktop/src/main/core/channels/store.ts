// 协作频道的本机存储（docs/ui/channels-phase-b.md §10）。数据都读进内存，改动按顺序写盘：
//   members.json                全局 AI 成员
//   runs.json                   每项活这一轮的运行信息（重启后对账）
//   <频道 id>/channel.json       频道信息、成员、已读位置
//   <频道 id>/messages.jsonl     消息，只追加；任务卡的变化追加 { kind: 'task_update', id, patch }，读的时候合并
//   <频道 id>/attachments/<消息 id>.json  消息带的图片和文件全文（消息里只有说明，按需读）
import { randomUUID } from 'node:crypto'
import { appendFile, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  AgentConfig,
  ChannelAttachments,
  ChannelFolder,
  ChannelRole,
  ChannelMessage,
  ChannelReplyTo,
  ChannelTask,
} from '../../../shared/types/channels'
import type { TaskRun } from './tracker'

import type {
  LeadAutoPolicy,
  LeadAutoRules,
  LeadReviewRules,
  ChannelAlertRule,
  ChannelNotify,
  ChannelWakeup,
  FlowSchedule,
  RelayRules,
} from '../../../shared/types/channels'
import { cleanLeadReview, cleanTeammate, DEFAULT_TEAMMATE, type TeammateRules } from '../../../shared/types/channels'

export interface StoredChannel {
  id: string
  name: string
  topic: string | null
  /** 建频道时的项目：没设过工作区时用它的文件夹；现在的项目看 service 的 channelProject */
  projectId: string | null
  /** 'you' 和 AI 成员的 id */
  memberIds: string[]
  /** 工作区文件夹，第一个是主目录（docs/ui/channel-workspace.md）；旧数据没有（= 默认项目的文件夹） */
  folders?: ChannelFolder[]
  /** 成员在这个频道里负责什么；旧数据没有 */
  roles?: Record<string, ChannelRole>
  /** 频道说明：每次派活都带上（docs/ui/channels-local-ai.md §3.1 #9）；旧数据没有 */
  notes?: string | null
  /** 置顶的消息 id（先后顺序），派活时作为资料带上；旧数据没有 */
  pinned?: string[]
  /** 关联的本机对话 id（先后顺序）；旧数据没有 */
  linkedSessions?: string[]
  /** 系统提醒级别；旧数据没有（= all） */
  notify?: ChannelNotify
  /** 归档的时间；旧数据没有（= 没归档） */
  archivedAt?: number | null
  /** 允许 AI 成员互相派活；旧数据没有（= 关） */
  relay?: boolean
  /** 你最后一次在频道里发言、或放行被拦下的接力的时间：防刷计数从这之后算 */
  relayResetAt?: number | null
  /** 接力规则；旧数据没有（= 标准） */
  relayRules?: RelayRules
  /** 牵头成员（docs/ui/channels-pipeline.md §8.3）；旧数据没有（= 不启用） */
  lead?: string | null
  /** 不带 @ 的话默认交给谁（docs/ui/channels-simplify.md §5.2）；旧数据没有（= 牵头） */
  replyTo?: ChannelReplyTo | null
  /** 不带 @ 的简单活由牵头直接派（docs/ui/channels-auto-route.md）；旧数据没有（= 开） */
  leadRoute?: boolean
  /** 成员交回结果时叫牵头（docs/multica-learn.md §11.2）；旧数据没有（= 开） */
  leadWake?: boolean
  /** 牵头只派活不动手；旧数据没有（= 关） */
  leadDispatchOnly?: boolean
  /** 牵头派活自动放行（docs/ui/channels-lead-auto-approve.md）；旧数据没有（= 关，没设过） */
  leadAuto?: LeadAutoRules
  leadReview?: LeadReviewRules
  lastReviewAt?: number
  /** 用量到上限后你点了「继续，这小时不再问」：到这个时间前不再按用量拦 */
  autoHourUntil?: number
  /** @ 一个 AI 派新活时先出计划；旧数据没有（= 按默认，开） */
  planFirst?: boolean
  /** 每天定时运行的流程（docs/ui/channels-pipeline.md §10.3）；旧数据没有 */
  schedules?: FlowSchedule[]
  /** 事项唤醒的规则（docs/multica-learn.md §11.6）：活着的和最近结束的；旧数据没有 */
  wakeups?: ChannelWakeup[]
  /** AI 在每张卡上一共挂过几条唤醒（只增不减：结束的规则会被修剪，不能从列表里数）；旧数据没有 */
  wakeupAi?: Record<string, number>
  /** 点过「这条接力不再限制」的接力（chain），最近的在后 */
  relayFree?: string[]
  /** 主动提醒的规则开关、每日简报几点发、上次发简报的时间（docs/ui/channels-collab-v2.md §6） */
  alerts?: Partial<Record<ChannelAlertRule, boolean>>
  digestHour?: number
  lastDigestAt?: number | null
  /** 审查打回上限、多久没进展提醒（分钟，docs/ui/channels-local-rest.md §3.3 d）；旧数据没有（= 3 / 15） */
  maxRejects?: number
  stalledMinutes?: number
  /** 「需要你」里标为已处理的（docs/ui/channels-collab-v2.md §2.1）：key → 当时的 sig；旧数据没有 */
  needsDone?: Record<string, string>
  /** 共享到了哪个团队频道（docs/ui/channels-unify.md §5.2）：共享时归档留作记录，那个频道改回只有我时接着用这个 */
  sharedTo?: string | null
  /** 从哪个团队频道收回来的：本机的记录已经留好、云端还没删掉时记着，再点一次只删云端、不重复留记录 */
  unsharedFrom?: string | null
  /**
   * 团队频道的「我的协作」（docs/ui/channels-unify.md §7.2）：这是哪个团队频道下面只有自己看得到的那一页；
   * sideMirror === false 是不把结果发到团队频道（没写按开）
   */
  sideOf?: string | null
  sideMirror?: boolean
  /**
   * 「我的协作」同步过的团队频道成员登记（云端登记 id，docs/ui/channels-side-sync.md）：每次打开补上没同步过的，
   * 你在这一页手动移出的已经记在这里，不会再加回来。旧数据没有：第一次打开时把缺的补一次
   */
  sideSeen?: string[]
  createdAt: number
  /** 看到哪里了：这之后别人发的算未读 */
  readAt: number
}

interface TaskUpdate {
  kind: 'task_update'
  id: string
  patch: Partial<ChannelTask>
}

const ID = /^[A-Za-z0-9-]{1,64}$/

/** 任务卡上只在内存里、不写盘的字段：进度、待确认请求、正在做什么（追加和整理压缩一致） */
const MEMORY_ONLY = ['progress', 'request', 'activity'] as const

/** 去掉只在内存里的字段（追加 task_update 和整理压缩共用） */
function persisted<T extends Partial<ChannelTask>>(task: T): T {
  const saved = { ...task }
  for (const key of MEMORY_ONLY) delete saved[key]
  return saved
}

/** jsonl 的一行 → 合并进消息列表；坏行跳过（写到一半断电） */
function mergeLine(list: ChannelMessage[], index: Map<string, number>, line: string): void {
  let row: ChannelMessage | TaskUpdate
  try {
    row = JSON.parse(line) as ChannelMessage | TaskUpdate
  } catch {
    return
  }
  if (!row || typeof row !== 'object' || typeof row.id !== 'string') return
  if (row.kind === 'task_update') {
    const i = index.get(row.id)
    if (i !== undefined && list[i].kind === 'task') list[i] = { ...list[i], ...row.patch } as ChannelTask
    return
  }
  const i = index.get(row.id)
  if (i !== undefined) list[i] = row
  else {
    index.set(row.id, list.length)
    list.push(row)
  }
}

export class ChannelStore {
  members: AgentConfig[] = []
  readonly channels = new Map<string, StoredChannel>()
  readonly messages = new Map<string, ChannelMessage[]>()
  readonly runs = new Map<string, TaskRun>()
  /** 频道 id → messages.jsonl 现在有几行（超过消息数两倍时整理） */
  private readonly lines = new Map<string, number>()
  private readonly index = new Map<string, Map<string, number>>()
  private queue: Promise<unknown> = Promise.resolve()

  constructor(readonly dir: string) {}

  async init(): Promise<void> {
    await mkdir(this.dir, { recursive: true })
    this.members = await this.readJson<AgentConfig[]>(join(this.dir, 'members.json'), [])
    // 旧成员保留项目和模型，换引擎后重新确认工具权限。
    for (const member of this.members) {
      if ((member.engine as string) !== 'pixel') continue
      member.engine = 'omp'
      member.settings = { ...member.settings, permissionMode: 'ask', fast: false, ultracode: false }
    }
    this.teammate = cleanTeammate(await this.readJson<unknown>(join(this.dir, 'teammate.json'), null))
    const policy = (await this.readJson<{ policy?: unknown } | null>(join(this.dir, 'lead-auto.json'), null))?.policy
    if (policy === 'off' || policy === 'locked') this.leadAutoPolicy = policy
    for (const run of await this.readJson<TaskRun[]>(join(this.dir, 'runs.json'), [])) this.runs.set(run.taskId, run)
    for (const entry of await readdir(this.dir, { withFileTypes: true })) {
      if (!entry.isDirectory() || !ID.test(entry.name)) continue
      const channel = await this.readJson<StoredChannel | null>(join(this.dir, entry.name, 'channel.json'), null)
      if (!channel || channel.id !== entry.name) continue
      if (channel.leadReview) {
        try {
          channel.leadReview = cleanLeadReview(channel.leadReview)
        } catch {
          delete channel.leadReview
        }
      }
      this.channels.set(channel.id, channel)
      const list: ChannelMessage[] = [],
        index = new Map<string, number>()
      let count = 0
      const text = await readFile(join(this.dir, channel.id, 'messages.jsonl'), 'utf8').catch(() => '')
      for (const line of text.split('\n')) {
        if (!line.trim()) continue
        count++
        mergeLine(list, index, line)
      }
      list.sort((a, b) => a.at - b.at)
      this.messages.set(channel.id, list)
      this.index.set(channel.id, new Map(list.map((m, i) => [m.id, i])))
      this.lines.set(channel.id, count)
    }
    // 频道已经删了的活不再跟踪
    for (const [id, run] of this.runs) if (!run.team && !this.channels.has(run.channelId)) this.runs.delete(id)
  }

  private async readJson<T>(file: string, fallback: T): Promise<T> {
    try {
      return JSON.parse(await readFile(file, 'utf8')) as T
    } catch {
      return fallback
    }
  }

  /** 写盘按调用顺序排队；一次失败不挡后面的 */
  private write(fn: () => Promise<void>): Promise<void> {
    const next = this.queue.catch(() => {}).then(fn)
    this.queue = next
    return next
  }

  private atomic(file: string, data: unknown): Promise<void> {
    return this.write(async () => {
      const temp = `${file}.${randomUUID()}.tmp`
      await writeFile(temp, typeof data === 'string' ? data : JSON.stringify(data, null, 2), 'utf8')
      await rename(temp, file)
    })
  }

  /** 等前面排队的写盘都做完（测试、退出前用） */
  flush(): Promise<void> {
    return this.queue.catch(() => {}).then(() => {})
  }

  saveMembers(): Promise<void> {
    return this.atomic(join(this.dir, 'members.json'), this.members)
  }

  /** 队友派来的活的限制（docs/multica-learn.md §11.4） */
  teammate: TeammateRules = DEFAULT_TEAMMATE
  /** 牵头派活自动放行的全局策略（lead-auto.json）；没有文件 = 新频道默认开 */
  leadAutoPolicy: LeadAutoPolicy = 'on'
  saveLeadAutoPolicy(): Promise<void> {
    return this.atomic(join(this.dir, 'lead-auto.json'), { policy: this.leadAutoPolicy })
  }
  saveTeammate(): Promise<void> {
    return this.atomic(join(this.dir, 'teammate.json'), this.teammate)
  }

  saveRuns(): Promise<void> {
    return this.atomic(join(this.dir, 'runs.json'), [...this.runs.values()])
  }

  async saveChannel(channel: StoredChannel): Promise<void> {
    const fresh = !this.channels.has(channel.id)
    this.channels.set(channel.id, channel)
    if (fresh) {
      this.messages.set(channel.id, [])
      this.index.set(channel.id, new Map())
      this.lines.set(channel.id, 0)
      await this.write(() => mkdir(join(this.dir, channel.id), { recursive: true }).then(() => {}))
    }
    return this.atomic(join(this.dir, channel.id, 'channel.json'), channel)
  }

  deleteChannel(id: string): Promise<void> {
    this.channels.delete(id)
    this.messages.delete(id)
    this.index.delete(id)
    this.lines.delete(id)
    for (const [taskId, run] of this.runs) if (run.channelId === id) this.runs.delete(taskId)
    return this.write(() => rm(join(this.dir, id), { recursive: true, force: true }))
  }

  /** 追加一条消息（按时间插入；同 id 的替换） */
  append(message: ChannelMessage): Promise<void> {
    const list = this.messages.get(message.channelId)
    const index = this.index.get(message.channelId)
    if (!list || !index) return Promise.reject(new Error('频道不存在'))
    const i = index.get(message.id)
    if (i !== undefined) list[i] = message
    else {
      index.set(message.id, list.length)
      list.push(message)
    }
    return this.appendLine(message.channelId, message)
  }

  /** 改任务卡：内存里原地改，磁盘上追加一行 task_update */
  patchTask(channelId: string, id: string, patch: Partial<ChannelTask>): ChannelTask | null {
    const list = this.messages.get(channelId)
    const i = this.index.get(channelId)?.get(id)
    if (!list || i === undefined || list[i].kind !== 'task') return null
    const task = { ...list[i], ...patch } as ChannelTask
    list[i] = task
    // 只在内存里的字段不写盘
    const saved = persisted(patch)
    if (Object.keys(saved).length)
      void this.appendLine(channelId, { kind: 'task_update', id, patch: saved }).catch(() => {})
    return task
  }

  /** 消息带的附件全文另存一个文件（要在 append 那条消息之前写好） */
  async saveAttachments(channelId: string, messageId: string, data: ChannelAttachments): Promise<void> {
    if (!ID.test(channelId) || !ID.test(messageId)) throw new Error('消息不存在')
    const dir = join(this.dir, channelId, 'attachments')
    await this.write(() => mkdir(dir, { recursive: true }).then(() => {}))
    return this.atomic(join(dir, `${messageId}.json`), JSON.stringify(data))
  }

  /** 读不到（没有附件、文件坏了）时两个空数组 */
  async readAttachments(channelId: string, messageId: string): Promise<ChannelAttachments> {
    const none: ChannelAttachments = { images: [], files: [] }
    if (!ID.test(channelId) || !ID.test(messageId)) return none
    await this.flush()
    const data = await this.readJson<Partial<ChannelAttachments> | null>(
      join(this.dir, channelId, 'attachments', `${messageId}.json`),
      null,
    )
    return {
      images: Array.isArray(data?.images) ? data.images : [],
      files: Array.isArray(data?.files) ? data.files : [],
    }
  }

  task(taskId: string): ChannelTask | null {
    const run = this.runs.get(taskId)
    const lists = run ? [this.messages.get(run.channelId) ?? []] : [...this.messages.values()]
    for (const list of lists) for (const m of list) if (m.kind === 'task' && m.id === taskId) return m
    return null
  }

  private appendLine(channelId: string, row: ChannelMessage | TaskUpdate): Promise<void> {
    const file = join(this.dir, channelId, 'messages.jsonl')
    const lines = (this.lines.get(channelId) ?? 0) + 1
    this.lines.set(channelId, lines)
    const list = this.messages.get(channelId) ?? []
    if (lines > list.length * 2 + 50) {
      // 整理：只留合并后的消息；任务卡同样去掉只在内存里的字段
      this.lines.set(channelId, list.length)
      const text = list.map(m => JSON.stringify(m.kind === 'task' ? persisted(m) : m) + '\n').join('')
      return this.atomic(file, text)
    }
    return this.write(() => appendFile(file, JSON.stringify(row) + '\n', 'utf8'))
  }
}
