// 协作频道派活的提示词和结果摘取（docs/ui/channels-phase-b.md §4.2、§5.2）。纯函数，不碰磁盘和引擎。
import { cut } from '@pixelsky/engine'
import { codexPlainText } from '@pixelsky/protocol'
import { fromMarkdown } from 'mdast-util-from-markdown'
import type { Locale } from '../../../shared/i18n/messages'
import type { ChannelFlow, ChannelMessage, ChannelTaskStatus } from '../../../shared/types/channels'
import { noDecision } from '../../../shared/channels/needs'
import { splitMentions, type Mentionable } from '../../../shared/channels/mentions'
import { changeState } from './member-tools'

/** 最近的讨论最多带这么多条 / 这么多字，先到哪个停在哪个 */
export const HISTORY_MESSAGES = 20
/** 会话有频道工具（channel_read 能往前翻）时只带这么多条（docs/ui/channels-collab-v2.md §1） */
export const HISTORY_WITH_TOOLS = 5
export const HISTORY_CHARS = 8000
/** 任务卡标题、摘要的长度上限 */
export const TITLE_MAX = 60
export const SUMMARY_MAX = 140
/** 团队频道的交付上限，旧版本机频道也按这个长度截过 */
export const RESULT_MAX = 20_000
/** 历史里一条真人消息最多带这么多字 */
const LINE_MAX = 1000

const en = (locale: Locale): boolean => locale === 'en-US'

const STATUS: Record<ChannelTaskStatus, [string, string]> = {
  queued: ['排队中', 'queued'],
  approval: ['等待同意', 'awaiting approval'],
  running: ['进行中', 'in progress'],
  waiting: ['等你确认', 'waiting for approval'],
  done: ['已完成', 'done'],
  failed: ['失败', 'failed'],
  stopped: ['已停止', 'stopped'],
}

/** 消息正文 → 任务卡标题：去掉 @成员 和 @全体，取第一行非空文字 */
export function taskTitle(text: string, members: readonly Mentionable[]): string {
  const plain = splitMentions(text, members)
    .filter(s => !s.memberId && !s.all)
    .map(s => s.text)
    .join('')
  const line =
    plain
      .split('\n')
      .map(l =>
        l
          .replace(/\s+/g, ' ')
          .replace(/^[\s,，:：、]+/, '')
          .trim(),
      )
      .find(Boolean) ?? ''
  return line.length > TITLE_MAX ? `${cut(line, 0, TITLE_MAX)}…` : line
}

/** 云端生成的团队任务卡标题只去掉了被派活的成员名，@全体 还在：去掉它，其余照旧 */
export function titleWithoutAll(title: string, members: readonly Mentionable[]): string {
  const segments = splitMentions(title, members)
  if (!segments.some(s => s.all)) return title
  const plain = segments
    .filter(s => !s.all)
    .map(s => s.text)
    .join('')
    .replace(/\s+/g, ' ')
    .replace(/^[\s,，:：、]+/, '')
    .trim()
  return plain || title
}

const DECISION = /^\s*(?:[-*>]\s*)?(?:\*\*)?(?:需要你决定|Needs your decision)\s*[:：]\s*(?:\*\*)?\s*(.+?)\s*$/im

/** 回复里「需要你决定：」那一行的内容；没有、写的是「无」时 null */
export function decisionOf(text: string): string | null {
  const m = DECISION.exec(text)
  const found = m ? m[1].replace(/\*\*$/, '').trim() : ''
  return found && !noDecision(found) ? found : null
}

