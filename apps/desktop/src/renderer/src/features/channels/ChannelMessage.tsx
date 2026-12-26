import { useI18n } from '@/i18n/I18nProvider'
import { tr, translateMessage } from '../../i18n/core'
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { AtSign, BellRing, Check, CornerUpLeft, Forward, MessageSquareText, Pin, PinOff, Workflow } from 'lucide-react'
import { Avatar, Button, cn, CopyButton, EngineIcon, IconButton, useToast } from '@/ui'
import { appendComposerDraft } from '@/features/engine/drafts'
import { channelDraftKey } from './draftKey'
import { DEFAULT_LEAD_AUTO, SYSTEM_AUTHOR } from '../../../../shared/types/channels'
import { alertActions } from '../../../../shared/channels/alerts'
import { Markdown } from '@/ui/markdown/Markdown'
import { PathLinksProvider } from '@/features/files/PathLinksProvider'
import type { ChannelMember, ChannelTask, ChannelTextMessage } from '@/data/types'
import { excerpt, splitMentions } from './model'
import { formatClock, messageWorkspace } from './format'
import { channelActions, useChannels } from './store'
import { ImageAttachments } from '@/features/session/attachments/ImageAttachments'
import { FileAttachments } from '@/features/session/attachments/FileAttachments'
import type { ChannelAttachments } from '../../../../shared/types/channels'
import { getProviders } from '@/features/account/providers'
import { channelShort } from '@/features/model-channels/channelLabels'
import { effortLabel } from '@/features/engine/labels'
import { AgentAvatarFace } from './AgentAvatar'
import { GeneratedLine } from './GeneratedLine'
import { WakeupTag } from './WakeupParts'
import { messageWakeupTag } from './wakeupModel'
import { MemberChangeCard } from './MemberChangeCard'
import { SnapshotCard } from './SnapshotCard'
import { snapshotOf, stripSnapshotMarker } from '../../../../shared/channels/snapshot'

/** 成员头像：真人是圆形首字头像，AI 成员默认是圆角方块里的引擎图标，选了别的样式见 AgentAvatar.tsx */
export function MemberAvatar({
  member,
  size = 28,
  className,
}: {
  member: ChannelMember | undefined
  size?: number
  className?: string
}) {
  useI18n()
  if (member?.kind === 'agent') {
    if (member.avatar && member.avatar.style !== 'engine')
      return (
        <AgentAvatarFace
          avatar={member.avatar}
          name={member.name}
          engine={member.engine}
          size={size}
          className={className}
        />
      )
    return (
      <span
        className={cn(
          'inline-flex shrink-0 items-center justify-center rounded-md border border-line-subtle bg-subtle',
          className,
        )}
        style={{ width: size, height: size }}
      >
        <EngineIcon engine={member.engine} size={Math.round(size * 0.55)} />
      </span>
    )
  }
  return <Avatar name={member?.name ?? '?'} size={size} className={className} />
}

/** 机器显示名：本机（主进程不给名字）显示「这台电脑」 */
export function machineLabel(member: ChannelMember | undefined): string {
  if (member?.kind !== 'agent') return ''
  return member.machine || (member.machineId === 'local' ? tr('channels.thisComputer') : member.machineId)
}

/** 额度来源的短名：像素星空平台、自定义接口的名字；自有账号是 null */
export function agentCredit(member: ChannelMember | undefined): string | null {
  const settings = member?.kind === 'agent' ? member.config?.settings : undefined
  return settings?.platform
    ? channelShort('platform')
    : settings?.provider
      ? (getProviders().providers.find(p => p.id === settings.provider?.id)?.name ?? channelShort('custom'))
      : null
}

/** 额度来源（自有账号不写）· 模型 · 自己设过的推理强度 / Fast / Ultracode · 机器（AI 成员）；真人没有 */
export function agentMeta(member: ChannelMember | undefined): string | null {
  if (member?.kind !== 'agent') return null
  const settings = member.config?.settings
  return [
    agentCredit(member),
    member.model,
    settings?.effort && effortLabel(settings.effort),
    settings?.fast && 'Fast',
    settings?.ultracode && 'Ultracode',
    machineLabel(member),
  ]
    .filter(Boolean)
    .join(' · ')
}

