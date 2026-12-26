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
  leadWake?: boolean
  dispatchOnly?: boolean
  /** 工具由会话挂载，任务只给当前角色和必要的协作约束。 */
  tools?: { relay: boolean; lead: boolean } | null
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
    ? 'Find task_done via tool_search / ToolSearch or exec: tools.mcp__pixelsky_channel__task_done.'
    : '找不到 task_done 时用 tool_search / ToolSearch，或 exec 的 tools.mcp__pixelsky_channel__task_done。'
}

/** flowRoundEnded 也接受回复末尾带 task_done: true 的 JSON 交付。 */
function deliveryFallback(locale: Locale): string {
  return en(locale)
    ? `${toolLookup(locale)} If unavailable, end with a fenced json block containing the same fields and "task_done":true.`
    : `${toolLookup(locale)}确实不可用时，末尾用 json 代码块交同样字段并加 "task_done":true。`
}

/** 工具用法由 MCP 提供，共用会话的角色、能否接力和自动唤醒则随任务变化。 */
function collaboration({ tools, locale, leadWake, dispatchOnly, attached }: DispatchInput): string {
  if (!tools) return ''
  const english = en(locale)
  const lines = [
    english
      ? `You are the channel ${tools.lead ? 'lead' : 'member'}. Use pixelsky_channel for discussion and collaboration as needed.`
      : `你是频道${tools.lead ? '主 Agent' : '成员'}，按需通过 pixelsky_channel 查阅讨论或与成员协作。`,
  ]
  if (tools.lead) {
    if (dispatchOnly) lines.push(english ? 'Coordinate only. Delegate edits.' : '只负责协调，修改交给成员。')
    if (leadWake === false)
      lines.push(
        english
          ? 'Auto-wake is off. Use get_status or wait for results.'
          : '自动唤醒已关闭，用 get_status 或 wait 查看结果。',
      )
  } else if (tools.relay) {
    lines.push(
      english
        ? 'Use either task_handover or @name for a handoff, never both.'
        : '允许接力，同一次交接只用 task_handover 或 @成员 其中一种。',
    )
  }
  if (attached?.images || attached?.files) lines.push(attachmentHint(locale))
  return lines.join('\n')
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
    if (input.tools) {
      parts.push(collaboration(input))
      if (input.tools.lead) return parts.join('\n\n')
    }
    if (input.peers?.length) parts.push(peersText(input.peers, locale))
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
    if (input.tools) {
      parts.push(collaboration(input))
      if (input.tools.lead) return parts.join('\n\n')
    }
    if (input.peers?.length) parts.push(peersText(input.peers, locale))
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
 * propose：频道不允许互相派活、靠自动放行叫醒的（回复里 @ 不会派活），接着做的活用 assign_task 派
 */
export function leadWakeRequest(locale: Locale, dispatchOnly: boolean, propose = false): string {
  if (en(locale))
    return [
      'You lead this channel. A member has handed back the result above (without @-ing anyone). Decide what happens next:',
      propose
        ? '- More work is needed: give it to the right member with assign_task (check for pending approval) and say clearly what they should do;'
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
      ? '- 还要接着做：用 assign_task 派给对应的成员（留意是否需要批准），写清楚要他做什么；'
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
  attached?: boolean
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
      ? 'Research only. No edits. Give conclusions in points and file:line-range references in files.'
      : role === 'brief'
        ? 'No edits. Write the change brief and acceptance criteria in summary, affected files in files.'
        : 'Follow the brief and read the cited lines first. The app runs checks after delivery. Omit logs.'
  return role === 'research'
    ? '只调研，不改文件。points 写分项结论，files 给出路径:起止行。'
    : role === 'brief'
      ? '不改文件。summary 写各处改动和验收标准，files 列要改的文件。'
      : '按说明修改，先读所列文件和行号。交付后软件跑检查，无需贴日志。'
}

/** 工具参数由 MCP 描述。当前步骤只需要自己的目标、约束和上游交付。 */
export function flowStepPrompt(input: FlowStepPromptInput): string {
  const { locale, channel, step, target, copy, merge, overlap } = input
  const english = en(locale)
  const pinned = pinnedRefs(input.pinned ?? [])
  const roles = [...new Set([input.instructions.trim(), input.duty?.trim()].filter(Boolean))]
  const readOnly = step.kind === 'review' || step.role === 'research' || step.role === 'brief'
  const title = `#${channel.name} · ${input.flow} · ${step.no} ${step.title}`
  const parts = [
    title,
    step.goal && step.goal !== step.title ? step.goal : '',
    channel.topic,
    roles.length ? (english ? 'Role: ' : '职责：') + roles.join('\n') : '',
    input.workspace,
    input.notes?.trim() ? (english ? 'Channel rules: ' : '频道约定：') + input.notes.trim() : '',
    pinned.length ? (english ? 'Pinned references:\n' : '置顶参考：\n') + pinned.join('\n') : '',
    linkedSessionsText(input.linkedSessions, locale),
    briefText(input.brief, locale),
    input.inputs.length
      ? (english ? 'Prior work:\n' : '上游交付：\n') + input.inputs.map(i => inputText(i, locale)).join('\n')
      : '',
  ]
  if (target) {
    parts.push(
      english
        ? 'Review the following work read-only. Verify it independently within scope. Report verdict pass or reject with specific issues.'
        : '只读审查以下交付。在允许范围内独立核验，不要采信前一步说的测试结果。verdict 填 pass 或 reject，打回时用 issues 列出具体问题。',
      inputText(target, locale),
    )
  }
  if (step.kind === 'summary')
    parts.push(
      english
        ? 'Final step: check the combined result, summarize changes and files, distinguish verified facts from claims and retain all unresolved items.'
        : '这是最后一步。核对整体结果，汇总改动和文件，把已核实的和只是声称的分开写，保留所有未完成项。',
    )
  if (copy) {
    const base = copy.base ? (english ? ` from ${copy.base}` : `，基于 ${copy.base}`) : ''
    parts.push(
      english
        ? `Stay on branch ${copy.branch}${base} in this copy. Do not touch the main folder.`
        : `仅在副本分支 ${copy.branch}${base} 工作，别切分支或改主目录。`,
    )
  }
  if (merge?.length) {
    parts.push(
      english
        ? 'Before editing, check for a clean working tree. Run git merge --no-ff for each branch, resolve and report conflicts, then verify.'
        : '先检查工作区干净，再逐个 git merge --no-ff，解决并说明冲突，合并后验证。',
      ...merge.map(m => `- ${m.no} ${m.title}: ${m.branch}`),
    )
  }
  if (overlap?.length)
    parts.push(
      english ? 'Files changed on multiple branches:' : '多分支重叠文件：',
      ...overlap.map(o => (english ? `- ${o.path} (${o.steps.join(', ')})` : `- ${o.path}（${o.steps.join('、')}）`)),
    )
  if (!readOnly && (copy || input.forks))
    parts.push(
      english
        ? 'If you made file changes, commit only your changes before delivery so downstream steps can use them.'
        : '若改了文件，交付前只提交自己的改动，供后续步骤使用。',
    )
  parts.push(
    roleHint(step.role, locale),
    english
      ? 'Use thread_read for flow progress. If blocked, ask via member_ask or user_ask and end the turn. When done, call task_done (summary, files, open). Keep the reply brief.'
      : '进度按需查 thread_read。需确认时用 member_ask 或 user_ask 后结束本轮。完成后用 task_done 交付（summary、files、open），简短回复。',
    deliveryFallback(locale),
    input.attached ? attachmentHint(locale) : '',
  )
  return parts.filter(Boolean).join('\n\n')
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
  const english = en(input.locale)
  const sep = english ? ': ' : '：'
  // 规划时要从本机可执行的成员中选人，执行步骤不再附带名单。
  const list = input.members.map(m => `- ${m.name}${m.role ? `${sep}${m.role}` : ''}`).join('\n')
  const parts = [
    `#${input.channel}\n${input.request}`,
    list && (english ? 'Eligible members:\n' : '可分派成员：\n') + list,
    input.workspace,
    linkedSessionsText(input.linkedSessions, input.locale),
    english
      ? 'Plan only. No edits, ExitPlanMode or subagents. Use task_done this turn. For essential unknowns, submit only summary and questions once.'
      : '只读拟计划，不改文件、不开子智能体、不退出计划模式。本轮用 task_done 提交。必须用户决定的事一次问完，只交 summary 和 questions。',
    english
      ? 'Otherwise submit title, summary, template (small: direct, std: research first, big: parallel research), research, changes, review and brief. No steps or final report. Parallel changes must not touch the same files. Review only if requested. Mark inferred facts suggested:true and leave open empty.'
      : '否则一次提交 title、summary、brief 和分工。选一个模板、填空：template 用 small（直接改）、std（先调研）或 big（并行调研）；填 research、changes、review，不写 steps，不要加汇总步骤。修改并行，不要让两项改同一批文件。仅用户要求时审查。代定的 facts 标 suggested:true，open 留空。',
    deliveryFallback(input.locale),
  ]
  if (input.auto) {
    parts.push(
      english
        ? 'You are the channel lead. Answer simple questions directly without task_done.'
        : '你是这个频道的牵头成员。纯问答直接回复，不用 task_done。',
    )
    parts.push(
      input.route
        ? english
          ? 'For one-person work, use small with one changes item. Pick the best fit, preferring lower load on ties. Explain why in goal. The app dispatches immediately.'
          : '单人能做完时用 small，changes 只写一项。按职责匹配，同等优先空闲者，goal 简述理由，软件直接派活。'
        : english
          ? 'Handle one-person work directly without task_done.'
          : '单人能完成的直接回复，不用 task_done。',
    )
  }
  if (input.mention)
    parts.push(
      english
        ? 'The user named you. Plan first. You may assign yourself one step. Answer simple questions directly without task_done.'
        : '用户点名把这件事交给你。先拟计划，不要动手，可只给自己一步。纯问答直接回复，不用 task_done。',
    )
  if (input.handover)
    parts.push(
      english
        ? `Keep the previous decisions and answers:\n${input.handover}`
        : `接手已有计划，保留已定事项和回答：\n${input.handover}`,
    )
  return parts.filter(Boolean).join('\n\n')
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
