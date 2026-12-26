import { useI18n } from '@/i18n/I18nProvider'
import { tr } from '../../i18n/core'
import { useLayoutEffect, useMemo, useRef } from 'react'
import { X } from 'lucide-react'
import { cn, IconButton } from '@/ui'
import type { Channel, ChannelMember, ChannelMessage } from '@/data/types'
import type { TeamRole } from '../../../../shared/types/channels'
import { threadMessages } from '../../../../shared/channels/threads'
import { awaitsDecision } from '../../../../shared/channels/needs'
import { MessageGroup, type Quotable } from './ChannelMessage'
import { ChannelTaskCard, type TaskCardActions } from './ChannelTaskCard'
import { ChannelFlowCard } from './ChannelFlowCard'
import { ChannelComposer } from './ChannelComposer'
import { ImagePendingRows } from './ImagePendingRows'
import { channelActions } from './store'
import { useFollowBottom } from './useFollowBottom'

/**
 * 任务详情和讨论串共用右栏。点状态看任务或流程，点回复打开讨论串。
 * 上面是任务卡（或那条消息），下面是串里的回复和输入框；在串里 @ 同一成员 = 追加要求，不 @ 只是留言。
 * 本机频道的卡在等你决定时（§3.1），串里的话就是回答，不用 @：输入框挂「回答 {成员}」
 */
export function ThreadPanel({
  channel,
  rootId,
  detailsOnly,
  stepRequest,
  onDetails,
  messages,
  membersById,
  channelMembers,
  selfId,
  taskActions,
  readOnly,
  role,
  onClose,
}: {
  channel: Channel
  rootId: string
  detailsOnly: boolean
  stepRequest?: { stepId?: string }
  onDetails: (id: string, stepId?: string) => void
  messages: readonly ChannelMessage[]
  membersById: ReadonlyMap<string, ChannelMember>
  channelMembers: readonly ChannelMember[]
  selfId: string | null
  taskActions: TaskCardActions
  /** 归档的频道：只能看 */
  readOnly: boolean
  /** 我在这个团队里的角色（观察者不能派活、不能发附件） */
  role?: TeamRole
  onClose: () => void
}) {
  useI18n()
  const input = useRef<HTMLTextAreaElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const title = tr(detailsOnly ? 'channels.work.title' : 'channels.thread.title')
  const messagesById = useMemo(
    () => new Map(messages.filter((m): m is Quotable => m.kind !== 'event').map(m => [m.id, m])),
    [messages],
  )
  const root = messagesById.get(rootId)
  const items = useMemo(() => (detailsOnly ? [] : threadMessages(messages, rootId)), [detailsOnly, messages, rootId])
  const assignee = root?.kind === 'task' ? membersById.get(root.assigneeId) : undefined
  // 判断和主进程同一份（shared/channels/needs.ts）；团队频道发消息另走云端，不在这次范围
  const answering =
    root?.kind === 'task' &&
    assignee &&
    channel.scope === 'local' &&
    selfId &&
    root.decision &&
    awaitsDecision(messages, root, selfId)
      ? { assigneeId: assignee.id, name: assignee.name, question: root.decision }
      : null

  // 打开串、来了新回复：到底部
  const nearBottom = useRef(true)
  const follow = useFollowBottom(scroller, nearBottom)
  useLayoutEffect(() => {
    const el = scroller.current
    if (!el) return
    el.scrollTop = el.scrollHeight
    nearBottom.current = true
  }, [rootId, items.length])

  // 串里的引用块点了：在主时间线里跳过去
  const jump = (id: string) => void channelActions.focusMessage(channel.id, id)
  return (
    <aside
      aria-label={title}
      data-thread-panel={detailsOnly ? undefined : rootId}
      data-channel-panel=""
      className={cn(
        'fade-in flex h-full min-w-0 flex-1 flex-col border-l border-line-subtle',
        detailsOnly && 'channel-work-panel',
      )}
      onKeyDown={e => {
        // 摘要、画布等 portal 的按键也会沿 React 树冒泡，交给所在的浮层处理。
        if (e.target instanceof Node && !e.currentTarget.contains(e.target)) return
        if (e.key === 'Escape' && !e.defaultPrevented && !e.nativeEvent.isComposing) onClose()
      }}
    >
      <div className="flex h-11 shrink-0 items-center justify-between gap-1 pr-2 pl-4">
        <h2 className="min-w-0 flex-1 truncate text-ui font-medium text-fg">{title}</h2>
        <IconButton
          autoFocus
          icon={X}
          label={tr(detailsOnly ? 'channels.canvas.close' : 'channels.thread.close')}
          iconSize={15}
          onClick={onClose}
        />
      </div>
      <div
        ref={detailsOnly ? undefined : scroller}
        {...follow}
        className={cn(
          'selectable min-h-0 flex-1 overflow-y-auto pb-3 [scrollbar-width:thin]',
          detailsOnly && root?.kind === 'message' && root.flow ? 'px-4' : 'px-3',
        )}
      >
        <div className="flex flex-col">
          {!root ? (
            <p className="px-1 pt-2 text-meta text-fg-faint">{tr('channels.thread.missing')}</p>
          ) : root.kind === 'task' ? (
            <ChannelTaskCard
              task={root}
              membersById={membersById}
              resultShown={items.some(m => m.taskId === root.id)}
              {...taskActions}
            />
          ) : detailsOnly && root.flow ? (
            <ChannelFlowCard
              message={root}
              membersById={membersById}
              channelMembers={channelMembers}
              readOnly={readOnly || channel.scope !== 'local'}
              attached
              panel
              stepRequest={stepRequest}
              onDetails={onDetails}
              onOpenSession={channel.scope === 'local' ? taskActions.onOpenSession : undefined}
            />
          ) : (
            <MessageGroup
              items={[root]}
              membersById={membersById}
              channelMembers={channelMembers}
              messagesById={messagesById}
              highlight={null}
              onJump={jump}
              proposalsReadOnly={readOnly}
              selfId={selfId}
            />
          )}
          {!detailsOnly && (
            <>
              <div role="separator" className="my-3 h-px shrink-0 bg-line-subtle" />
              {items.length === 0 ? (
                <p className="px-1 text-meta text-fg-faint">{tr('channels.thread.empty')}</p>
              ) : (
                items.map(m => (
                  <MessageGroup
                    key={m.id}
                    items={[m.taskId === rootId && m.replyToId === rootId ? { ...m, replyToId: null } : m]}
                    leadId={channel.lead}
                    membersById={membersById}
                    channelMembers={channelMembers}
                    messagesById={messagesById}
                    highlight={null}
                    onJump={jump}
                    proposalsReadOnly={readOnly}
                    selfId={selfId}
                  />
                ))
              )}
              <ImagePendingRows channelId={channel.id} threadId={rootId} />
            </>
          )}
        </div>
      </div>
      {!detailsOnly && !readOnly && root && (
        <ChannelComposer
          key={rootId}
          channel={channel}
          members={channelMembers}
          selfId={selfId}
          replyTo={null}
          replyAuthor={undefined}
          followUp={null}
          role={role}
          threadId={rootId}
          placeholder={
            answering
              ? tr('channels.thread.answerPlaceholder')
              : assignee
                ? tr('channels.thread.placeholder', { name: assignee.name })
                : tr('channels.thread.placeholderPlain')
          }
          answering={answering}
          onSend={(text, extra) => channelActions.send(channel.id, text, extra, rootId)}
          onCancelReply={() => {}}
          inputRef={input}
        />
      )}
    </aside>
  )
}