/** 项目 · 机器（任务卡底部） */
export function agentPlace(member: ChannelMember | undefined): string {
  if (member?.kind !== 'agent') return ''
  return [member.project, machineLabel(member)].filter(Boolean).join(' · ')
}

/** Markdown 气泡里的路径可点（docs/ui/channels-local-rest.md §3.3 b）：按消息对应的会话或成员项目认 */
function MarkdownBubble({
  where,
  text,
  fade,
}: {
  where: { sessionId: string | null; projectId: string | null } | null
  text: string
  /** 任务回答直接读全文，普通长消息和流程回执仍用折叠预览。 */
  fade: string | null
}) {
  const body = fade ? <Folded text={text} fade={fade} /> : <Markdown text={text} />
  return where ? (
    <PathLinksProvider sessionId={where.sessionId} projectId={where.projectId}>
      {body}
    </PathLinksProvider>
  ) : (
    body
  )
}

/** 一条 AI 回复的正文（流程交付回执里的原话用）：Markdown、路径可点、长了折叠；workspace 按任务卡的会话认 */
export function MessageBody({
  message,
  task,
  membersById,
  fade = 'from-surface',
}: {
  message: ChannelTextMessage
  task: ChannelTask
  membersById: ReadonlyMap<string, ChannelMember>
  fade?: string
}) {
  if (message.format !== 'markdown')
    return <p className="break-words whitespace-pre-wrap text-fg-body">{message.text}</p>
  return (
    <MarkdownBubble
      where={messageWorkspace(message, new Map([[task.id, task]]), membersById)}
      text={message.text}
      fade={fade}
    />
  )
}

/** 可以被引用的消息：普通消息和任务卡 */
export type Quotable = ChannelTextMessage | ChannelTask

/** AI 的长回复超过 12 行时折叠（docs/ui/channels-phase-b.md §5.2） */
const FOLD_PX = 12 * 26
function Folded({ text, fade = 'from-surface' }: { text: string; fade?: string }) {
  useI18n()
  const box = useRef<HTMLDivElement>(null)
  const [tall, setTall] = useState(false)
  const [open, setOpen] = useState(false)
  useLayoutEffect(() => {
    const el = box.current
    if (el) setTall(el.scrollHeight > FOLD_PX + 40)
  }, [text])
  return (
    <div>
      <div
        ref={box}
        className={cn('relative', tall && !open && 'overflow-hidden')}
        style={tall && !open ? { maxHeight: FOLD_PX } : undefined}
      >
        <Markdown text={text} />
        {tall && !open && (
          <div
            aria-hidden
            className={cn('pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t to-transparent', fade)}
          />
        )}
      </div>
      {tall && (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(v => !v)}
          className="mt-1 text-meta font-medium text-accent-fg hover:underline"
        >
          {tr(open ? 'channels.showLess' : 'channels.showMore')}
        </button>
      )}
    </div>
  )
}

/** 消息头：名字、AI 标记、时间；额度 / 模型 / 机器收在名字的悬停提示里，不挤在头上 */
export function AuthorLine({ member, at, lead }: { member: ChannelMember | undefined; at?: number; lead?: boolean }) {
  useI18n()
  const meta = agentMeta(member)
  return (
    <div className="flex max-w-full min-w-0 items-center gap-2 pl-0.5 pb-1.5">
      <span title={meta ?? undefined} className="truncate text-ui font-semibold text-fg">
        {member?.name ?? '?'}
      </span>
      {member?.kind === 'human' && member.you && (
        <span className="shrink-0 text-meta text-fg-muted">{tr('channels.youSuffix')}</span>
      )}
      {member?.kind === 'agent' && (
        <span
          className={cn(
            'shrink-0 rounded px-1.5 text-label font-medium',
            lead ? 'bg-accent-soft text-accent-fg' : 'bg-subtle text-fg-muted',
          )}
        >
          {tr(lead ? 'channels.create.lead' : 'channels.ai')}
        </span>
      )}
      {member?.kind === 'agent' && member.mine === false && member.ownerName && (
        <span className="truncate text-meta text-fg-muted">
          · {tr('team.panel.agentOf', { owner: member.ownerName })}
        </span>
      )}
      {at !== undefined && (
        <time dateTime={new Date(at).toISOString()} className="shrink-0 text-meta text-fg-faint tabular-nums">
          {formatClock(at)}
        </time>
      )}
    </div>
  )
}

