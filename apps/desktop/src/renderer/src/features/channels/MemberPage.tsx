// AI 成员整页（docs/ui/member-page.md §2.1、§2.2）：频道页中间代替时间线。头部、设置 / 动态两个页签；
// 设置就是成员表单的整页模式（AgentDialog page），动态是用量和它在各个频道接过的活
import { useMemo, useState } from 'react'
import { ArrowUpRight, Copy, Ellipsis, MessageSquare, Trash2, X } from 'lucide-react'
import { useI18n } from '@/i18n/I18nProvider'
import { tr, translateMessage, type TranslationKey } from '@/i18n/core'
import { relativeTime } from '@/features/engine/labels'
import { appendComposerInline } from '@/features/engine/drafts'
import { OPEN_SESSION_EVENT } from '@/features/engine'
import { IconButton } from '@/ui'
import { ActionMenu, type MenuAction } from '@/ui/ActionMenu'
import { ConfirmDialog } from '@/ui/ConfirmDialog'
import { cn } from '@/ui/cn'
import type { AgentMember, Channel, ChannelTask, ChannelTaskStatus } from '../../../../shared/types/channels'
import { agentMeta, MemberAvatar } from './ChannelMessage'
import { AgentDialog } from './ChannelDialogs'
import { DayBars, UsageCells } from './ChannelMembers'
import { channelDraftKey } from './draftKey'
import { costCell, durText } from './format'
import { MemberCapLine } from './MemberLimits'
import { channelActions, useChannels } from './store'

const TASK_LABEL: Record<ChannelTaskStatus, TranslationKey> = {
  queued: 'channels.task.queued',
  approval: 'team.task.approvalShort',
  running: 'channels.task.running',
  waiting: 'channels.task.waiting',
  done: 'channels.task.done',
  failed: 'channels.task.failed',
  stopped: 'channels.task.stopped',
}
/** 动态页签最多列几项 */
const RECENT_MAX = 30

type Tab = 'settings' | 'activity'

