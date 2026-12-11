import { useI18n } from '@/i18n/I18nProvider'
import { tr } from '../../i18n/core'
import { cn } from '@/ui'
import { SessionMarks, SessionStatusMark, StatusLabel, ringOf } from './SessionMarks'
import { SessionCvpMark } from '@/features/model-channels/cvp'
import { StatusHover } from './SessionStatusCard'
import { useRowStatus } from './useRowStatus'
import { useEngineState } from '@/features/engine'
import { useSidebarPrefs } from '@/features/appearance/sidebar'
import { sessionModelText } from './sessionModel'
import type { SessionCard, SessionLane } from '@/features/board/sessionLanes'
import { LANE_LABEL, LANE_TONE } from './RunStatusPill'
import type { Session } from '@/data'
import { SessionRow } from './SessionRow'
import { useChannels, useSessionBindings, useSessionChannel } from '@/features/channels/store'

/** 解析频道内部会话的角色标签（牵头优先，其次成员名） */
function useChannelRoleTag(sessionId: string, enabled: boolean): { kind: 'lead' | 'member'; label: string } | null {
  const task = useChannels(s => (enabled ? s.sessionTasks[sessionId] : undefined))
  const bindings = useSessionBindings(sessionId)
  const channels = useChannels(s => (enabled ? s.channels : undefined))
  const members = useChannels(s => (enabled ? s.members : undefined))
  if (!enabled || !channels || !members) return null
  const ref = task ?? bindings[0]
  if (!ref) return null
  const channel = channels.find(c => c.id === ref.channelId)
  if (channel?.lead && channel.lead === ref.memberId) {
    return { kind: 'lead', label: tr('sidebar.channelFold.lead') }
  }
  const member = members.find(m => m.id === ref.memberId)
  return member?.name ? { kind: 'member', label: member.name } : null
}

/**
 * 项目下面的对话（docs/ui/sidebar-styles.md「大文件夹」版）：标题和项目名对齐，状态挂在项目文件夹图标正下方，
 * 右边是时间（有问题的写「等你 / 要登录 / 出错…」）；新回复的标题用主色加粗，当前打开的有底色。
 * 状态格放什么见 sessionStatusModel.statusOf（docs/ui/sidebar-status-icons.md），PR 图标在右边时间前面；鼠标停在行上弹出详情和操作
 */