/** 真人消息：纯文本，@成员 和 @全体 高亮 */
function MentionText({ text, members }: { text: string; members: readonly ChannelMember[] }) {
  return (
    <p className="text-prose break-words whitespace-pre-wrap text-fg-body">
      {splitMentions(text, members).map((segment, i) =>
        segment.memberId || segment.all ? (
          <span key={i} className="rounded bg-accent-soft px-0.5 text-accent-fg">
            {segment.text}
          </span>
        ) : (
          <span key={i}>{segment.text}</span>
        ),
      )}
    </p>
  )
}

/** 消息带的图片和文件：消息里只有说明，看到时再读全文 */
function MessageAttachments({ message }: { message: ChannelTextMessage }) {
  useI18n()
  const [data, setData] = useState<ChannelAttachments | null>(null),
    [failed, setFailed] = useState(false),
    [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let alive = true
    channelActions
      .attachments(message.channelId, message.id)
      .then(next => alive && setData(next))
      .catch(() => alive && setFailed(true))
    return () => {
      alive = false
    }
  }, [message.channelId, message.id, attempt])
  const meta = message.attached
  if (!meta) return null
  if (failed)
    return (
      <button
        type="button"
        className="mt-1 text-left text-meta text-fg-faint hover:text-fg"
        onClick={() => {
          setFailed(false)
          setAttempt(n => n + 1)
        }}
      >
        {tr('channels.attach.retry')}
      </button>
    )
  if (data && !data.images.length && !data.files.length)
    return <p className="mt-1 text-meta text-fg-faint">{tr('channels.attach.missing')}</p>
  if (!data)
    return (
      <div data-channel-attachments="" className="mt-1.5 flex flex-wrap gap-2" aria-busy="true">
        {meta.images.map(image => (
          <div key={image.id} className="h-24 w-24 rounded-lg border border-line-card bg-subtle" />
        ))}
      </div>
    )
  return (
    <div data-channel-attachments="" className="mt-1.5 flex flex-col gap-2">
      {/* 图片只放缩略图：文件名多是一长串 id，放在悬停提示和 alt 里 */}
      {data.images.length > 0 && <ImageAttachments images={data.images} caption={false} />}
      {data.files.length > 0 && <FileAttachments files={data.files} />}
    </div>
  )
}

/** 引用块：被引用人 + 原文摘要，点击跳到原消息 */
function QuoteBlock({
  quoted,
  author,
  onJump,
}: {
  quoted: Quotable | undefined
  author: ChannelMember | undefined
  onJump: (id: string) => void
}) {
  useI18n()
  if (!quoted)
    return (
      <div className="mb-1 border-l-2 border-line-strong pl-2 text-meta text-fg-faint italic">
        {tr('channels.quoteMissing')}
      </div>
    )
  return (
    <button
      type="button"
      title={tr('channels.jumpToQuote')}
      onClick={() => onJump(quoted.id)}
      className="mb-1 flex max-w-full min-w-0 items-baseline gap-1.5 border-l-2 border-line-strong pl-2 text-left text-meta text-fg-muted hover:border-accent hover:text-fg"
    >
      <span className="shrink-0 font-medium">{author?.name ?? '?'}</span>
      <span className="min-w-0 truncate">{excerpt(quoted.kind === 'task' ? quoted.title : quoted.text)}</span>
    </button>
  )
}

/** 提醒上的按钮（docs/ui/channels-collab-v2.md §6）；处理过的只写「已处理」 */
function AlertButtons({ message, readOnly }: { message: ChannelTextMessage; readOnly: boolean }) {
  useI18n()
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const alert = message.alert!
  if (alert.state === 'done') return <span className="mt-0.5 block text-meta text-fg-faint">{tr('alerts.done')}</span>
  if (readOnly) return null
  const actions = alertActions(alert.rule)
  return (
    <div data-alert-actions={alert.rule} className="mt-1.5 flex flex-wrap gap-1.5">
      {actions.map((action, i) => (
        <Button
          key={action}
          variant={i === 0 ? 'primary' : 'outline'}
          className="h-7 px-2.5 text-meta"
          disabled={busy}
          onClick={() => {
            setBusy(true)
            channelActions
              .alert(message.channelId, message.id, action)
              .catch(e => toast(tr('needs.failed', { error: translateMessage((e as Error).message) })))
              .finally(() => setBusy(false))
          }}
        >
          {tr(`alerts.action.${action}`)}
        </Button>
      ))}
    </div>
  )
}

