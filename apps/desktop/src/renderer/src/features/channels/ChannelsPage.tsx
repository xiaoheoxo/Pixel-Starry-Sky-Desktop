import { useI18n } from '@/i18n/I18nProvider'
import { tr, translateMessage } from '../../i18n/core'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Archive } from 'lucide-react'
import { ImLinkedHint } from '@/features/im/ImLinkedHint'
import { Button, CollapsibleSlot, Switch, useToast } from '@/ui'
import { OPEN_SESSION_EVENT, bridge as engineBridge } from '@/features/engine'
import type { AgentMember, Channel, ChannelTask } from '@/data/types'
import { channelActions, channelsLive, selectedChannel, selfIdIn, useChannels } from './store'
import type { Quotable } from './ChannelMessage'
import type { TaskCardActions } from './ChannelTaskCard'
import { ChannelList } from './ChannelList'
import { ChannelTimeline } from './ChannelTimeline'
import './channelConversation.css'
import { ChannelComposer } from './ChannelComposer'
import { LeadHint } from './LeadHint'
import { ChannelMembers } from './ChannelMembers'
import { ChannelDetails } from './ChannelDetails'
import { ChannelsEmpty } from './ChannelsEmpty'
import { ThreadPanel } from './ThreadPanel'
import { NeedsView } from './NeedsView'
import { useNeeds } from './needs'
import type { Waiting } from './answerAim'
import { awaitsDecision } from '../../../../shared/channels/needs'
import { DoingView } from './DoingView'
import { MemberPage } from './MemberPage'
import { ChannelBar, type ChannelTab } from './ChannelBar'
import { ChannelTasks } from './ChannelTasks'
import { openTaskCount } from './unifyModel'
import { ShareChannelDialog, UnshareChannelDialog } from './ShareDialogs'
import { canDispatch, hasThreads, myRole, sideHost } from './teamModel'
import { channelDraftKey } from './draftKey'
import { appendComposerInline } from '@/features/engine/drafts'
import { AgentDialog } from './ChannelDialogs'
import { addableAgents } from './model'
import { pinTarget, SLASH_IDS, type SlashId } from './slash'
import { useAppMode } from '@/features/coding/mode'
import { useTheme } from '@/features/appearance/ThemeProvider'

/** 频道详情、成员、任务详情和讨论串共用固定宽度，切换内容时不挤动中栏。 */
export const CHANNEL_PANEL_WIDTH = 380
/** 两块独立下右栏前面那条缝，和 globals.css 的 --frame-gap 一致 */
const PANEL_GAP = 4
const NO_MESSAGES: never[] = []

/** 在列表里点频道：关掉「需要你」再进频道；成员整页有没保存的改动先问，答完再切 */
const selectChannel = (id: string) =>
  channelActions.leaveMemberThen(() => {
    channelActions.openNeeds(false)
    channelActions.select(id)
  })

/** 「打开会话」：交给现有的打开请求处理（切机器、打开会话、切回工作台） */
const openSession = (sessionId: string) =>
  window.dispatchEvent(new CustomEvent(OPEN_SESSION_EVENT, { detail: { sessionId } }))

/** 归档的频道只读：输入框换成一条说明和「恢复频道」（docs/ui/channels-local-ai.md §3.1 #11） */
function ArchivedBar({ channel }: { channel: Channel }) {
  useI18n()
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const restore = () => {
    setBusy(true)
    channelActions
      .updateChannel(channel.id, { archived: false })
      .catch(e => toast(tr('channels.task.actionFailed', { error: translateMessage((e as Error).message) })))
      .finally(() => setBusy(false))
  }
  return (
    <div data-channel-archived="" className="conversation-inset conversation-reading shrink-0 pb-4">
      <div className="flex min-h-12 items-center gap-3 rounded-xl border border-line-card bg-surface py-2 pr-2 pl-4 text-ui text-fg-muted">
        <Archive size={15} strokeWidth={1.5} className="shrink-0" />
        <span className="min-w-0 flex-1">{tr('channels.archived.banner')}</span>
        <Button className="h-8 px-3" disabled={busy} onClick={restore}>
          {tr('channels.channel.restore')}
        </Button>
      </div>
    </div>
  )
}

/**
 * 协作频道整页（docs/ui/channels.md）：频道列表 + 时间线 / 输入框 + 成员面板。
 * 叠在工作台上面显示，只在频道页时挂载；状态都在 features/channels/store.ts，切走再回来不丢。
 */