export function SessionItem({
  session,
  selected,
  onSelect,
  lane,
  card,
  reason,
  flipKey,
  inChannel,
}: {
  session: Session
  selected: boolean
  onSelect: (id: string) => void
  /** 看板 / 胶囊里的分类，决定标题左边的状态 */
  lane?: SessionLane
  /** 看板卡片（等你批准的请求、错误原文、队列）；没有要处理的就没有 */
  card?: SessionCard
  /** 侧栏按状态筛选时：右边写原因（等你处理 / 出错 / 运行中…），代替时间 */
  reason?: boolean
  /** 换顺序时滑动用的标记（useFlip），见 SessionRow */
  flipKey?: string
  /** 在频道收成的那一行下面（docs/ui/sidebar-channel-fold.md）：多缩进一级，不再写 # 频道名 */
  inChannel?: boolean
}) {
  useI18n()
  const running = session.status === 'running'
  const unread = session.status === 'unread'
  const fresh = unread || lane === 'unread'
  // 协作频道派活开出来的会话（docs/ui/channels-phase-b.md §2.4）
  const named = useSessionChannel(session.id)
  const channel = inChannel ? null : named
  const roleTag = useChannelRoleTag(session.id, !!inChannel)
  const status = useRowStatus(session.id, { card, running, unread })
  // 运行中的图标用这个会话的引擎标志（docs/ui/running-icons.md）：会话列表里有就用列表的，演示模式只有快照
  const engine = useEngineState(s =>
    running
      ? (s.sessions.find(x => x.record.id === session.id)?.record.engine ??
        s.snapshots[session.id]?.record.engine ??
        null)
      : null,
  )
  // 设置 › 外观 › 侧边栏「会话行显示模型」开着时，时间前面写短模型名（跟随引擎默认的不写）
  const showModel = !!useSidebarPrefs().showModel
  const model = useEngineState(s => {
    if (!showModel) return null
    const record = s.sessions.find(x => x.record.id === session.id)?.record ?? s.snapshots[session.id]?.record
    return record ? (record.model ?? null) : null
  })
  const modelEngine = useEngineState(s =>
    showModel
      ? (s.sessions.find(x => x.record.id === session.id)?.record.engine ??
        s.snapshots[session.id]?.record.engine ??
        null)
      : null,
  )
  const modelText = modelEngine ? sessionModelText(modelEngine, model) : null
  const ring = ringOf(selected)
  const depth = session.branch?.depth ?? 0
  const indent = inChannel
    ? depth
      ? 8 + Math.min(depth, 2) * 12
      : 8
    : depth
      ? 28 + Math.min(depth, 3) * 14
      : undefined
  return (
    <SessionRow
      target={{
        id: session.id,
        title: session.title,
        bottomed: !!session.bottomedAt,
        pinned: !!session.pinnedAt,
        archived: !!session.archivedAt,
        running,
      }}
      selected={selected}
      onSelect={onSelect}
      flipKey={flipKey}
      className={cn(inChannel ? '[&>button]:gap-1.5 pr-1.5' : !depth && '[&>button]:pl-[28px]')}
      indent={indent}
      trailing={
        reason && lane ? (
          <span className={cn('shrink-0 text-meta', LANE_TONE[lane])}>{tr(LANE_LABEL[lane])}</span>
        ) : status.label ? (
          <StatusLabel status={status} ring={ring} />
        ) : (
          <>
            <SessionCvpMark sessionId={session.id} />
            {modelText && (
              <span
                data-session-model
                title={model ?? undefined}
                className="max-w-[84px] truncate text-meta text-fg-faint"
              >
                {modelText}
              </span>
            )}
            <SessionMarks running={running} unread={unread} time={session.time} status={status} ring={ring} />
          </>
        )
      }
    >
      {/* 状态槽位：外层个人对话挂在 left-[5px]；频道嵌卡内部收进卡内并对齐 */}
      <StatusHover
        sessionId={session.id}
        title={session.title}
        status={status}
        card={card}
        className={
          inChannel
            ? 'flex w-3.5 shrink-0 items-center justify-center'
            : 'absolute left-[5px] flex w-3.5 items-center justify-center'
        }
      >
        {status.mark ? (
          <SessionStatusMark status={status} ring={ring} engine={engine} />
        ) : (
          inChannel && <span aria-hidden className="size-1.5 rounded-full bg-fg-faint/55" />
        )}
      </StatusHover>
      {depth > 0 && (
        <span
          aria-hidden
          data-branch-connector
          className="-mt-3 -mr-0.5 h-3.5 w-3 shrink-0 rounded-bl-md border-b-[1.5px] border-l-[1.5px] border-line-strong"
        />
      )}
      {roleTag && (
        <span
          data-channel-role={roleTag.kind}
          className={cn(
            'inline-flex h-4 shrink-0 items-center rounded px-1 text-[10px] font-medium',
            roleTag.kind === 'lead'
              ? 'bg-status-working/15 text-status-working'
              : 'max-w-14 truncate bg-selected text-fg-muted',
          )}
        >
          {roleTag.label}
        </span>
      )}
      <span
        className={cn(
          'min-w-0 truncate',
          !channel && !session.branch && 'flex-1',
          fresh && 'font-semibold text-accent-fg',
        )}
      >
        {session.title}
      </span>
      {session.branch && (
        <span
          data-branch-tag={session.branch.tag}
          className={cn(
            'mr-auto inline-flex h-[18px] shrink-0 items-center rounded-full px-1.5 text-[10.5px] font-medium',
            session.branch.tag === 'copy'
              ? 'bg-accent-soft text-accent-fg'
              : 'border border-line-subtle bg-subtle text-fg-muted',
          )}
        >
          {tr(`branch.tag.${session.branch.tag}`)}
        </span>
      )}
      {channel && (
        <span
          data-session-channel-tag
          className="max-w-[45%] shrink-0 truncate rounded bg-status-working/12 px-1.5 py-px text-meta font-medium text-status-working"
        >
          # {channel}
        </span>
      )}
    </SessionRow>
  )
}
