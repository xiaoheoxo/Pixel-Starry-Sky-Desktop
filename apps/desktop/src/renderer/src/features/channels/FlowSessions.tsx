// 频道列表下面：当前频道里流程的子对话（每一步的执行、审核各一个会话），点了直接打开会话
import { useMemo } from 'react'
import { useI18n } from '@/i18n/I18nProvider'
import { tr } from '../../i18n/core'
import { cn } from '@/ui'
import type { ChannelMember, ChannelMessage, ChannelTask } from '@/data/types'
import type { ChannelTextMessage, FlowStep } from '../../../../shared/types/channels'
import { MemberAvatar } from './ChannelMessage'
import { canvasNodes, type CanvasStatus } from './flowCanvasModel'
import { StepNumber } from './StepReferences'
import { useChannels } from './store'

const NO_MESSAGES: readonly ChannelMessage[] = []

/** 状态小圆点：在跑橙、审核 / 等你琥珀、出错红、完成空心 */
const DOT: Partial<Record<CanvasStatus, string>> = {
  queued: 'bg-fg-faint',
  running: 'bg-active',
  asking: 'bg-warn',
  gated: 'bg-warn',
  reviewing: 'bg-warn',
  failed: 'bg-danger',
  delivered: 'bg-transparent shadow-[inset_0_0_0_1.5px_var(--text-faint)]',
}

interface Row {
  key: string
  sessionId: string
  member: ChannelMember | undefined
  role: string
  status: CanvasStatus
}

interface Group {
  key: string
  number: number
  status: CanvasStatus
  title: string
  rows: Row[]
}

/** 进行中 / 暂停的流程里，已经开始的步骤：按画布上的节点分组（审它的步骤并进同一组） */
export function flowSessionGroups(
  messages: readonly ChannelMessage[],
  members: ReadonlyMap<string, ChannelMember>,
): Group[] {
  const taskOf = new Map<string, ChannelTask>()
  for (const m of messages) if (m.kind === 'task') taskOf.set(m.id, m)
  const sessionOf = (s: FlowStep) => (s.taskId ? taskOf.get(s.taskId)?.sessionId : null) ?? null
  return messages.flatMap(m => {
    const flow = m.kind === 'message' ? (m as ChannelTextMessage).flow : undefined
    if (!flow || (flow.status !== 'running' && flow.status !== 'paused')) return []
    return canvasNodes(flow, taskOf).flatMap(n => {
      const people = [
        { s: n.step, role: tr('channels.canvas.exec'), status: n.step.status === 'delivered' ? 'delivered' : n.status },
        ...n.reviews.map(r => ({ s: r, role: tr('channels.canvas.reviewer'), status: r.status as CanvasStatus })),
      ]
      const rows = people.flatMap(({ s, role, status }) => {
        const sessionId = sessionOf(s)
        if (s.taskId && taskOf.get(s.taskId)?.status === 'queued') status = 'queued'
        return sessionId ? [{ key: s.id, sessionId, member: members.get(s.memberId), role, status }] : []
      })
      const number = flow.steps.findIndex(s => s.id === n.step.id) + 1
      return rows.length ? [{ key: `${m.id}:${n.step.id}`, number, status: n.status, title: n.step.title, rows }] : []
    })
  })
}

export function FlowSessions({
  channelId,
  onOpenSession,
}: {
  channelId: string
  onOpenSession: (sessionId: string) => void
}) {
  useI18n()
  const messages = useChannels(s => s.messages[channelId] ?? NO_MESSAGES)
  const memberList = useChannels(s => s.members)
  const members = useMemo(() => new Map(memberList.map(m => [m.id, m])), [memberList])
  const groups = flowSessionGroups(messages, members)
  if (!groups.length) return null
  return (
    <section className="mt-2 flex shrink-0 flex-col" data-flow-sessions aria-label={tr('channels.canvas.sessions')}>
      <h3 className="flex h-7 items-center px-2 text-label font-medium text-fg-muted">
        {tr('channels.canvas.sessions')}
        <span className="ml-1.5 text-fg-faint tabular-nums">{groups.reduce((n, g) => n + g.rows.length, 0)}</span>
      </h3>
      {groups.map(g => (
        <div key={g.key} className="flex flex-col gap-px">
          <div
            className="flex items-center gap-1.5 px-2 pt-1.5 pb-0.5 text-label text-fg-faint [--step-size:15px]"
            title={g.title}
          >
            <StepNumber n={g.number} status={g.status} />
            <span className="truncate">{g.title}</span>
          </div>
          {g.rows.map(r => (
            <button
              key={r.key}
              type="button"
              onClick={() => onOpenSession(r.sessionId)}
              title={`${g.title} · ${r.role} · ${r.member?.name ?? '?'}`}
              className="flex h-7 min-w-0 items-center gap-2 rounded-md px-2 text-left text-list text-fg-secondary hover:bg-hover"
            >
              <MemberAvatar member={r.member} size={16} />
              <span className="min-w-0 flex-1 truncate">
                {r.member?.name ?? '?'}
                <span className="ml-1 text-label text-fg-faint">{r.role}</span>
              </span>
              {DOT[r.status] && <span aria-hidden className={cn('size-[7px] shrink-0 rounded-full', DOT[r.status])} />}
            </button>
          ))}
        </div>
      ))}
    </section>
  )
}