export function ChannelsPage({
  membersShown,
  onToggleMembers,
}: {
  membersShown: boolean
  onToggleMembers: () => void
}) {
  useI18n()
  const composer = useRef<HTMLTextAreaElement>(null)
  const [sharing, setSharing] = useState<'share' | 'unshare' | null>(null)
  const [addingAgent, setAddingAgent] = useState(false)
  const toast = useToast()
  const appMode = useAppMode()
  const { workbenchFrame } = useTheme()
  // 两块独立（代码模式强制一条线）：右栏前面留一条缝，槽位跟着多算 PANEL_GAP（globals.css [data-channel-panel]）
  const panelGap = workbenchFrame === 'block' && appMode !== 'code' ? PANEL_GAP : 0
  const channels = useChannels(s => s.channels)
  const members = useChannels(s => s.members)
  const membersById = useMemo(() => new Map(members.map(m => [m.id, m])), [members])
  const messageMap = useChannels(s => s.messages)
  const replyMap = useChannels(s => s.replyTo)
  const threadMap = useChannels(s => s.thread)
  const needsOpen = useChannels(s => s.needsOpen)
  const overview = useChannels(s => s.overview)
  const memberPage = useChannels(s => s.memberPage)
  const focus = useChannels(s => s.focus)
  const [detail, setDetail] = useState<{ id: string; stepId?: string } | null>(null)
  const channel = useChannels(selectedChannel)
  const detailsRequest = useChannels(s => s.detailsRequest)
  // 新建频道后、点频道开头的快捷入口：打开详情栏（docs/ui/channel-workspace.md §3）
  const seenRequest = useRef(detailsRequest.n)
  useEffect(() => {
    if (detailsRequest.n === seenRequest.current) return
    seenRequest.current = detailsRequest.n
    setDetail(null)
    if (channel) channelActions.openThread(channel.id, null)
    if (!membersShown) onToggleMembers()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只跟着请求次数走
  }, [detailsRequest.n])
  // 「消息 / 任务」（docs/ui/channels-unify.md §2）：按频道记，换频道回到消息；要跳到某条消息时也回到消息
  const [tabOf, setTabOf] = useState<{ id: string; tab: ChannelTab } | null>(null)
  useEffect(() => {
    if (focus) setTabOf(null)
  }, [focus])
  const newFromMap = useChannels(s => s.newFrom)
  const moreMap = useChannels(s => s.more)
  const selfId = useChannels(s => selfIdIn(s, selectedChannel(s)?.memberIds))
  const connection = useChannels(s => s.teamsConnection)
  const role = useChannels(s => myRole(s.teams, selectedChannel(s)?.teamId))
  // 「我的协作」（docs/ui/channels-unify.md §7.2）：选中的是挂在团队频道下面的那一页时，标记条、列表都按团队频道显示
  const host = useChannels(s => {
    const c = selectedChannel(s)
    return c ? sideHost(c, s.channels) : null
  })
  const hostRole = useChannels(s => {
    const c = selectedChannel(s)
    return myRole(s.teams, ((c && sideHost(c, s.channels)) ?? c)?.teamId)
  })
  const sideUnread = useChannels(s => {
    const c = selectedChannel(s)
    return c?.scope === 'team' ? (s.channels.find(x => x.sideOf === c.id)?.unread ?? 0) : 0
  })
  const messages = (channel && messageMap[channel.id]) || NO_MESSAGES
  const channelMembers = useMemo(
    () => (channel ? members.filter(m => channel.memberIds.includes(m.id)) : []),
    [members, channel],
  )
  const replyId = channel ? (replyMap[channel.id] ?? null) : null
  const replyTo = useMemo(
    () => (replyId ? (messages.find((m): m is Quotable => m.kind !== 'event' && m.id === replyId) ?? null) : null),
    [messages, replyId],
  )
  const agents = useMemo(() => members.filter((m): m is AgentMember => m.kind === 'agent'), [members])
  // 引用任务卡 / 任务结果 = 给那项活追加要求（docs/ui/channels-phase-b.md §7.1）
  const followUp = useMemo(() => {
    if (!channelsLive || !replyTo) return null
    const taskId = replyTo.kind === 'task' ? replyTo.id : replyTo.taskId
    const task = taskId ? messages.find((m): m is ChannelTask => m.kind === 'task' && m.id === taskId) : undefined
    return task
      ? {
          assigneeId: task.assigneeId,
          assignee: members.find(m => m.id === task.assigneeId)?.name ?? '?',
          title: task.title,
        }
      : null
  }, [replyTo, messages, members])

  // 这个频道里在等你决定的（docs/ui/needs-answer-anywhere-mockup.html）：主输入框对着它回答；合并回去的卡不能再追加
  const { needs } = useNeeds()
  const waiting = useMemo<Waiting[]>(
    () =>
      needs.flatMap(n => {
        if (n.kind !== 'decision' || n.channelId !== channel?.id || !n.taskId) return []
        const member = channelMembers.find(m => m.id === n.memberId)
        const task = messages.find(m => m.id === n.taskId)
        // 刚回答过：主进程的新清单还没推过来，按消息先去掉
        const closed =
          task?.kind === 'task' && (task.land?.kind === 'merged' || !awaitsDecision(messages, task, selfId ?? ''))
        if (!member || closed) return []
        return [
          {
            id: `${n.key}|${n.sig}`,
            taskId: n.taskId,
            assigneeId: member.id,
            name: member.name,
            question: n.detail ?? '',
          },
        ]
      }),
    [needs, channel?.id, channelMembers, messages, selfId],
  )

  // 进入页面、切换频道、从「需要你」回到时间线：标为已读，记下「新消息」位置（开着「需要你」时时间线没显示，不算看过）
  const channelId = channel?.id
  useEffect(() => {
    setDetail(null)
  }, [channelId, needsOpen])
  useEffect(() => {
    if (!focus || focus.channelId !== channelId) return
    if (focus.stepId) channelActions.openThread(channelId, null)
    setDetail(focus.stepId ? { id: focus.messageId, stepId: focus.stepId } : null)
  }, [focus, channelId])
  useEffect(() => {
    if (channelId && !needsOpen) channelActions.select(channelId)
  }, [channelId, needsOpen])

  // 从顶栏 / 命令面板切过来时焦点可能落回 body（工作台变成 inert），交给输入框
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      if (!document.activeElement || document.activeElement === document.body) composer.current?.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [])

  if (!channel)
    return (
      <div className="@container absolute inset-0 flex min-w-0" data-channels-page>
        {/* 团队可用时列表留着：邀请卡、登录提示、新建团队都在列表里（docs/multica-learn.md §13） */}
        {connection !== 'unavailable' && (
          <ChannelList channels={channels} selectedId="" onSelect={selectChannel} agents={agents} />
        )}
        <ChannelsEmpty agents={agents} teams={connection !== 'unavailable'} />
      </div>
    )

  const reply = (id: string) => {
    channelActions.setReplyTo(channel.id, id)
    composer.current?.focus()
  }
  // 归档的频道只读：不能回复、追加要求、重试（docs/ui/channels-local-ai.md §3.1 #11）
  const archived = !!channel.archivedAt
  const taskActions: TaskCardActions = {
    onOpenSession: openSession,
    selfId,
    onApprove: archived ? undefined : channelActions.approveTask,
    ...(channelsLive && !archived
      ? {
          onAction: channelActions.task,
          onAnswer: async (task: ChannelTask, allow: boolean) => {
            if (!task.sessionId || !task.request || !engineBridge) return
            await engineBridge.answer(task.sessionId, task.request.requestId, { type: allow ? 'allow' : 'deny' })
          },
          onFollowUp: reply,
        }
      : {}),
  }
  // 讨论串（docs/ui/channels-collab-v2.md §3）：团队的频道要云端支持；根消息不在了就不显示
  const threaded = hasThreads(channel)
  const threadRoot = threaded ? (threadMap[channel.id] ?? null) : null
  const requested = threadRoot ?? detail?.id
  const panelId = requested && messages.some(m => m.id === requested) ? requested : null
  const openDetail = (id: string, stepId?: string) => {
    channelActions.openThread(channel.id, null)
    setDetail({ id, stepId })
  }
  const openThread = (id: string) => {
    setDetail(null)
    channelActions.openThread(channel.id, id)
  }
  const closeMessagePanel = () => {
    setDetail(null)
    channelActions.openThread(channel.id, null)
    composer.current?.focus()
  }
  const showMembers = () => {
    if (panelId) closeMessagePanel()
    if (!membersShown) onToggleMembers()
  }
  // 斜杠命令（docs/ui/channels-local-rest.md §3.3 a）：只给本机频道的主输入框
  const lead = channel.lead ? channelMembers.find(m => m.id === channel.lead) : undefined
  // 代码模式里频道页没有成员面板：不列 /成员
  const review = channel.leadReview
  const slashAvailable = SLASH_IDS.filter(
    id =>
      (id !== 'digest' || !!lead) &&
      (id !== 'members' || appMode !== 'code') &&
      (id !== 'review' || (lead && review && review.scope !== 'off' && !channel.sideOf)),
  )
  const runSlash = async (id: SlashId, arg: string): Promise<void> => {
    if (id === 'flow')
      await channelActions.flow(channel.id, { type: 'create', title: arg || tr('channels.slash.flowTitle') })
    else if (id === 'archive') await channelActions.updateChannel(channel.id, { archived: true })
    else if (id === 'pin') {
      const target = pinTarget(messages, replyTo)
      if (!target) throw new Error(tr('channels.slash.nothingToPin'))
      if (channel.pinned?.includes(target)) throw new Error(tr('channels.slash.pinned'))
      await channelActions.pin(channel.id, target, true)
    } else if (id === 'notify') channelActions.requestDetails('flow')
    else if (id === 'members') showMembers()
    else if (id === 'digest' && lead)
      await channelActions.send(channel.id, tr('channels.slash.digestRequest', { name: lead.name }))
    else if (id === 'review' && lead && review) await channelActions.review(channel.id, lead.id, review.days, arg)
  }
  const closeMembers = () => {
    onToggleMembers()
    composer.current?.focus()
  }
  const tab: ChannelTab = tabOf?.id === channel.id && !focus ? tabOf.tab : 'messages'
  // 本机频道右边是频道详情栏（docs/ui/channel-workspace.md §3）；团队频道还是成员面板
  const localDetails = channel.scope === 'local' && !host
  // 把 @成员 写进输入框（docs/ui/channels-unify.md §2）：成员行上的 @、消息上的「派给 AI 成员」（name 为空只写一个 @，出成员菜单）
  const mention = (name: string) => {
    setTabOf(null)
    appendComposerInline(channelDraftKey(channel.id), name ? `@${name} ` : '@')
    requestAnimationFrame(() => {
      const el = composer.current
      if (!el) return
      el.focus()
      el.setSelectionRange(el.value.length, el.value.length)
      // 输入框按键盘 / 鼠标事件记光标位置：补一个，刚写进去的 @ 才出成员菜单
      el.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true }))
    })
  }
  const canMention = !archived && canDispatch(role)
  const mentionMember = canMention ? (m: AgentMember) => mention(m.name) : undefined
  const loadOlder = () => channelActions.loadOlder(channel.id)
  return (
    <div className="@container absolute inset-0 flex min-w-0" data-channels-page>
      <ChannelList
        channels={channels}
        selectedId={host?.id ?? channel.id}
        onSelect={selectChannel}
        agents={agents}
        onOpenSession={openSession}
      />
      {needsOpen ? (
        overview === 'member' && memberPage ? (
          <MemberPage id={memberPage} />
        ) : overview === 'doing' ? (
          <DoingView />
        ) : (
          <NeedsView />
        )
      ) : (
        <section
          aria-label={`# ${channel.name}`}
          data-channel-panel=""
          className="conversation-view flex min-w-0 flex-1 flex-col"
        >
          <ChannelBar
            channel={host ?? channel}
            tab={host ? 'side' : tab}
            onTab={next => {
              if (next !== 'messages') setDetail(null)
              const team = host ?? channel
              if (next === 'side') {
                if (!host)
                  void channelActions
                    .openSide(team.id)
                    .catch(e => toast(tr('unify.side.failed', { error: translateMessage((e as Error).message) })))
                return
              }
              if (host) channelActions.select(host.id)
              setTabOf({ id: team.id, tab: next })
            }}
            openTasks={host ? 0 : openTaskCount(messages)}
            members={host ? undefined : channelMembers}
            membersShown={membersShown && !panelId}
            onMention={mentionMember}
            onOpenSession={openSession}
            allMembers={members}
            archived={archived}
            onOpenPanel={showMembers}
            onShare={!host && !archived && connection !== 'unavailable' ? () => setSharing('share') : undefined}
            onUnshare={host ? undefined : () => setSharing('unshare')}
            onAddAgent={
              channelsLive && !host && !archived && channel.scope === 'local' ? () => setAddingAgent(true) : undefined
            }
            side={
              (host ?? channel).scope === 'team' && canDispatch(hostRole) && connection !== 'unavailable'
                ? { unread: host ? 0 : sideUnread }
                : null
            }
          />
          {host && (
            <div
              data-side-hint=""
              className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-line-subtle bg-subtle py-1.5 pr-3 pl-5 text-meta text-fg-muted"
            >
              <p className="min-w-0 flex-1">{tr('unify.side.hint')}</p>
              <label className="flex shrink-0 items-center gap-2" title={tr('unify.side.mirrorHint')}>
                <span>{tr('unify.side.mirror', { name: host.name })}</span>
                <Switch
                  size="sm"
                  checked={channel.sideMirror !== false}
                  label={tr('unify.side.mirror', { name: host.name })}
                  onChange={on =>
                    void channelActions
                      .setSideMirror(channel.id, on)
                      .catch(e =>
                        toast(tr('channels.task.actionFailed', { error: translateMessage((e as Error).message) })),
                      )
                  }
                />
              </label>
            </div>
          )}
          {tab === 'tasks' ? (
            <ChannelTasks
              channel={channel}
              messages={messages}
              members={members}
              channelMembers={channelMembers}
              more={!!moreMap[channel.id]}
              onLoadOlder={loadOlder}
              taskActions={taskActions}
            />
          ) : (
            <div className="channel-body relative flex min-h-0 flex-1 flex-col">
              <ChannelTimeline
                channel={channel}
                messages={messages}
                membersById={membersById}
                channelMembers={channelMembers}
                newFrom={newFromMap[channel.id] ?? null}
                more={!!moreMap[channel.id]}
                onLoadOlder={loadOlder}
                onReply={archived ? undefined : reply}
                taskActions={taskActions}
                onDetails={openDetail}
                onThread={threaded ? openThread : undefined}
                onAssign={
                  canMention && channelMembers.some(m => m.kind === 'agent')
                    ? id => {
                        channelActions.setReplyTo(channel.id, id)
                        mention('')
                      }
                    : undefined
                }
              />
              {archived ? (
                <ArchivedBar channel={channel} />
              ) : (
                <>
                  {channel.scope === 'local' && <LeadHint channel={channel} members={channelMembers} />}
                  {channel.scope === 'local' && <ImLinkedHint channelId={channel.id} />}
                  <ChannelComposer
                    key={channel.id}
                    channel={channel}
                    members={channelMembers}
                    selfId={selfId}
                    replyTo={replyTo}
                    replyAuthor={
                      replyTo
                        ? members.find(m => m.id === (replyTo.kind === 'task' ? replyTo.assigneeId : replyTo.authorId))
                        : undefined
                    }
                    followUp={followUp}
                    role={role}
                    offline={channel.scope === 'team' && connection === 'offline'}
                    waiting={waiting}
                    onSend={(text, { answerTo, ...extra }) =>
                      channelActions.send(channel.id, text, extra, null, answerTo)
                    }
                    onCancelReply={() => channelActions.setReplyTo(channel.id, null)}
                    inputRef={composer}
                    slash={channel.scope === 'local' ? { available: slashAvailable, run: runSlash } : undefined}
                  />
                </>
              )}
            </div>
          )}
        </section>
      )}
      <CollapsibleSlot
        open={!needsOpen && (membersShown || !!panelId)}
        width={CHANNEL_PANEL_WIDTH + panelGap}
        side="right"
      >
        {panelId ? (
          <ThreadPanel
            key={threadRoot ? 'thread' : `detail:${panelId}`}
            channel={channel}
            rootId={panelId}
            detailsOnly={!threadRoot}
            stepRequest={detail ?? undefined}
            onDetails={openDetail}
            messages={messages}
            membersById={membersById}
            channelMembers={channelMembers}
            selfId={selfId}
            taskActions={taskActions}
            readOnly={archived}
            role={role}
            onClose={closeMessagePanel}
          />
        ) : localDetails ? (
          <ChannelDetails
            key={channel.id}
            channel={channel}
            members={channelMembers}
            allMembers={members}
            section={detailsRequest}
            onClose={closeMembers}
            onOpenSession={openSession}
          />
        ) : (
          <ChannelMembers
            key={channel.id}
            channel={channel}
            members={channelMembers}
            allMembers={members}
            onClose={closeMembers}
            onOpenSession={openSession}
            onMention={mentionMember}
          />
        )}
      </CollapsibleSlot>
      {addingAgent && (
        <AgentDialog
          channel={channel}
          editing={null}
          others={addableAgents(channel, members)}
          onClose={() => setAddingAgent(false)}
        />
      )}
      {sharing === 'share' && channel.scope === 'local' && (
        <ShareChannelDialog
          channel={channel}
          agents={channelMembers.filter((m): m is AgentMember => m.kind === 'agent')}
          onClose={() => setSharing(null)}
        />
      )}
      {sharing === 'unshare' && channel.scope === 'team' && (
        <UnshareChannelDialog channel={channel} onClose={() => setSharing(null)} />
      )}
    </div>
  )
}