export function MemberPage({ id }: { id: string }) {
  useI18n()
  const member = useChannels(s => s.members.find((m): m is AgentMember => m.kind === 'agent' && m.id === id))
  const channels = useChannels(s => s.channels)
  const selectedId = useChannels(s => s.selectedId)
  const [tab, setTab] = useState<Tab>('settings')
  // 撤销修改、保存后换 key 重新挂载表单
  const [rev, setRev] = useState(0)
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)
  const [dialog, setDialog] = useState<'delete' | 'duplicate' | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const inChannels = useMemo(
    () => channels.filter(c => c.scope === 'local' && !c.archivedAt && c.memberIds.includes(id)),
    [channels, id],
  )
  const close = () => channelActions.openNeeds(false)
  const config = member?.config
  if (!member || !config)
    return (
      <Shell label={tr('channels.memberPage.gone')} onClose={close}>
        <p className="px-5 py-10 text-center text-list text-fg-faint">{tr('channels.memberPage.gone')}</p>
      </Shell>
    )
  const today = member.usage ? costCell(member.usage.today, true).text : null
  const month = member.usage ? costCell(member.usage.month, true).text : null
  const session = member.sessionId ?? member.boundSession?.id ?? null
  // 发消息：在它所在的频道（正在看的那个优先）的输入框里写上 @它
  const target = inChannels.find(c => c.id === selectedId) ?? inChannels[0]
  const message = () =>
    target &&
    channelActions.leaveMemberThen(() => {
      channelActions.openNeeds(false)
      channelActions.select(target.id)
      appendComposerInline(channelDraftKey(target.id), `@${member.name} `)
    })
  const actions: MenuAction[] = [
    { label: tr('channels.memberPage.duplicate'), icon: Copy, run: () => setDialog('duplicate') },
    ...(session
      ? [
          {
            label: tr('channels.memberPage.openSession'),
            icon: ArrowUpRight,
            run: () =>
              channelActions.leaveMemberThen(() =>
                window.dispatchEvent(new CustomEvent(OPEN_SESSION_EVENT, { detail: { sessionId: session } })),
              ),
          },
        ]
      : []),
    {
      label: tr('channels.memberPage.delete'),
      icon: Trash2,
      danger: true,
      separator: true,
      run: () => setDialog('delete'),
    },
  ]
  const sub = [
    tr('channels.memberPage.inChannels', { n: inChannels.length }),
    today && today !== '—' && tr('channels.memberPage.today', { cost: today }),
    month && month !== '—' && tr('channels.memberPage.month', { cost: month }),
  ]
    .filter(Boolean)
    .join(' · ')
  const duty = config.instructions.trim().split(/\r?\n/)[0]
  // 设置变了（别处保存、快捷菜单）就重新挂载表单；「今天放开」只改 capLiftedOn，不打断正在改的表单
  const { capLiftedOn: _lifted, ...formConfig } = config
  const formKey = JSON.stringify(formConfig)
  return (
    <Shell label={tr('channels.memberPage.label', { name: member.name })} onClose={close}>
      <header className="shrink-0 border-b border-line-subtle px-6 pt-1">
        <div className="flex min-w-0 items-center gap-3">
          <MemberAvatar member={member} size={44} />
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-baseline gap-2">
              <h2 className="truncate text-[17px] font-semibold text-fg">{member.name}</h2>
              <span className="shrink-0 truncate text-meta text-fg-faint">{agentMeta(member)}</span>
            </div>
            {duty && (
              <p className="truncate text-meta text-fg-secondary" title={duty}>
                {duty}
              </p>
            )}
            <p className="truncate text-label text-fg-faint">{sub}</p>
            <MemberCapLine config={config} spent={member.usage?.today.costUsd} />
          </div>
          {target && (
            <button
              type="button"
              onClick={message}
              className="press flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-line px-3 text-ui text-fg-secondary hover:bg-hover hover:text-fg"
            >
              <MessageSquare size={14} strokeWidth={1.5} />
              {tr('channels.memberPage.message')}
            </button>
          )}
          <IconButton
            icon={Ellipsis}
            label={tr('channels.memberPage.more')}
            size={30}
            iconSize={15}
            onClick={e => {
              const r = e.currentTarget.getBoundingClientRect()
              setMenu({ x: r.right - 200, y: r.bottom + 4 })
            }}
          />
        </div>
        <div role="tablist" className="mt-2 flex gap-5">
          {(['settings', 'activity'] as const).map(t => (
            <button
              key={t}
              type="button"
              role="tab"
              aria-selected={tab === t}
              onClick={() => setTab(t)}
              className={cn(
                '-mb-px border-b-2 pt-1 pb-2 text-ui',
                tab === t ? 'border-accent font-medium text-fg' : 'border-transparent text-fg-muted hover:text-fg',
              )}
            >
              {tr(`channels.memberPage.tab.${t}`)}
            </button>
          ))}
        </div>
      </header>
      <div className="@container selectable min-h-0 flex-1 overflow-y-auto px-6 pt-4 [scrollbar-width:thin]">
        <div className="mx-auto max-w-[1040px]">
          {/* 切到动态时表单留着（藏起来），没保存的改动不丢 */}
          <div hidden={tab !== 'settings'}>
            <AgentDialog
              key={`${rev}:${formKey}`}
              page
              channel={null}
              editing={config}
              others={[]}
              onClose={() => {}}
              onRevert={() => setRev(n => n + 1)}
            />
          </div>
          {tab === 'activity' && <MemberActivity member={member} inChannels={inChannels} />}
        </div>
      </div>
      {menu && (
        <ActionMenu
          x={menu.x}
          y={menu.y}
          label={tr('channels.memberPage.more')}
          actions={actions}
          onClose={() => setMenu(null)}
        />
      )}
      {dialog === 'duplicate' && (
        <AgentDialog
          channel={null}
          editing={null}
          from={config}
          others={[]}
          onClose={() => setDialog(null)}
          onCreated={newId => channelActions.openMember(newId)}
        />
      )}
      {dialog === 'delete' && (
        <ConfirmDialog
          danger
          title={tr('agentsSettings.deleteTitle', { name: member.name })}
          description={tr(
            member.boundSession !== undefined ? 'agentsSettings.deleteBodyBound' : 'agentsSettings.deleteBody',
          )}
          confirmLabel={tr('agentsSettings.delete')}
          cancelLabel={tr('channels.dialog.cancel')}
          busy={busy}
          error={error}
          onConfirm={() => {
            setBusy(true)
            setError(null)
            channelActions
              .deleteMember(member.id)
              .then(
                () => {
                  setDialog(null)
                  channelActions.setMemberDirty(false)
                  close()
                },
                (e: unknown) => setError(translateMessage((e as Error)?.message ?? String(e))),
              )
              .finally(() => setBusy(false))
          }}
          onCancel={() => {
            setDialog(null)
            setError(null)
          }}
        />
      )}
    </Shell>
  )
}

function Shell({ label, onClose, children }: { label: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <section
      aria-label={label}
      data-member-page=""
      data-channel-panel=""
      className="conversation-view flex min-w-[360px] flex-1 flex-col"
    >
      <div className="flex h-11 shrink-0 items-center justify-end px-3">
        <IconButton icon={X} label={tr('channels.memberPage.close')} size={28} iconSize={15} onClick={onClose} />
      </div>
      {children}
    </section>
  )
}