/** 讨论串的回复数和最新一条（docs/ui/channels-collab-v2.md §3） */
export type ThreadStats = ReadonlyMap<string, { count: number; last: ChannelTextMessage }>

/**
 * 卡片 / 消息下面那一行：「3 条回复 · 最新：前端：…」，点开右侧讨论串。
 * 最新一条本来就在主时间线上（任务结果、引用它的回复）时只写「3 条回复」，不再重复内容。
 * 还没有回复时（只给任务卡用）是一个悬停才显示的「在串里讨论」
 */
export function ThreadRow({
  rootId,
  stats,
  membersById,
  onOpen,
  idle,
  countOnly,
}: {
  rootId: string
  stats: ThreadStats
  membersById: ReadonlyMap<string, ChannelMember>
  onOpen: (id: string) => void
  /** 没有回复时也显示（悬停可见） */
  idle?: boolean
  /** 消息头里只放回复数，避免最新回复挤掉任务状态。 */
  countOnly?: boolean
}) {
  useI18n()
  const s = stats.get(rootId)
  if (!s && !idle) return null
  return (
    <button
      type="button"
      data-thread-row={rootId}
      onClick={() => onOpen(rootId)}
      className={cn(
        'flex max-w-full min-w-0 items-center gap-1.5 rounded-md px-1.5 py-0.5 text-left text-meta hover:bg-hover',
        s ? 'text-fg-muted' : 'text-fg-faint opacity-0 group-hover/thread:opacity-100 focus-visible:opacity-100',
      )}
    >
      <MessageSquareText size={13} strokeWidth={1.5} className="shrink-0" />
      {s ? (
        <>
          <span className="shrink-0 font-medium text-accent-fg">
            {tr('channels.thread.replies', { count: s.count })}
          </span>
          {!countOnly && s.last.threadId && (
            <span className="min-w-0 truncate">
              ·{' '}
              {tr('channels.thread.latest', {
                name: membersById.get(s.last.authorId)?.name ?? '?',
                text: excerpt(s.last.text),
              })}
            </span>
          )}
        </>
      ) : (
        <span>{tr('channels.thread.start')}</span>
      )}
    </button>
  )
}