/** 回复的第一段（不含「需要你决定」那一行），压成一行，最多 140 字 */
export function summaryOf(text: string): string {
  const paragraphs = codexPlainText(text)
    .split(/\n\s*\n/)
    .map(p =>
      p
        .split('\n')
        .filter(line => !DECISION.test(line))
        .join(' ')
        .replace(/^#+\s*/, '')
        .replace(/\s+/g, ' ')
        .trim(),
    )
    .filter(Boolean)
  const summary = paragraphs[0] ?? ''
  return summary.length > SUMMARY_MAX ? `${cut(summary, 0, SUMMARY_MAX)}…` : summary
}

const clippedZh = '\n\n…完整内容见会话'
const clippedEn = '\n\n…full reply in the session'

/** 发往团队频道的副本、没有工具时引用的长结果仍受长度限制 */
export function clipResult(text: string, locale: Locale): string {
  if (text.length <= RESULT_MAX) return text
  return cut(text, 0, RESULT_MAX) + (en(locale) ? clippedEn : clippedZh)
}

/** 旧记录没有单独的截断字段。只认上限处的原版提示（避开表情时会少一位）。 */
export function resultLength(text: string): number | null {
  for (const tail of [clippedZh, clippedEn]) {
    const n = text.length - tail.length
    if ((n === RESULT_MAX || n === RESULT_MAX - 1) && text.endsWith(tail)) return null
  }
  return text.length
}

/** 消息带了附件：「（附 2 张图片、1 个文件）」；都没有时空串 */
export function attachedNote(images: number, files: number, locale: Locale): string {
  if (!images && !files) return ''
  if (en(locale)) {
    const parts = [
      images ? `${images} image${images > 1 ? 's' : ''}` : '',
      files ? `${files} file${files > 1 ? 's' : ''}` : '',
    ]
    return `(attached: ${parts.filter(Boolean).join(', ')})`
  }
  const parts = [images ? `${images} 张图片` : '', files ? `${files} 个文件` : '']
  return `（附 ${parts.filter(Boolean).join('、')}）`
}

/** 几条消息的附件合在一起超过上限、这一轮没带上的；都带上了时空串 */
export function droppedNote(images: number, files: number, locale: Locale): string {
  if (!images && !files) return ''
  if (en(locale)) {
    const parts = [
      images ? `${images} image${images > 1 ? 's' : ''}` : '',
      files ? `${files} file${files > 1 ? 's' : ''}` : '',
    ]
    return `(${parts.filter(Boolean).join(' and ')} from the channel could not be attached: over the per-message limit)`
  }
  const parts = [images ? `${images} 张图片` : '', files ? `${files} 个文件` : '']
  return `（频道里还有 ${parts.filter(Boolean).join('、')} 超过一条消息的上限，这次没带上）`
}

/** 按路径引用的附件在发送人的电脑上，SSH 成员读不到、这一轮没带上的；都带上了时空串 */
export function unreachableNote(names: readonly string[], locale: Locale): string {
  if (!names.length) return ''
  return en(locale)
    ? `(Attachment ${names.join(', ')} is on the sender's computer. This machine can't read it, so it was not included)`
    : `（附件 ${names.join('、')} 在发送人的电脑上，你这台机器读不到，这次没带上）`
}

/** 团队频道的附件从云端取不到（过期、连不上）、这一轮没带上的；都带上了时空串 */
export function missingNote(count: number, locale: Locale): string {
  if (!count) return ''
  return en(locale)
    ? `(${count} attachment${count > 1 ? 's' : ''} from the channel could not be fetched from the cloud (expired or offline), so not included)`
    : `（频道里还有 ${count} 个附件从云端取不到：可能已经过期，或者连不上云端，这次没带上）`
}

/** 截短的内容后面写明怎么读剩下的（docs/ui/channel-read-full-mockup.html）；收的人没有频道工具时不要加 */
export function fullNote(locale: Locale, id: string, total: number | null, offset = 0): string {
  const call = `thread_read(id="${id}"${offset ? `, offset=${offset}` : ''})`
  if (total === null)
    return en(locale)
      ? `(Only part of the reply was saved. Read the saved portion with ${call}.)`
      : `（频道只保存了部分回复，用 ${call} 读已保存的内容）`
  return en(locale) ? `(${total} characters in total, read on with ${call})` : `（全文 ${total} 字，用 ${call} 读）`
}

/** 历史里的一行；事件和只在讨论串里的消息不带（null）。full：正文不截（thread_read 点名读的那一条） */
export function historyLine(
  m: ChannelMessage,
  nameOf: (id: string) => string,
  locale: Locale,
  full = false,
): string | null {
  const colon = en(locale) ? ': ' : '：'
  if (m.kind === 'event' || (m.kind === 'message' && m.threadId)) return null
  if (m.kind === 'task') {
    const status = STATUS[m.status][en(locale) ? 1 : 0]
    return en(locale)
      ? `${nameOf(m.authorId)} handed to ${nameOf(m.assigneeId)}: ${m.title} (${status})`
      : `${nameOf(m.authorId)} 交给 ${nameOf(m.assigneeId)}：${m.title}（${status}）`
  }
  // 成员卡（docs/ui/channels-member-tools.md §2）：一句话加上现在的状态，AI 读频道就知道用户点了什么
  if (m.memberChange) return `${nameOf(m.authorId)}${colon}${m.text}（${changeState(m.memberChange)}）`
  // AI 的长回复只带第一段
  const body = full ? m.text : m.text.trim()
  const preview = !full && m.format === 'markdown' ? (body.split(/\n\s*\n/, 1)[0] ?? '').trim() : body
  const clipped = !full && preview.length > LINE_MAX ? `${cut(preview, 0, LINE_MAX)}…` : preview
  const note = m.attached ? attachedNote(m.attached.images.length, m.attached.files.length, locale) : ''
  const text = [clipped, note].filter(Boolean).join(' ')
  return text ? `${nameOf(m.authorId)}${colon}${text}` : null
}

/**
 * 派活时带上的最近讨论（从旧到新）：源消息之前的消息，从新往旧取，最多 20 条或 8000 字。
 * `since`：一直用同一个会话的成员，只补上次派活之后的；`skip`：单独列出的被引用消息不再重复。
 */
export function historyLines(
  messages: readonly ChannelMessage[],
  opts: {
    beforeId: string
    since?: number | null
    skip?: string | null
    /** 最多几条，默认 HISTORY_MESSAGES */
    limit?: number
    nameOf: (id: string) => string
    locale: Locale
  },
): string[] {
  const limit = opts.limit ?? HISTORY_MESSAGES
  const end = messages.findIndex(m => m.id === opts.beforeId)
  const earlier = end < 0 ? messages : messages.slice(0, end)
  const lines: string[] = []
  let chars = 0
  for (let i = earlier.length - 1; i >= 0 && lines.length < limit; i--) {
    const m = earlier[i]
    if (opts.since != null && m.at <= opts.since) break
    if (m.id === opts.skip) continue
    const line = historyLine(m, opts.nameOf, opts.locale)
    if (!line) continue
    if (chars + line.length > HISTORY_CHARS) break
    chars += line.length
    lines.unshift(line)
  }
  return lines
}

/**
 * 去掉代码块和行内代码：AI 回复里代码中的 @ 不算派活。按 Markdown 解析（和界面显示一致）：围栏、缩进代码块，
 * 引用和列表里的也算；没闭合的围栏算到末尾。代码块的位置留一个空行，前后仍分两段
 */
export function withoutCode(text: string): string {
  const ranges: [number, number][] = []
  type Node = { type: string; position?: { start: { offset?: number }; end: { offset?: number } }; children?: Node[] }
  const walk = (node: Node): void => {
    if ((node.type === 'code' || node.type === 'inlineCode') && node.position)
      ranges.push([node.position.start.offset!, node.position.end.offset!])
    else node.children?.forEach(walk)
  }
  walk(fromMarkdown(text))
  // 从后往前删，前面的位置不变
  for (const [start, end] of ranges.reverse()) text = text.slice(0, start) + text.slice(end)
  return text
}

/** AI 互相派活时交接的内容：谁、做完了哪项活、他的回复、改了哪些文件 */
export interface Handoff {
  from: string
  title: string
  reply: string
  files: string[]
  /** 回复截短了：频道里那条消息的 id 和全文字数 */
  cut?: { id: string; total: number }
}

/** 交接时最多列出这么多个改动的文件 */
const HANDOFF_FILES = 20

/** 频道关联的本机对话索引（只带标题和 id，细节用 session_read 读取） */
export interface LinkedSessionRef {
  id: string
  title: string
  engine: string
  project?: string | null
}

function linkedSessionsText(refs: readonly LinkedSessionRef[] | undefined, locale: Locale): string {
  if (!refs?.length) return ''
  const sep = en(locale) ? ', ' : '、'
  const lines = refs.map(r => {
    const meta = [r.engine, r.project].filter(Boolean).join(' · ')
    return `- [${r.id}] ${r.title}${meta ? (en(locale) ? ` (${meta})` : `（${meta}）`) : ''}`
  })
  return en(locale)
    ? `Linked conversations in this channel (title and id only${sep}use session_read(id) to read turns if needed):\n${lines.join('\n')}`
    : `频道里关联的对话（只带标题和 id，需要上下文细节时用 session_read(id) 读取）：\n${lines.join('\n')}`
}

export interface DispatchInput {
  locale: Locale
  channel: { name: string; topic: string | null }
  /** 频道说明：每项活都要照着做 */
  notes?: string | null
  /** 置顶的资料（「名字：原文」） */
  pinned?: string[]
  /** 频道关联的本机对话（只传索引，Agent 按需用 session_read 读取） */
  linkedSessions?: LinkedSessionRef[]
  author: string
  instructions: string
  /** 成员在这个频道里负责什么（docs/ui/channel-workspace.md）：写了就和成员自己的职责一起带上 */
  duty?: string
  /** 工作区一段（shared/channels/workspace.ts 的 workspaceText） */
  workspace?: string
  history: string[]
  /** 被引用的消息（一定带上） */
  quoted: string | null
  request: string
  /** 这条消息带的附件数：提示词里说一句，图片和文件本身跟着这条消息一起发 */
  attached?: { images: number; files: number } | null
  /** 这条消息 @全体：同时收到这项活的其他 AI 成员 */
  together?: string[]
  /** 别的 AI 成员交过来的：交接内容（docs/ui/import-collab.md 第 5 项①） */
  handoff?: Handoff | null
  /** 频道允许 AI 成员互相派活：频道里其他 AI 成员（名字、职责第一行）；不允许时 null */
  peers?: { name: string; role: string }[] | null
  /** 牵头会话始终知道可用成员，与成员互相派活的开关无关。 */
  leadMembers?: string[]
  leadWake?: boolean
  dispatchOnly?: boolean
  /** 会话挂了频道工具（pixelsky_channel）：说明能翻更早的讨论、在串里回复、提议派活；relay 时还能直接交接 */
  tools?: { relay: boolean; auto?: { perBatch: number } | null } | null
}

/** 看图走工具：没这句模型会自己开电脑控制去截屏 */
function attachmentHint(locale: Locale): string {
  return en(locale)
    ? 'To see images or files in this channel use the attachment_read tool (no id: the ones on this task; with an id: that message or task card). Do not use computer control or screenshots for this.'
    : '要看频道里的图片或文件，用 attachment_read 工具（不填 id 读这项活带的，填 id 读那条消息或任务卡的），不要开电脑控制、截屏去看。'
}

/** Codex 不把 MCP 工具直接列给模型：gpt-5 系列要 tool_search，gpt-6 系列在代码模式的 exec 里（Claude 也可能藏在 ToolSearch 后面） */
function toolLookup(locale: Locale): string {
  return en(locale)
    ? 'Channel tools (task_done, member_ask, user_ask and the rest) may not be listed in your tools directly. Before deciding one is missing, look for it: with tool_search or ToolSearch, search for its name; in the exec tool that runs JavaScript, it is tools.mcp__pixelsky_channel__<name>.'
    : '频道工具（task_done、member_ask、user_ask 等）不一定直接列在你的工具列表里。认定没有之前先找：有 tool_search 或 ToolSearch 就搜工具名；能跑 JavaScript 的 exec 工具里，它是 tools.mcp__pixelsky_channel__<工具名>。'
}

/** 工具列表里找不到 task_done 时怎么交付（flowRoundEnded 认回复里带 task_done: true 的 JSON） */
function deliveryFallback(locale: Locale): string {
  return en(locale)
    ? `${toolLookup(locale)} If task_done really is unavailable, deliver by ending your reply with a fenced json block: {"task_done": true, "summary": "...", "files": ["..."]} (review steps also add "verdict" and "issues").`
    : `${toolLookup(locale)}确实没有 task_done，就在回复最后写一个 json 代码块交付：{"task_done": true, "summary": "…", "files": ["…"]}（审查步骤另外写 verdict 和 issues）。`
}

function toolsText(tools: { relay: boolean; auto?: { perBatch: number } | null }, locale: Locale): string {
  if (en(locale))
    return [
      "You have the channel tools (MCP server pixelsky_channel): channel_read reads earlier messages in this channel (only the last few are above), thread_read reads the discussion thread of a task card, or one message in full (long AI replies above and in channel_read show only the beginning), session_read reads turns of a conversation linked to this channel, channel_reply posts a short note in this task's thread (progress, questions; it does not interrupt anyone), and task_propose suggests giving a task to another AI member (the user decides whether to send it).",
      "member_list shows who is in this channel. If a member's model, effort or role does not fit the work, propose a change with member_update, or propose removing it from the channel with member_remove; both wait for the user to approve.",
      toolLookup(locale),
      attachmentHint(locale),
      tools.relay
        ? 'This channel lets AI members hand work to each other: task_handover gives part of the work to another member right away. For the same handoff use either task_handover or "@name" in your final reply, not both.'
        : '',
      tools.auto
        ? `You lead this channel and it auto-approves your task_propose: each one is sent right away (up to ${tools.auto.perBatch} per turn; members you already gave the same request to are skipped). Every task opens work that costs tokens, so do not split what one member can finish, and write each request with the background the member needs so it does not have to read the channel.`
        : '',
    ]
      .filter(Boolean)
      .join('\n')
  return [
    '你有频道工具（MCP 服务 pixelsky_channel）：channel_read 读这个频道更早的消息（上面只带了最近几条），thread_read 读某张任务卡的讨论串或某条消息的全文（上面和 channel_read 里，AI 的长回复只有开头），session_read 读频道关联对话的原文，channel_reply 在这项活的串里写一句（进展、问题，不会打断别人），task_propose 提议把一项活交给别的 AI 成员（由用户决定派不派）。',
    'member_list 看频道里有谁；觉得某个成员的模型、强度、职责不合适，用 member_update 提议改，用 member_remove 提议移出频道，都要用户点头。',
    toolLookup(locale),
    attachmentHint(locale),
    tools.relay
      ? '这个频道允许 AI 成员互相派活：task_handover 可以直接把一部分活交给别的成员。同一次交接用 task_handover 或在最后的回复里写「@名字」二选一，不要两样都用。'
      : '',
    tools.auto
      ? `你是这个频道的牵头，频道开着自动放行：你用 task_propose 提的活会直接派出（一轮最多 ${tools.auto.perBatch} 项；同一个成员手上已有同样要求的不再派）。每项活都要花 token：一个成员能做完的不要拆；拆了的每项写清需要的背景，让成员不用再翻频道。`
      : '',
  ]
    .filter(Boolean)
    .join('\n')
}

function handoffText(h: Handoff, locale: Locale, tools: boolean): string {
  const files = h.files.slice(0, HANDOFF_FILES)
  const more = h.files.length - files.length
  // 用频道工具 task_handover 做到一半交过来的：没有回复，要求里写了要做什么
  const quote = h.reply.trim()
    ? `> ${h.reply.trim().replace(/\n/g, '\n> ')}${h.cut && tools ? `\n${fullNote(locale, h.cut.id, h.cut.total)}` : ''}`
    : ''
  if (en(locale))
    return [
      quote
        ? `${h.from} finished "${h.title}" and handed it on to you.`
        : `${h.from} is working on "${h.title}" and handed this part to you.`,
      quote ? `${h.from}'s reply:\n${quote}` : '',
      files.length ? `Files changed: ${files.join(', ')}${more > 0 ? ` and ${more} more` : ''}` : '',
    ]
      .filter(Boolean)
      .join('\n')
  return [
    quote ? `${h.from} 做完「${h.title}」后把活交给了你。` : `${h.from} 在做「${h.title}」，把这部分交给了你。`,
    quote ? `${h.from} 的回复：\n${quote}` : '',
    files.length ? `改动的文件：${files.join('、')}${more > 0 ? ` 等 ${h.files.length} 个` : ''}` : '',
  ]
    .filter(Boolean)
    .join('\n')
}

function peersText(peers: { name: string; role: string }[], locale: Locale): string {
  const list = peers.map(p => `- ${p.name}${p.role ? (en(locale) ? `: ${p.role}` : `：${p.role}`) : ''}`).join('\n')
  return en(locale)
    ? `AI members in this channel can hand work to each other: if another member should take over, write "@name" followed by what they should do in your reply, and the channel will hand it to them along with your reply and the files you changed. Only do this when it is really needed; if no handoff is needed, do not @ anyone.\nOther AI members in this channel:\n${list}`
    : `这个频道允许 AI 成员互相派活：需要别的成员接着做时，在回复里写「@名字」和要他做的事，频道会把活交给他，并带上你的回复和改动的文件。确实需要时才这样做；不用交接就不要写 @。\n频道里的其他 AI 成员：\n${list}`
}

/** 置顶资料每条、合计最多这么多字（派活提示词里，超出的截掉） */
export const PINNED_ITEM_CHARS = 1000
export const PINNED_CHARS = 4000

/** 置顶资料：多行压成一行，每条和合计都截断 */
function pinnedRefs(lines: string[]): string[] {
  const out: string[] = []
  let total = 0
  for (const line of lines) {
    const flat = line.replace(/\s*\n\s*/g, ' ').trim()
    const item = flat.length > PINNED_ITEM_CHARS ? `${cut(flat, 0, PINNED_ITEM_CHARS)}…` : flat
    if (!item || total + item.length > PINNED_CHARS) break
    out.push(item)
    total += item.length
  }
  return out
}

function leadContext({ locale, leadMembers = [], leadWake, dispatchOnly }: DispatchInput): string {
  const english = en(locale)
  return [
    english
      ? 'You lead this channel. Use pixelsky_channel to collaborate.'
      : '你是这个频道的主 Agent，可通过 pixelsky_channel 协作。',
    english
      ? 'member_list shows permissions and shared accounts. get_quota reads member quotas without assigning work.'
      : 'member_list 可查看成员权限和账号共享关系，get_quota 可直接查询成员额度，无需派活。',
    dispatchOnly &&
      (english
        ? 'The user wants you to coordinate only. Delegate edits.'
        : '用户指定你只负责协调，修改工作请交给成员。'),
    leadWake === false
      ? english
        ? 'Auto-wake is off. Use get_status or wait for results.'
        : '自动唤醒已关闭，可用 get_status 或 wait 查看结果。'
      : english
        ? 'Results of assign_task come back automatically.'
        : 'assign_task 派出的任务会自动回传结果。',
    english ? 'Available members' : '可用成员',
    ...(leadMembers.length ? leadMembers.map(line => '- ' + line) : [english ? '(none)' : '（暂无）']),
  ]
    .filter(Boolean)
    .join('\n')
}

/** 第一次派给一个会话的提示词（§4.2） */
export function dispatchPrompt(input: DispatchInput): string {
  const { locale, channel } = input
  const parts: string[] = []
  const together = input.together?.length ? input.together : null
  const pinned = pinnedRefs(input.pinned ?? [])
  if (en(locale)) {
    parts.push(
      `You have received a task in the channel #${channel.name}.${channel.topic ? ` (Channel topic: ${channel.topic})` : ''}\nHanded to you by: ${input.author}` +
        (together ? `\nThis message went to every AI member in the channel; ${together.join(', ')} got it too.` : ''),
    )
    if (input.instructions.trim()) parts.push(`Your role:\n${input.instructions.trim()}`)
    if (input.duty?.trim()) parts.push(`Your part in this channel:\n${input.duty.trim()}`)
    if (input.workspace) parts.push(input.workspace)
    if (input.notes?.trim()) parts.push(`Channel guidelines (follow them for every task here):\n${input.notes.trim()}`)
    if (pinned.length) parts.push(`Pinned reference in this channel:\n${pinned.map(p => `- ${p}`).join('\n')}`)
    const linked = linkedSessionsText(input.linkedSessions, locale)
    if (linked) parts.push(linked)
    if (input.history.length) parts.push(`Recent discussion (oldest first):\n${input.history.join('\n')}`)
    if (input.quoted) parts.push(`Quoted message:\n> ${input.quoted.replace(/\n/g, '\n> ')}`)
    if (input.handoff) parts.push(handoffText(input.handoff, locale, !!input.tools))
    parts.push(
      `The request:\n${[input.request.trim(), attachedNote(input.attached?.images ?? 0, input.attached?.files ?? 0, locale)].filter(Boolean).join('\n')}`,
    )
    if (input.leadMembers) return [...parts, leadContext(input)].join('\n\n')
    if (input.peers?.length) parts.push(peersText(input.peers, locale))
    if (input.tools) parts.push(toolsText(input.tools, locale))
    parts.push(
      'When you are done, end with one or two paragraphs summarizing what you did, which files you changed and anything left unfinished.\nIf you cannot go on until a person makes a choice, put the question on its own line starting with "Needs your decision:". If there is nothing to decide, leave that line out. Things to review, accept or note belong in the summary.',
    )
  } else {
    parts.push(
      `你在协作频道 #${channel.name} 里收到一项活。${channel.topic ? `（频道主题：${channel.topic}）` : ''}\n交给你的人：${input.author}` +
        (together ? `\n这条消息发给了频道里全体 AI 成员，${together.join('、')} 也同时收到了。` : ''),
    )
    if (input.instructions.trim()) parts.push(`你的职责：\n${input.instructions.trim()}`)
    if (input.duty?.trim()) parts.push(`你在这个频道里负责：\n${input.duty.trim()}`)
    if (input.workspace) parts.push(input.workspace)
    if (input.notes?.trim()) parts.push(`频道说明（这个频道里每项活都要照着做）：\n${input.notes.trim()}`)
    if (pinned.length) parts.push(`频道里置顶的资料：\n${pinned.map(p => `- ${p}`).join('\n')}`)
    const linked = linkedSessionsText(input.linkedSessions, locale)
    if (linked) parts.push(linked)
    if (input.history.length) parts.push(`最近的讨论（从旧到新）：\n${input.history.join('\n')}`)
    if (input.quoted) parts.push(`引用的消息：\n> ${input.quoted.replace(/\n/g, '\n> ')}`)
    if (input.handoff) parts.push(handoffText(input.handoff, locale, !!input.tools))
    parts.push(
      `这次的要求：\n${[input.request.trim(), attachedNote(input.attached?.images ?? 0, input.attached?.files ?? 0, locale)].filter(Boolean).join('\n')}`,
    )
    if (input.leadMembers) return [...parts, leadContext(input)].join('\n\n')
    if (input.peers?.length) parts.push(peersText(input.peers, locale))
    if (input.tools) parts.push(toolsText(input.tools, locale))
    parts.push(
      '做完后，最后用一两段话总结：做了什么、改了哪些文件、有没有没做完的。\n如果有人不选就没法继续的事，单独写一行，以「需要你决定：」开头；没有就不要写这一行。请对方过目、验收、知道一下的，写在总结里。',
    )
  }
  return parts.join('\n\n')
}

/** 牵头的唤醒卡回复只有这个标记：不发到频道（docs/multica-learn.md §11.2） */
export const isSilent = (text: string): boolean => /^\s*\[silent\]\s*$/i.test(text)

/**
 * 牵头被成员交回的结果叫起来：这次的要求（交回的结果在交接那一段里）。
 * propose：频道不允许互相派活、靠自动放行叫醒的（回复里 @ 不会派活），接着做的活用 task_propose 派
 */
export function leadWakeRequest(locale: Locale, dispatchOnly: boolean, propose = false): string {
  if (en(locale))
    return [
      'You lead this channel. A member has handed back the result above (without @-ing anyone). Decide what happens next:',
      propose
        ? '- More work is needed: give it to the right member with task_propose (it is sent right away) and say clearly what they should do;'
        : '- More work is needed: @ the right member and say clearly what they should do;',
      '- You cannot go on until a person makes a choice: put the question on its own line starting with "Needs your decision:" (not for things to review or note);',
      '- The work is finished: sum up the outcome in a sentence or two;',
      '- Nothing to add: reply with just [silent] (nothing is posted to the channel).',
      ...(dispatchOnly
        ? ['You only assign and coordinate: do not change code or files yourself; hand the work to the right member.']
        : []),
    ].join('\n')
  return [
    '你是这个频道的牵头。上面是成员交回的结果（回复里没有 @ 别人）。决定下一步：',
    propose
      ? '- 还要接着做：用 task_propose 派给对应的成员（会直接派出），写清楚要他做什么；'
      : '- 还要接着做：@ 对应的成员，写清楚要他做什么；',
    '- 人不选就没法继续：单独写一行，以「需要你决定：」开头（请人过目、知道一下的不算）；',
    '- 这件事做完了：用一两句话总结结果；',
    '- 没什么要说的：只回复 [silent]（不会发到频道里）。',
    ...(dispatchOnly ? ['你只负责分派和协调：不要自己改代码或文件，要做的活交给对应的成员。'] : []),
  ].join('\n')
}

/** 同一条接力上又有成员交回结果：拼进牵头还没做完的那张唤醒卡 */
export function leadWakeMore(locale: Locale, h: Handoff, tools: boolean): string {
  return `${handoffText(h, locale, tools)}\n${en(locale) ? 'Take this into account when you decide the next step.' : '决定下一步时一起考虑。'}`
}

/** 事项唤醒（docs/multica-learn.md §11.6）盯着的卡现在的样子：提示词里带上，被叫的成员不用自己去翻 */
export type WakeupTarget = {
  title: string
  /** 负责人（流程卡没有） */
  owner?: string | null
  summary?: string | null
  decision?: string | null
  /** 最后一次发回的结果（截断过） */
  result?: string | null
  /** 结果那条消息的 id：截断时写明怎么读全文；被叫的成员没有频道工具时不给 */
  resultId?: string | null
} & ({ kind: 'task'; status: ChannelTaskStatus } | { kind: 'flow'; status: ChannelFlow['status']; steps: string[] })

const FLOW_STATUS: Record<ChannelFlow['status'], [string, string]> = {
  planning: ['在拆', 'planning'],
  draft: ['草稿', 'draft'],
  running: ['进行中', 'running'],
  paused: ['暂停了', 'paused'],
  done: ['全部交付了', 'all delivered'],
  stopped: ['已停止', 'stopped'],
}

/** 盯着的卡的结果最多带这么多字 */
export const WAKEUP_RESULT_CHARS = 4000

/**
 * 唤醒这一轮的要求（§11.6）：为什么叫、唤醒指令、盯着的卡现在怎样，最后说明没什么要说的回 [silent]。
 * 指令以 / 开头（斜杠命令）时原样发，前后不拼东西（AGENTS.md「往用户消息前拼内容」）。
 * merged：并进排着的别的一轮（追加要求），那一轮照常回复，不带 [silent] 那句
 */
export function wakeupRequest(input: {
  locale: Locale
  kind: 'at' | 'every' | 'ended'
  text: string
  /** 盯着的卡；找不到时（团队卡不在缓存、最近的消息里也没有）为 null，不写那几行 */
  target: WakeupTarget | null
  merged?: boolean
}): string {
  const text = input.text.trim()
  if (text.startsWith('/')) return text
  const e = en(input.locale)
  const t = input.target
  const status = t ? (t.kind === 'task' ? STATUS[t.status] : FLOW_STATUS[t.status])[e ? 1 : 0] : ''
  const why = e
    ? {
        at: 'It is the time you were asked to come back',
        every: 'Scheduled check',
        ended: 'What you were waiting for has ended',
      }
    : { at: '到了约定回来看的时间', every: '定期检查的时间到了', ended: '等着的那件事结束了' }
  const original = t?.result?.trim() ?? ''
  const clipped = original.length > WAKEUP_RESULT_CHARS
  const result = clipped ? `${cut(original, 0, WAKEUP_RESULT_CHARS)}…` : original
  const more = t?.resultId && clipped ? `\n${fullNote(input.locale, t.resultId, resultLength(original))}` : ''
  const quote = result ? `> ${result.replace(/\n/g, '\n> ')}${more}` : ''
  const steps = t?.kind === 'flow' ? t.steps : []
  if (e)
    return [
      `(Wakeup: ${why[input.kind]}.)\n${text}`,
      t &&
        [
          `The card you are watching: ${t.kind === 'flow' ? 'flow ' : ''}"${t.title}" · ${status}${t.owner ? ` · assigned to ${t.owner}` : ''}`,
          t.summary?.trim() ? `Summary: ${t.summary.trim()}` : '',
          t.decision?.trim() ? `Waiting for a decision: ${t.decision.trim()}` : '',
          quote ? `Latest result:\n${quote}` : '',
          steps.length ? `Steps:\n${steps.join('\n')}` : '',
        ]
          .filter(Boolean)
          .join('\n'),
      input.merged
        ? ''
        : 'If there is nothing worth reporting, reply with just [silent] (nothing is posted to the channel).',
    ]
      .filter(Boolean)
      .join('\n\n')
  return [
    `（事项唤醒：${why[input.kind]}）\n${text}`,
    t &&
      [
        `盯着的卡：${t.kind === 'flow' ? '流程' : ''}「${t.title}」· ${status}${t.owner ? ` · 负责人 ${t.owner}` : ''}`,
        t.summary?.trim() ? `摘要：${t.summary.trim()}` : '',
        t.decision?.trim() ? `等人决定的：${t.decision.trim()}` : '',
        quote ? `最后的结果：\n${quote}` : '',
        steps.length ? `步骤：\n${steps.join('\n')}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
    input.merged ? '' : '查完没有要说的，只回复 [silent]（不会发到频道里）。',
  ]
    .filter(Boolean)
    .join('\n\n')
}

/** 回复任务卡 = 追加要求：会话里已经有上下文，只带原文（§7.1） */
/** 任务卡合并有冲突：让成员把基础分支合进自己的分支（docs/ui/channels-local-rest.md §3.1） */
export function resolvePrompt(locale: Locale, base: string | null, files: readonly string[]): string {
  const list = files.slice(0, 20).join(', ')
  const b = base ?? (en(locale) ? 'the main branch' : '主分支')
  return en(locale)
    ? `Merging back into ${b} conflicts${list ? ` (${list})` : ''}. Merge ${b} into your branch, resolve the conflicts, run the tests and commit.`
    : `合并回 ${b} 时有冲突${list ? `（${list}）` : ''}。先把 ${b} 合进你的分支，解决冲突、跑测试、提交。`
}

export function followUpPrompt(input: { locale: Locale; channel: string; author: string; text: string }): string {
  return en(input.locale)
    ? `${input.text.trim()}\n\n(From #${input.channel}, ${input.author})`
    : `${input.text.trim()}\n\n（来自频道 #${input.channel}，${input.author}）`
}

/** 做到一半失败 / 停止后重试：和错误卡片的「重试」一样，发一条「继续」 */
export const continuePrompt = (locale: Locale): string => (en(locale) ? 'Try again' : '继续')

// ---------------------------------------------------------------------------
// 流程（docs/ui/channels-pipeline.md §4.4）
// ---------------------------------------------------------------------------

/** 流程概览里的一行：「② 写代码 · 程序员 · 已交付」 */
export interface FlowLine {
  no: string
  title: string
  member: string
  status: string
  /** 这一行就是收到提示词的这一步 */
  self?: boolean
}

/** 依赖步骤交上来的东西 */
export interface FlowInput {
  no: string
  title: string
  member: string
  summary: string
  /** 交付时的要点 */
  points?: string[]
  files: string[]
  /** 交付时说还没做完、没验证到的（含要用户定的） */
  open?: string[]
}

export interface FlowStepPromptInput {
  locale: Locale
  channel: { name: string; topic: string | null }
  notes?: string | null
  pinned?: string[]
  linkedSessions?: LinkedSessionRef[]
  instructions: string
  duty?: string
  workspace?: string
  flow: string
  /** 分工提案里定下来的要点和还没定的 */
  brief?: FlowBriefInput | null
  lines: FlowLine[]
  step: {
    no: string
    title: string
    kind: 'work' | 'review' | 'summary'
    /** 按模板拆的：调研 / 写改动说明 / 修改；goal 是这一步要交付什么 */
    role?: 'research' | 'brief' | 'change' | null
    goal?: string | null
  }
  inputs: FlowInput[]
  /** 审查步骤：被审的那一步 */
  target?: FlowInput | null
  /** 流程里别的成员（member_ask 能问的） */
  peers: string[]
  /** 这一步在独立的 Git 副本里做（第 11 项）：分支、基于哪个分支（null 是主目录的当前提交） */
  copy?: { branch: string; base: string | null } | null
  /** 汇合步骤：前面的步骤各在哪个分支上，要合并进主目录 */
  merge?: { no: string; title: string; branch: string }[]
  /** 在主目录做、后面几步会从主目录分出副本：交付前要提交，不然副本里没有这一步的改动 */
  forks?: boolean
  /** 汇合步骤：好几个分支都改了的文件（steps 是步骤序号） */
  overlap?: { path: string; steps: string[] }[]
}

/** 要点（和 shared 的 FlowBrief 同形，by 不用） */
export interface FlowBriefInput {
  goal: string
  facts: { k: string; v: string }[]
  open: { q: string; required: boolean }[]
}

/** 要点写进提示词：目标、定下来的、还没定的（还没定的按合理默认值定，交付时写明） */
function briefText(b: FlowBriefInput | null | undefined, locale: Locale): string {
  if (!b || (!b.goal && !b.facts.length && !b.open.length)) return ''
  const lines: string[] = []
  if (en(locale)) {
    if (b.goal) lines.push(`Goal: ${b.goal}`)
    for (const f of b.facts) lines.push(`- ${f.k}: ${f.v}`)
    if (b.open.length)
      lines.push(
        `Not decided yet (use a sensible default and say what you chose when you deliver): ${b.open.map(o => o.q).join('; ')}`,
      )
    return `What the people in the channel agreed on (follow it):\n${lines.join('\n')}`
  }
  if (b.goal) lines.push(`目标：${b.goal}`)
  for (const f of b.facts) lines.push(`- ${f.k}：${f.v}`)
  if (b.open.length) lines.push(`还没定的（按合理默认值定，交付时写明你定了什么）：${b.open.map(o => o.q).join('；')}`)
  return `频道里大家定下来的要点（照着做）：\n${lines.join('\n')}`
}

function inputText(i: FlowInput, locale: Locale): string {
  const files = i.files.slice(0, HANDOFF_FILES)
  const more = i.files.length - files.length
  const list = files.length
    ? en(locale)
      ? `\n  Files: ${files.join(', ')}${more > 0 ? ` and ${more} more` : ''}`
      : `\n  文件：${files.join('、')}${more > 0 ? ` 等 ${i.files.length} 个` : ''}`
    : ''
  const open = i.open?.length
    ? en(locale)
      ? `\n  Not done / not verified: ${i.open.join('; ')}`
      : `\n  没做完 / 没验证：${i.open.join('；')}`
    : ''
  const points = i.points?.length ? i.points.map(p => `\n  · ${p}`).join('') : ''
  return en(locale)
    ? `- ${i.no} ${i.title} (${i.member}): ${i.summary}${points}${list}${open}`
    : `- ${i.no} ${i.title}（${i.member}）：${i.summary}${points}${list}${open}`
}

/**
 * 按模板拆的步骤各自怎么做、交什么（尽量让模型少写）：调研只交结论和带行号的文件（软件拿它给修改的人做阅读清单），
 * 改动说明只写改哪、改成什么、验收标准，修改先读阅读清单、不全项目搜；检查软件会跑，修改的人不用贴输出
 */
function roleHint(role: FlowStepPromptInput['step']['role'], locale: Locale): string {
  if (!role) return ''
  if (en(locale))
    return role === 'research'
      ? 'This step only looks into things: do not change any files. In task_done, summary is the overall conclusion in one or two sentences, points holds the individual conclusions (one short sentence each), and files lists the relevant files as path:start-end line ranges; the next steps read exactly those.'
      : role === 'brief'
        ? 'Write the change brief from the research above: which files to change, what each should become, and the acceptance criteria. Do not change files and do not repeat the research. In task_done, summary is the brief and files are the files to change.'
        : 'Follow the brief above. Read the files and line ranges listed under the earlier steps first instead of searching the whole project. The app runs the checks (typecheck / tests) after you deliver, so do not paste their output; in task_done keep summary to one or two lines.'
  return role === 'research'
    ? '这一步只调研，不改任何文件。task_done 的 summary 用一两句写总的结论，分项的结论放 points（一条一句短话），files 写相关文件，每个写成「路径:起-止」行号范围；后面的步骤就读这些。'
    : role === 'brief'
      ? '根据上面的调研写改动说明：改哪些文件、各改成什么样、验收标准。不改文件，也不用复述调研。task_done 的 summary 就是改动说明，files 写要改的文件。'
      : '按上面的说明改。先读前面步骤列出的文件和行号范围，不要全项目搜。交付后软件会跑检查（typecheck / 测试），不用贴输出；task_done 的 summary 写一两句就行。'
}

/** 流程里一步的提示词：流程概览、这一步要做什么、依赖交上来的东西、怎么交付 */
export function flowStepPrompt(input: FlowStepPromptInput): string {
  const { locale, channel, step } = input
  const pinned = pinnedRefs(input.pinned ?? [])
  const overview = input.lines
    .map(l => `${l.self ? '→ ' : '  '}${l.no} ${l.title} · ${l.member} · ${l.status}`)
    .join('\n')
  const peers = input.peers.length ? input.peers.join(en(locale) ? ', ' : '、') : null
  if (en(locale))
    return [
      `You are doing one step of the flow "${input.flow}" in the channel #${channel.name}.${channel.topic ? ` (Channel topic: ${channel.topic})` : ''}`,
      input.instructions.trim() ? `Your role:\n${input.instructions.trim()}` : '',
      input.duty?.trim() ? `Your part in this channel:\n${input.duty.trim()}` : '',
      input.workspace ?? '',
      input.notes?.trim() ? `Channel guidelines:\n${input.notes.trim()}` : '',
      pinned.length ? `Pinned reference:\n${pinned.map(p => `- ${p}`).join('\n')}` : '',
      linkedSessionsText(input.linkedSessions, locale),
      briefText(input.brief, locale),
      `The flow (→ is your step):\n${overview}`,
      input.inputs.length
        ? `Delivered by earlier steps:\n${input.inputs.map(i => inputText(i, locale)).join('\n')}`
        : '',
      input.target
        ? `Review ${input.target.no} "${input.target.title}" by ${input.target.member}. Look at the actual changes with git diff / git status. Run the checks you need yourself; do not take the earlier step's word for test results. If something is wrong, reject it so they fix it; do not change the code yourself. When done, call task_done with verdict "pass", or "reject" plus issues (one problem per item, concrete enough to fix).`
        : '',
      step.kind === 'summary'
        ? 'This is the final step: read what every step delivered, check that the pieces fit together, and write a summary for the user (what was done, which files, anything unresolved). Keep what you or a reviewer actually verified separate from what earlier steps only claimed, and list every "not done" item they handed over as is.'
        : '',
      input.copy
        ? `You work in a separate Git copy on branch ${input.copy.branch}${input.copy.base ? ` (based on ${input.copy.base})` : ''}. Do not switch branches and do not touch the project's main folder. Before task_done, commit your changes and output files to this branch (git add -A && git commit): later steps take your work from the branch. Anything left uncommitted is committed for you when the next step starts.`
        : '',
      input.merge?.length
        ? `Earlier steps worked on their own branches:\n${input.merge.map(m => `- ${m.no} ${m.title}: ${m.branch}`).join('\n')}\nFirst check with git status that this folder is clean, then git merge --no-ff each branch. Resolve conflicts yourself and explain them in the task_done summary; run the checks after merging, then call task_done.`
        : '',
      input.overlap?.length
        ? `These files were changed on more than one branch; take extra care when merging them:\n${input.overlap.map(o => `- ${o.path} (${o.steps.join(', ')})`).join('\n')}`
        : '',
      input.forks
        ? 'The next steps branch off from the current commit of this folder. Before task_done, commit the files you changed in this step (only yours, not git add -A); otherwise the next steps will not see them.'
        : '',
      `Your step: ${step.no} ${step.title}`,
      step.goal ? `Deliver: ${step.goal}` : '',
      roleHint(step.role, locale),
      `When you are really done, call the task_done tool (summary, files you changed); the flow moves on only after task_done. The channel shows your task_done headline (or summary) as a single line on the step's receipt: write headline as one short plain sentence on what was accomplished (no file paths, no test logs; files go in files). Put up to 3 short key points in points, up to 2 unfinished/unverified items in open, and anything only the user can decide in decide as "Question? | Option A (recommended) | Option B" so the receipt shows decision buttons. Your reply text itself stays short too, two or three lines at most; do not repeat the summary or list every detail. If you need something from another member${peers ? ` (${peers})` : ''}, call member_ask and then end your turn; the answer will be sent to you as a new message. If something only the user can decide is missing (it changes the result and you cannot infer it), call user_ask and end your turn instead of guessing or stopping; keep doing the parts that do not depend on it.`,
      deliveryFallback(locale),
      attachmentHint(locale),
    ]
      .filter(Boolean)
      .join('\n\n')
  return [
    `你在协作频道 #${channel.name} 里做流程「${input.flow}」的一步。${channel.topic ? `（频道主题：${channel.topic}）` : ''}`,
    input.instructions.trim() ? `你的职责：\n${input.instructions.trim()}` : '',
    input.duty?.trim() ? `你在这个频道里负责：\n${input.duty.trim()}` : '',
    input.workspace ?? '',
    input.notes?.trim() ? `频道说明：\n${input.notes.trim()}` : '',
    pinned.length ? `频道里置顶的资料：\n${pinned.map(p => `- ${p}`).join('\n')}` : '',
    linkedSessionsText(input.linkedSessions, locale),
    briefText(input.brief, locale),
    `整个流程（→ 是你这一步）：\n${overview}`,
    input.inputs.length ? `前面的步骤交上来的：\n${input.inputs.map(i => inputText(i, locale)).join('\n')}` : '',
    input.target
      ? `审查 ${input.target.no}「${input.target.title}」（${input.target.member} 做的）。用 git diff / git status 看实际改动。需要的检查自己跑一遍，不要采信前一步说的测试结果；有问题打回给它改，不要自己动手改代码。审完调用 task_done：verdict 写 "pass"（通过）或 "reject"（打回），打回时 issues 一条写一个问题，要具体到能照着改。`
      : '',
    step.kind === 'summary'
      ? '这是最后一步：读每一步交上来的东西，确认它们接得上，给用户写一份总结（做了什么、改了哪些文件、还有什么没解决）。亲自验证过的（你或审查跑过的）和前面步骤只是声称的分开写；前面交上来的「没做完」原样列出。'
      : '',
    input.copy
      ? `你在独立的 Git 副本里做这一步（分支 ${input.copy.branch}${input.copy.base ? `，基于 ${input.copy.base}` : ''}）。别切换分支，别动项目主目录。调用 task_done 之前把改动和产出的文件提交到这个分支（git add -A && git commit），后面的步骤按分支取你的东西；漏了的，下一步开始时会替你提交。`
      : '',
    input.merge?.length
      ? `前面的步骤各在自己的分支上：\n${input.merge.map(m => `- ${m.no} ${m.title}：${m.branch}`).join('\n')}\n先用 git status 确认当前目录干净，再逐个 git merge --no-ff 这些分支；有冲突自己解决，并在 task_done 的摘要里说明；合并后跑一遍检查再调用 task_done。`
      : '',
    input.overlap?.length
      ? `这些文件在好几个分支上都改了，合并时格外留意：\n${input.overlap.map(o => `- ${o.path}（${o.steps.join('、')}）`).join('\n')}`
      : '',
    input.forks
      ? '后面的步骤会从这个目录的当前提交分出去。调用 task_done 之前把你这一步改的文件提交（只提交你改的，别用 git add -A），不然后面的步骤看不到。'
      : '',
    `你这一步：${step.no} ${step.title}`,
    step.goal ? `要交付：${step.goal}` : '',
    roleHint(step.role, locale),
    `确实做完了再调用 task_done 工具交付（摘要、你改的文件）；流程只在 task_done 之后往下走。频道只在交付气泡外露出一句话：把最重要的一句结果写进 headline（没有就用 summary），写大白话、不写文件路径和测试输出（文件放 files 里）。展开细节放 points（最多 3 条短句），没做完或没验证的放 open（最多 2 条）。要用户拍板的放 decide，格式「问题？｜选项1（建议）｜选项2」，气泡上会直接生成按钮。回复正文也要短，最多两三行，不要把摘要再说一遍或逐条列细节。需要别的成员${peers ? `（${peers}）` : ''}提供东西时，调用 member_ask，然后结束这一轮，回答会作为新消息发给你。缺了只有用户能定的信息（影响结果、又推不出来）时，调用 user_ask 问用户再结束这一轮，不要瞎猜，也不要直接停下；不依赖它的部分先做。`,
    deliveryFallback(locale),
    attachmentHint(locale),
  ]
    .filter(Boolean)
    .join('\n\n')
}

/** 让成员拆流程的提示词 */
export function flowPlanPrompt(input: {
  locale: Locale
  channel: string
  request: string
  members: { name: string; role: string }[]
  /** 牵头成员按用户不带 @ 的消息自动拆的：只是问题时直接回答 */
  auto?: boolean
  /** 牵头分派（docs/ui/channels-auto-route.md）：一个成员一次能做完的，只给一步、交给职责最合适的那个，软件直接派活 */
  route?: boolean
  /** 用户 @ 它派的活：先出计划，一个人能做完的计划可以只有一步给它自己 */
  mention?: boolean
  /** 换人接手时：前一个成员拆到哪了、用户答过什么 */
  handover?: string
  /** 工作区一段（shared/channels/workspace.ts 的 workspaceText）：拟计划时也要知道去哪找代码 */
  workspace?: string
  linkedSessions?: LinkedSessionRef[]
}): string {
  const sep = en(input.locale) ? ': ' : '：'
  const list = input.members.map(m => `- ${m.name}${m.role ? `${sep}${m.role}` : ''}`).join('\n')
  if (en(input.locale))
    return [
      `In the channel #${input.channel}, the user wants this done by several AI members as a flow:\n${input.request}`,
      `Members you can use:\n${list}`,
      input.workspace ?? '',
      linkedSessionsText(input.linkedSessions, input.locale),
      'You are in plan mode (read-only): look, do not change anything. Deliver through task_done; do not call ExitPlanMode or ask to leave plan mode. Look into things yourself: do not start subagents (Agent / Task tools), and do not end your turn to wait for results; call task_done in this same turn.',
      'Pick a template and fill in its blanks; the app builds the steps, checks and the final report (do not add a summary step, and do not write steps). template: "small" (clear and small: just change), "std" (look first, then change; the default) or "big" (several things to look into in parallel, then change). research: what to look into, each {title (at most 12 characters), goal (one line: what conclusion to deliver), member}; leave member empty to do it yourself (preferred for a single topic); "small" has none, "std" uses only the first. changes: who changes what, each {title (at most 12 characters), goal (one line: what to deliver), member}; changes run in parallel, so they must not touch the same files. review: leave empty by default (no review); fill in the reviewing member only when the user asks for a review (it may be you or the member who made the change). With several research items you write the change brief yourself before the changes start. Do not do the work yourself.',
      'Ask first, all at once: if something changes the result and cannot be inferred, call task_done once with summary and questions (at most 6, each {q, options}: 2-4 short options where possible) and no steps. The answers will be sent to you. Ask only what really matters; if nothing, skip this.',
      'Then deliver the complete plan in one go, without asking again: template, research, changes, review, and brief: goal (one line), facts (what was decided, {k, v}; things you decided for the user get suggested: true, e.g. acceptance criteria or tech stack nobody named). Leave open empty. Also give title: a short name for the plan (at most 20 characters), not a copy of the request. Nobody starts yet: the user can edit it or ask for changes, and starts it when ready.',
      toolLookup(input.locale),
      'If the task_done tool is not available to you, put exactly the same JSON (summary, title, questions or template, research, changes, review and brief) in a ```json block at the end of your reply instead; the app reads it from there.',
      input.auto && input.route
        ? 'You are the lead of this channel and the user did not name anyone. If this is just a question, do not call task_done: answer directly in your reply. If one member can finish it in one go, use template "small" with exactly one changes item assigned to the member whose role fits best (when two fit equally, prefer the one marked less busy; it may be you); its goal says what to do and, briefly, why that member. The app assigns it right away, no draft. Use more only when it really needs several members.'
        : input.auto
          ? 'You are the lead of this channel and the user did not name anyone. If this is just a question, or one member can finish it in one go, do not call task_done: answer directly in your reply.'
          : '',
      input.mention
        ? 'The user named you for this. Plan it before doing anything; if you can do it alone, a one-step plan assigned to yourself is fine. If it is only a question that needs no changes, answer directly and do not call task_done.'
        : '',
      input.handover
        ? `You are taking over from another member. Where they got to:\n${input.handover}\nKeep the user's answers and decisions; deliver the complete plan.`
        : '',
    ]
      .filter(Boolean)
      .join('\n\n')
  return [
    `用户想在频道 #${input.channel} 里让几个 AI 成员按流程做这件事：\n${input.request}`,
    `能用的成员：\n${list}`,
    input.workspace ?? '',
    linkedSessionsText(input.linkedSessions, input.locale),
    '你现在在计划模式（只读）：只看不改。计划用 task_done 交，不要调用 ExitPlanMode，也不要申请退出计划模式。自己看代码，不要开子智能体（Agent / Task 工具），也不要结束这一轮去等结果；在这一轮里就调用 task_done。',
    '选一个模板、填空；步骤、检查和最后的交付报告由软件生成（不要加汇总步骤，也不要写 steps）。template："small"（简单：需求明确、改动小，直接修改）、"std"（标准：先调研再修改，默认用它）、"big"（复杂：多个方向并行调研再修改）。research：调研什么，每项 {title（12 字以内）, goal（一句话：交付什么结论）, member}；member 留空就是你自己调研（只有一个方向时优先你自己）；small 不写，std 只用第一项。changes：谁改什么，每项 {title（12 字以内）, goal（一句话：交付什么）, member}；修改会同时做，不要让两项改同一批文件。review：默认留空，不审查；只有用户要求审查时才填审修改的成员（可以是你自己或执行修改的成员）。调研有好几项时，开始修改前由你写一份改动说明。不要自己动手做这件事。',
    '先问、一次问完：有影响结果、又推不出来的事要用户定时，先只调用一次 task_done，写 summary 和 questions（最多 6 个，每个 {q, options}，尽量给 2–4 个简短选项），不写 steps。用户答完会发给你。只问真正要紧的，没有就跳过这一步。',
    '然后一次交出完整计划，不要再追问：template、research、changes、review 和 brief：goal（一句话目标）、facts（定下来的，{k, v}；你替用户定的标 suggested: true，比如没人提的验收标准、技术栈），open 留空。再写 title：给计划起个短名字（20 字以内），不要照抄用户的原话。现在不会开工：用户可以直接改、或说要改哪里，确认后才开始。',
    toolLookup(input.locale),
    '如果你这边没有 task_done 工具，就把一模一样的 JSON（summary、title、questions 或 template、research、changes、review 和 brief）放在回复最后的 ```json 代码块里，软件会从那里读取。',
    input.auto && input.route
      ? '你是这个频道的牵头成员，用户没有点名交给谁。如果这只是个问题，不要调用 task_done，直接在回复里回答。如果一个成员一次就能做完，用 "small" 模板、changes 只写一项，交给职责最合适的那个成员（两个一样合适时挑标着手上活少的；也可以是你自己），goal 写做什么、再简短说为什么交给他。软件会直接派活，不出草稿。真要几个人分工时才多写。'
      : input.auto
        ? '你是这个频道的牵头成员，用户没有点名交给谁。如果这只是个问题，或者一个成员一次就能做完，不要调用 task_done，直接在回复里回答。'
        : '',
    input.mention
      ? '用户点名把这件事交给你。先拟计划，不要动手；你一个人能做完的，计划可以只有一步、交给你自己。如果只是个问题、不用改东西，直接在回复里回答，不要调用 task_done。'
      : '',
    input.handover
      ? `你接手另一个成员拟的计划。它做到这里：\n${input.handover}\n保留用户的回答和定下的东西，交出完整计划。`
      : '',
  ]
    .filter(Boolean)
    .join('\n\n')
}

const quote = (text: string): string => `> ${text.trim().replace(/\n/g, '\n> ')}`

/** 提案还没开工时，频道里有人接着说（补充细节、改主意、回答问题）：发给拆提案的成员改 */
export function flowRefinePrompt(input: {
  locale: Locale
  from: string
  text: string
  template?: string | null
  steps: { title: string; goal?: string | null; role?: string | null; member: string; deps: number[]; kind: string }[]
  brief: FlowBriefInput | null
  /** 带了图片 / 文件（这里只转文字） */
  attached?: boolean
}): string {
  const steps = input.steps
    .map(
      (s, i) =>
        `${i + 1}. ${s.title} · ${s.member}${s.role ? ` · ${s.role}` : ''}${s.deps.length ? ` · deps ${s.deps.join(',')}` : ''}${s.kind !== 'work' ? ` · ${s.kind}` : ''}${s.goal ? ` — ${s.goal}` : ''}`,
    )
    .join('\n')
  const brief = briefText(input.brief, input.locale)
  if (en(input.locale))
    return [
      `${input.from} said in the channel, about the proposal you made (nothing has started yet):\n${quote(input.text)}`,
      input.attached
        ? '(They also attached images or files; read them with the attachment_read tool if you need them.)'
        : '',
      input.template ? `Current template: ${input.template}` : '',
      `Current steps:\n${steps || '(none)'}`,
      brief ? `Current ${brief}` : '',
      'If this adds details or asks for changes, update the plan: call task_done again with the complete template (research, changes, review; or steps with goal on each step if you cannot use a template) and brief (facts gets what was just decided). Change only what they asked for and keep the rest, including edits they made on the card. Do not ask new questions. Then reply in one or two lines with what changed. If it does not change the proposal (just chat or a question), only reply; do not call task_done. Do not start the work.',
    ]
      .filter(Boolean)
      .join('\n\n')
  return [
    `${input.from} 在频道里接着说（关于你拆的提案，现在还没开工）：\n${quote(input.text)}`,
    input.attached ? '（还带了图片或文件；需要的话用 attachment_read 工具读）' : '',
    input.template ? `现在的模板：${input.template}` : '',
    `现在的步骤：\n${steps || '（还没有）'}`,
    brief ? `现在的${brief}` : '',
    '如果这是在补充细节或要你改，就更新计划：再调用一次 task_done，交回完整的 template（research、changes、review；不用模板时在 steps 每项写上 goal）和 brief（刚定下的写进 facts）。只改用户要改的，其余照旧，包括用户在卡上改过的分工；不要再提新问题。然后在回复里用一两句说改了什么。如果和计划无关（闲聊、提问），只在回复里回答，不要调用 task_done。不要开始干活。',
  ]
    .filter(Boolean)
    .join('\n\n')
}

/** 用户一次答完了拟计划时问的问题：接着一次交出完整计划 */
export function flowAnswersPrompt(locale: Locale, items: { q: string; a: string }[]): string {
  const list = items.map((x, i) => `${i + 1}. ${x.q}\n   ${en(locale) ? 'Answer' : '回答'}: ${x.a}`).join('\n')
  return en(locale)
    ? `The user answered your questions:\n${list}\n\nNow deliver the complete plan in one go with task_done (template, research, changes, review and brief, facts include these answers). Do not ask again.`
    : `用户回答了你的问题：\n${list}\n\n现在用 task_done 一次交出完整计划（template、research、changes、review 和 brief，facts 里带上这些回答）。不要再问。`
}

/** 别的成员问过来的问题（发给被问的成员） */
export function flowAskPrompt(locale: Locale, from: string, question: string): string {
  return en(locale)
    ? `${from} (another member of the flow) asks you:\n${quote(question)}\n\nAnswer in your reply; the answer will be passed to ${from}. Do not call task_done for this: answering does not change your own delivery.`
    : `${from}（流程里的另一个成员）问你：\n${quote(question)}\n\n直接在回复里回答，回答会转给 ${from}。这次不用调用 task_done，回答不改你自己的交付。`
}

/** 被问的成员的回答（发回给提问的人） */
export function flowAnswerPrompt(locale: Locale, from: string, answer: string): string {
  return en(locale)
    ? `${from}'s answer:\n${quote(answer)}\n\nContinue your step; call task_done when it is really done.`
    : `${from} 的回答：\n${quote(answer)}\n\n接着做你这一步，确实做完了再调用 task_done。`
}

/** 一轮做完了却没交付：提醒一次 */
export function flowRemindPrompt(locale: Locale): string {
  return en(locale)
    ? `Your turn ended without task_done, so the flow is still waiting on this step. If it is done, call task_done now (summary, files). If not, keep going, or say exactly what is missing. ${deliveryFallback(locale)}`
    : `你这一轮结束了，但还没有调用 task_done，流程还在等这一步。做完了就现在调用 task_done（摘要、文件）；没做完就接着做，或者写清楚还差什么。${deliveryFallback(locale)}`
}

/** 被审查打回：问题清单 */
export function flowRejectPrompt(
  locale: Locale,
  reviewer: string,
  issues: string[],
  round: number,
  max: number,
): string {
  const list = issues.map((x, i) => `${i + 1}. ${x}`).join('\n')
  return en(locale)
    ? `${reviewer} reviewed your step and sent it back (${round}/${max}):\n${list}\n\nFix these, then call task_done again.`
    : `${reviewer} 审查了你这一步，打回了（第 ${round} / ${max} 次）：\n${list}\n\n改好后再调用 task_done。`
}

/** 被审的那一步改完了：再审一次 */
export function flowReviewAgainPrompt(locale: Locale, target: FlowInput): string {
  return en(locale)
    ? `${target.no} "${target.title}" was changed after your review:\n${inputText(target, locale)}\n\nReview it again and call task_done with the verdict.`
    : `${target.no}「${target.title}」按你的意见改过了：\n${inputText(target, locale)}\n\n再审一次，审完调用 task_done 给出结论。`
}

/** 等的回答一直没来，你点了继续：自己判断 */
export function flowNoAnswerPrompt(locale: Locale): string {
  return en(locale)
    ? 'The answer you asked for did not come. Decide on your own, continue your step and call task_done when it is really done; note what you assumed.'
    : '你问的问题一直没等到回答。自己判断后接着做这一步，确实做完了再调用 task_done，并写明你做了什么假设。'
}

/** 人工关卡打回（第 12 项）：用户看了交付，要改的地方 */
export function flowGatePrompt(locale: Locale, note: string): string {
  return en(locale)
    ? `The user looked at what you delivered and wants changes:\n${quote(note)}\n\nMake the changes, then call task_done again.`
    : `用户看了你这一步交上来的东西，要你改：\n${quote(note)}\n\n改好后再调用 task_done。`
}