/** 动态：用量、最近的活（读已经载入的频道消息）、在哪些频道 */
function MemberActivity({ member, inChannels }: { member: AgentMember; inChannels: readonly Channel[] }) {
  useI18n()
  const messages = useChannels(s => s.messages)
  const all = useChannels(s => s.channels)
  const now = Date.now()
  const recent = useMemo(() => {
    const list: { channel: Channel; task: ChannelTask }[] = []
    for (const [channelId, items] of Object.entries(messages)) {
      const channel = all.find(c => c.id === channelId)
      if (!channel) continue
      for (const m of items) if (m.kind === 'task' && m.assigneeId === member.id) list.push({ channel, task: m })
    }
    return list.sort((a, b) => (b.task.startedAt ?? b.task.at) - (a.task.startedAt ?? a.task.at)).slice(0, RECENT_MAX)
  }, [messages, all, member.id])
  const partial = inChannels.some(c => !messages[c.id])
  const stats = member.stats
  return (
    <div className="flex flex-col gap-5 pb-10">
      <section className="flex flex-col gap-2">
        <h3 className="text-label font-medium text-fg-muted">{tr('channels.memberPage.usage')}</h3>
        <dl className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-2 rounded-xl border border-line-card bg-surface p-3 text-meta">
          {member.usage && <UsageCells usage={member.usage} />}
          {!!stats?.days?.some(n => n > 0) && <DayBars days={stats.days} />}
          {stats && (
            <dd className="col-span-2 text-fg-muted">
              {tr('channels.memberPage.stats', { total: stats.total, done: stats.done, failed: stats.failed })}
            </dd>
          )}
        </dl>
      </section>
      <section className="flex flex-col gap-2">
        <h3 className="flex items-baseline gap-2 text-label font-medium text-fg-muted">
          {tr('channels.memberPage.recent')}
          <span className="font-normal text-fg-faint">{tr('channels.memberPage.recentHint')}</span>
        </h3>
        <div className="overflow-hidden rounded-xl border border-line-card bg-surface">
          {recent.length === 0 ? (
            <p className="px-3 py-4 text-list text-fg-faint">{tr('channels.memberPage.recentEmpty')}</p>
          ) : (
            recent.map(({ channel, task }) => {
              const ms = task.startedAt && task.endedAt ? task.endedAt - task.startedAt : null
              return (
                <button
                  key={task.id}
                  type="button"
                  data-member-task={task.id}
                  onClick={() =>
                    channelActions.leaveMemberThen(() => void channelActions.focusMessage(channel.id, task.id, task.at))
                  }
                  className="flex w-full min-w-0 items-center gap-3 border-t border-line-subtle px-3 py-2 text-left text-list first:border-t-0 hover:bg-hover"
                >
                  <span className="w-28 shrink-0 truncate text-meta text-fg-muted"># {channel.name}</span>
                  <span className="min-w-0 flex-1 truncate text-fg">{task.title}</span>
                  <span
                    className={cn(
                      'shrink-0 text-meta',
                      task.status === 'done'
                        ? 'text-success'
                        : task.status === 'failed'
                          ? 'text-danger'
                          : task.status === 'running'
                            ? 'text-accent-fg'
                            : 'text-fg-muted',
                    )}
                  >
                    {tr(TASK_LABEL[task.status])}
                  </span>
                  <span className="w-16 shrink-0 text-right text-meta text-fg-faint tabular-nums">
                    {ms !== null ? durText(ms) : relativeTime(task.startedAt ?? task.at, now)}
                  </span>
                </button>
              )
            })
          )}
        </div>
        {partial && <p className="text-meta text-fg-faint">{tr('channels.memberPage.recentPartial')}</p>}
      </section>
      <section className="flex flex-col gap-2">
        <h3 className="text-label font-medium text-fg-muted">{tr('channels.memberPage.channels')}</h3>
        <div className="overflow-hidden rounded-xl border border-line-card bg-surface">
          {inChannels.length === 0 ? (
            <p className="px-3 py-3 text-list text-fg-faint">{tr('channels.memberPage.noChannels')}</p>
          ) : (
            inChannels.map(c => (
              <div
                key={c.id}
                className="flex min-w-0 items-center gap-2 border-t border-line-subtle px-3 py-1.5 first:border-t-0"
              >
                <button
                  type="button"
                  onClick={() =>
                    channelActions.leaveMemberThen(() => {
                      channelActions.openNeeds(false)
                      channelActions.select(c.id)
                    })
                  }
                  className="min-w-0 flex-1 truncate text-left text-list text-fg hover:underline"
                >
                  # {c.name}
                </button>
                <button
                  type="button"
                  onClick={() => void channelActions.removeMember(c.id, member.id)}
                  className="press h-7 shrink-0 rounded-md px-2 text-meta text-fg-muted hover:bg-hover hover:text-fg"
                >
                  {tr('channels.memberPage.removeFrom')}
                </button>
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  )
}