/** AI 成员用 task_propose 提议的派活：派出去 / 改一下 / 不要（docs/ui/channels-collab-v2.md §1） */
function ProposalCard({
  message,
  membersById,
  readOnly,
}: {
  message: ChannelTextMessage
  membersById: ReadonlyMap<string, ChannelMember>
  readOnly: boolean
}) {
  useI18n()
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const p = message.proposal!
  const target = membersById.get(p.assigneeId)?.name ?? '?'
  // 这个频道里还在等你决定的提议：两张以上时每张都能「全部派出」（docs/ui/channels-lead-auto-approve.md §2.1）
  // 选原数组，在渲染里过滤：选择器每次返回新数组会让 store 订阅无限重渲染
  const list = useChannels(s => s.messages[message.channelId])
  const open = (list ?? []).filter((m): m is ChannelTextMessage => m.kind === 'message' && m.proposal?.state === 'open')
  const decide = (accept: boolean) => {
    setBusy(true)
    channelActions
      .proposal(message.channelId, message.id, accept)
      .catch(e => toast(tr('channels.proposal.failed', { error: translateMessage((e as Error).message) })))
      .finally(() => setBusy(false))
  }
  // 一张张按顺序派：一张失败不连累后面的，失败的报一次
  const sendAll = async () => {
    setBusy(true)
    for (const m of open)
      await channelActions
        .proposal(m.channelId, m.id, true)
        .catch(e => toast(tr('channels.proposal.failed', { error: translateMessage((e as Error).message) })))
    setBusy(false)
  }
  const channel = useChannels(s => s.channels.find(c => c.id === message.channelId))
  const rules = channel?.leadAuto
  const locked = useChannels(s => s.leadAutoPolicy) === 'locked'
  // 一起处理牵头停在那里的提议（docs/ui/channel-no-confirm-mockup.html）
  const decideAll = async (accept: boolean, before?: () => Promise<unknown>) => {
    setBusy(true)
    try {
      await before?.()
      await channelActions.proposalAll(message.channelId, message.id, accept)
    } catch (e) {
      toast(tr('channels.proposal.failed', { error: translateMessage((e as Error).message) }))
    } finally {
      setBusy(false)
    }
  }
  // 「派活不用我确认」开着、这小时用量到上限：只在第一件上问一次，后面的写一行
  if (p.state === 'open' && p.held === 'hour' && rules?.free) {
    const waiting = open.filter(m => m.proposal?.held === 'hour')
    if (waiting[0]?.id !== message.id)
      return (
        <p data-proposal-hour-more className="mt-1 truncate text-meta text-fg-muted" title={p.request}>
          {tr('channels.proposal.hourMore', { name: target })}
        </p>
      )
    return (
      <div
        data-proposal-hour
        className="mt-1 flex flex-col gap-1.5 rounded-lg border border-line-card bg-surface px-3 py-2"
      >
        <p className="text-prose text-fg-body">
          {tr('channels.proposal.hour', { n: Math.round(rules.hourTokens / 10_000), count: waiting.length })}
        </p>
        <p className="text-meta break-words whitespace-pre-wrap text-fg-muted">
          {tr('channels.proposal.title', { name: target })}：{p.request}
        </p>
        {!readOnly && (
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              variant="primary"
              className="h-7 px-2.5 text-meta"
              disabled={busy}
              onClick={() => void decideAll(true)}
            >
              {tr('channels.proposal.hourGo')}
            </Button>
            <Button
              variant="ghost"
              className="h-7 px-2.5 text-meta"
              disabled={busy}
              onClick={() => void decideAll(false)}
            >
              {tr('channels.proposal.hourStop')}
            </Button>
          </div>
        )}
      </div>
    )
  }
  // 牵头的提议、频道开着自动放行直接派出的：一行说明，内容看下面的任务卡
  if (p.auto)
    return (
      <div data-proposal-auto className="mt-1 flex min-w-0 items-center gap-1.5 text-meta text-fg-muted">
        <Check size={13} strokeWidth={1.75} className="shrink-0 text-accent-fg" />
        <span className="min-w-0 truncate" title={p.request}>
          {tr('channels.proposal.autoSent', { name: target })}
        </span>
      </div>
    )
  // 改一下：把「@成员 要求」放进输入框，改好了自己发
  const edit = () => appendComposerDraft(channelDraftKey(message.channelId), `@${target} ${p.request}`)
  return (
    <div
      data-proposal={p.state}
      className="mt-1 flex flex-col gap-1.5 rounded-lg border border-line-card bg-surface px-3 py-2"
    >
      <div className="flex min-w-0 items-center gap-1.5 text-meta font-medium text-fg-secondary">
        <Forward size={13} strokeWidth={1.5} className="shrink-0" />
        <span className="min-w-0 truncate">{tr('channels.proposal.title', { name: target })}</span>
      </div>
      <p className="text-prose break-words whitespace-pre-wrap text-fg-body">{p.request}</p>
      {p.state === 'open' && p.held && (
        <p data-proposal-held={p.held} className="text-meta text-warn">
          {tr(`channels.proposal.held.${p.held}`)}
        </p>
      )}
      {p.state === 'open' && !readOnly ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <Button variant="primary" className="h-7 px-2.5 text-meta" disabled={busy} onClick={() => decide(true)}>
            {tr('channels.proposal.send')}
          </Button>
          {(p.held === 'full' || p.held === 'batch' || p.held === 'rounds') && !rules?.free && !locked && (
            <Button
              className="h-7 px-2.5 text-meta"
              data-proposal-never
              disabled={busy}
              onClick={() =>
                void decideAll(true, () =>
                  channelActions.updateChannel(message.channelId, {
                    leadAuto: { ...(rules ?? DEFAULT_LEAD_AUTO), free: true },
                  }),
                )
              }
            >
              {tr('channels.proposal.never')}
            </Button>
          )}
          {open.length > 1 && (
            <Button
              className="h-7 px-2.5 text-meta"
              data-proposal-send-all
              disabled={busy}
              onClick={() => void sendAll()}
            >
              {tr('channels.proposal.sendAll', { n: open.length })}
            </Button>
          )}
          <Button className="h-7 px-2.5 text-meta" disabled={busy} onClick={edit}>
            {tr('channels.proposal.edit')}
          </Button>
          <Button variant="ghost" className="h-7 px-2.5 text-meta" disabled={busy} onClick={() => decide(false)}>
            {tr('channels.proposal.dismiss')}
          </Button>
        </div>
      ) : p.state !== 'open' ? (
        <span className="text-meta text-fg-faint">
          {tr(p.state === 'sent' ? 'channels.proposal.sent' : 'channels.proposal.dismissed')}
        </span>
      ) : null}
    </div>
  )
}

export interface MessageGroupProps {
  items: ChannelTextMessage[]
  /** 全部成员（作者可能已经离开频道） */
  membersById: ReadonlyMap<string, ChannelMember>
  /** 这个频道的成员，用来高亮 @ */
  channelMembers: readonly ChannelMember[]
  messagesById: ReadonlyMap<string, Quotable>
  highlight: string | null
  /** 没有时不能回复（归档的频道） */
  onReply?: (id: string) => void
  /** 把这条消息派给 AI 成员（docs/ui/channels-unify.md §2） */
  onAssign?: (id: string) => void
  onJump: (id: string) => void
  /** 频道里置顶的消息 */
  pinned?: ReadonlySet<string>
  /** 置顶 / 取消置顶（只有本机频道有，docs/ui/channels-local-ai.md §3.1 #9） */
  onPin?: (id: string, pinned: boolean) => Promise<void>
  /** 讨论串：回复数和打开（串面板里的消息不再开串时不传） */
  threads?: ThreadStats
  onThread?: (id: string) => void
  /** 提议卡只读（归档的频道）；不传时按能不能回复判断 */
  proposalsReadOnly?: boolean
  /** 当前用户：自己发的消息靠右、用强调色气泡 */
  selfId?: string | null
  leadId?: string | null
  handoffs?: Record<string, ChannelTextMessage[]>
  taskStatus?: ReactNode
  /** 派活的结果和状态由执行人发出，独立于原消息的气泡列。 */
  renderBelow?: (message: ChannelTextMessage) => ReactNode
}

/** 自己发的：作者是当前用户（团队频道里是 owner key，本机频道里是 you） */
export function isSelfAuthor(
  member: ChannelMember | undefined,
  authorId: string,
  selfId: string | null | undefined,
): boolean {
  if (member?.kind === 'agent' || authorId === SYSTEM_AUTHOR) return false
  return selfId ? authorId === selfId : !!member?.you
}

/**
 * 同一作者的连续消息（群聊样式）：别人的靠左，第一条上面写名字、左边放头像，气泡是中性色；
 * 自己的靠右，用强调色气泡，不写名字和头像。时间悬停时在气泡旁边显示
 */
export function MessageGroup({
  items,
  membersById,
  channelMembers,
  messagesById,
  highlight,
  onReply,
  onAssign,
  onJump,
  pinned,
  onPin,
  threads,
  onThread,
  proposalsReadOnly = !onReply,
  selfId,
  leadId,
  handoffs,
  taskStatus,
  renderBelow,
}: MessageGroupProps) {
  useI18n()
  const toast = useToast()
  const system = items[0].authorId === SYSTEM_AUTHOR
  // 引用流程卡时沿用卡上显示的拟计划成员，引用系统回执时也保留它的署名。
  const authorOf = (m: Quotable): ChannelMember | undefined => {
    if (m.kind === 'task') return membersById.get(m.assigneeId)
    if (m.authorId === SYSTEM_AUTHOR)
      return { id: SYSTEM_AUTHOR, kind: 'human', name: tr(m.flowReceipt ? 'channels.receipt.flow' : 'alerts.author') }
    return membersById.get(m.flow?.planner?.memberId ?? m.authorId)
  }
  const author = authorOf(items[0])
  const mine = !system && isSelfAuthor(author, items[0].authorId, selfId)
  const togglePin = (id: string, on: boolean): void =>
    void onPin?.(id, on).catch(e => toast(tr('channels.pinFailed', { error: translateMessage((e as Error).message) })))
  return (
    <div className="conversation-message channel-row mt-3 flex flex-col gap-2">
      {items.map((m, i) => {
        const quoted = m.replyToId ? messagesById.get(m.replyToId) : undefined
        const first = i === 0
        const answer = !!m.taskId && m.format === 'markdown' && !mine
        // 从对话发来的会话快照（docs/ui/feature-gaps-batch4.md §3）：团队频道的藏在正文标记里
        const snap = snapshotOf(m)
        const body = m.proposal ? (
          <ProposalCard message={m} membersById={membersById} readOnly={proposalsReadOnly} />
        ) : m.memberChange ? (
          <MemberChangeCard message={m} membersById={membersById} readOnly={proposalsReadOnly} />
        ) : snap ? (
          <SnapshotCard message={m} snapshot={snap} />
        ) : m.text ? (
          <div
            data-bubble
            className={cn(
              'max-w-full min-w-0',
              answer ? 'w-full' : 'rounded-2xl px-4 py-2.5',
              !answer && (mine ? 'channel-own-bubble' : 'bg-subtle'),
              !answer && first && (mine ? 'rounded-tr-md' : 'rounded-tl-md'),
            )}
          >
            {m.format === 'markdown' ? (
              <MarkdownBubble
                where={messageWorkspace(m, messagesById, membersById)}
                text={m.text}
                fade={answer ? null : mine ? 'from-accent-soft' : 'from-subtle'}
              />
            ) : (
              <MentionText text={m.text} members={channelMembers} />
            )}
          </div>
        ) : null
        return (
          <Fragment key={m.id}>
            <div
              data-mine={mine || undefined}
              data-channel-message={m.id}
              className={cn('group/message relative flex gap-3', mine && 'flex-row-reverse')}
            >
              {!mine && (
                <div className="w-8 shrink-0 pt-0.5">
                  {first &&
                    (system && m.flowReceipt ? (
                      <span className="inline-flex size-8 items-center justify-center rounded-[10px] bg-success/10 text-success">
                        <Workflow size={17} strokeWidth={1.75} />
                      </span>
                    ) : system ? (
                      <span className="inline-flex size-7 items-center justify-center rounded-md bg-subtle text-warn">
                        <BellRing size={15} strokeWidth={1.5} />
                      </span>
                    ) : (
                      <MemberAvatar member={author} size={32} className="rounded-[10px]" />
                    ))}
                </div>
              )}
              <div
                className={cn(
                  'channel-bubble-column relative flex min-w-0 flex-col',
                  answer && 'w-full',
                  mine ? 'items-end' : 'items-start',
                  highlight === m.id && 'search-hit rounded-2xl',
                )}
              >
                {first && !mine && (
                  <div className="flex max-w-full flex-wrap items-start gap-x-3">
                    <AuthorLine member={author} at={m.at} lead={leadId === m.authorId} />
                    {taskStatus}
                  </div>
                )}
                {m.replyToId && <QuoteBlock quoted={quoted} author={quoted && authorOf(quoted)} onJump={onJump} />}
                {body && (
                  <div
                    className={cn(
                      'flex max-w-full min-w-0 items-end gap-1.5',
                      mine && 'flex-row-reverse',
                      answer && 'w-full',
                    )}
                  >
                    {body}
                    {/* 头上已经写了时间的（别人的第一条）不再在气泡旁边写一遍 */}
                    {!(first && !mine) && (
                      <time
                        dateTime={new Date(m.at).toISOString()}
                        className="invisible shrink-0 pb-1 text-[10px] leading-4 text-fg-faint tabular-nums group-hover/message:visible"
                      >
                        {formatClock(m.at)}
                      </time>
                    )}
                  </div>
                )}
                {m.alert && <AlertButtons message={m} readOnly={proposalsReadOnly} />}
                {m.attached && !snap && <MessageAttachments message={m} />}
                {m.handed && (
                  // 你的话成了追加要求（docs/ui/channels-collab-v2.md §3.1）
                  <span data-handed="" className="mt-0.5 inline-flex items-center gap-1 px-1 text-meta text-fg-faint">
                    <Check size={11} strokeWidth={2} className="shrink-0 text-success" />
                    {tr('channels.handed', {
                      name: membersById.get(m.handed.memberId)?.name ?? '?',
                      round: m.handed.round,
                    })}
                  </span>
                )}
                {m.refined && (
                  // 不带 @ 的话成了对一份提案的补充：写明是哪份，点了跳过去
                  <button
                    type="button"
                    data-refined=""
                    onClick={() => onJump(m.refined!.messageId)}
                    className="mt-0.5 inline-flex items-center gap-1 px-1 text-meta text-fg-faint hover:text-fg-muted"
                  >
                    <Check size={11} strokeWidth={2} className="shrink-0 text-success" />
                    {tr('channels.refined', { title: m.refined.title })}
                  </button>
                )}
                {m.generated && <GeneratedLine generated={m.generated} />}
                {m.wakeup && (
                  // 事项唤醒（docs/multica-learn.md §11.6）：叫成员的那条系统消息、唤醒那一轮发回的结果
                  <WakeupTag text={messageWakeupTag(m.wakeup.kind)} className="mt-0.5" />
                )}
                {m.chat && !m.flow && (
                  <span data-chat-origin className="mt-0.5 px-1 text-meta text-fg-faint">
                    {tr(m.chat.via === 'qq' ? 'im.from.qq' : 'im.from.wechat')}
                  </span>
                )}
                {threads && onThread && (
                  <ThreadRow rootId={m.id} stats={threads} membersById={membersById} onOpen={onThread} />
                )}
                {pinned?.has(m.id) && (
                  <span data-pinned className="mt-0.5 inline-flex items-center gap-1 px-1 text-meta text-fg-faint">
                    <Pin size={11} strokeWidth={1.75} />
                    {tr('channels.pinned')}
                  </span>
                )}
                {/* 悬停 / 键盘焦点时显示；看不见的时候不挡鼠标 */}
                <div
                  role="toolbar"
                  aria-label={tr('channels.messageActions')}
                  className={cn(
                    'pointer-events-none absolute top-0 z-10 flex w-max items-center gap-0.5 rounded-md border border-line-card bg-popover p-0.5 opacity-0 shadow-menu transition-opacity group-focus-within/message:pointer-events-auto group-focus-within/message:opacity-100 group-hover/message:pointer-events-auto group-hover/message:opacity-100',
                    mine ? 'right-full mr-1.5' : 'left-full ml-1.5',
                  )}
                >
                  {onReply && (
                    <IconButton
                      icon={CornerUpLeft}
                      label={tr('channels.reply')}
                      size={24}
                      iconSize={13}
                      onClick={() => onReply(m.id)}
                    />
                  )}
                  {handoffs?.[m.id]?.map(flow => (
                    <IconButton
                      key={flow.id}
                      icon={Workflow}
                      size={24}
                      iconSize={13}
                      label={tr('channels.flow.label', { title: flow.flow?.title ?? flow.text })}
                      onClick={() => onJump(flow.id)}
                    />
                  ))}
                  {onAssign && (
                    <IconButton
                      icon={AtSign}
                      label={tr('unify.assign')}
                      size={24}
                      iconSize={13}
                      onClick={() => onAssign(m.id)}
                    />
                  )}
                  {onThread && (
                    <IconButton
                      icon={MessageSquareText}
                      label={tr('channels.thread.open')}
                      size={24}
                      iconSize={13}
                      onClick={() => onThread(m.id)}
                    />
                  )}
                  <CopyButton text={snap ? stripSnapshotMarker(m.text) : m.text} label={tr('channels.copy')} iconOnly />
                  {onPin && (
                    <IconButton
                      icon={pinned?.has(m.id) ? PinOff : Pin}
                      label={tr(pinned?.has(m.id) ? 'channels.unpin' : 'channels.pin')}
                      size={24}
                      iconSize={13}
                      onClick={() => togglePin(m.id, !pinned?.has(m.id))}
                    />
                  )}
                </div>
              </div>
            </div>
            {renderBelow?.(m)}
          </Fragment>
        )
      })}
    </div>
  )
}
