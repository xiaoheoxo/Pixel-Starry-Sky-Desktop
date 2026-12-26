// 频道名、可见范围、项目、「消息 / 任务」切换和成员菜单。窄栏优先保留可见范围与操作。
import { useRef, useState } from 'react'
import {
  ArrowLeftRight,
  AtSign,
  Bot,
  Copy,
  Ellipsis,
  FolderClosed,
  Hash,
  Lock,
  Pencil,
  Settings,
  Settings2,
  UserMinus,
  UserPlus,
  Users,
} from 'lucide-react'
import { useI18n } from '@/i18n/I18nProvider'
import { tr, translateMessage } from '../../i18n/core'
import { Button, cn, IconButton, Popover, useToast } from '@/ui'
import { SEGMENT_TRACK, segmentItem } from '@/ui/Segmented'
import { ActionMenu, type MenuAction } from '@/ui/ActionMenu'
import { ConfirmDialog } from '@/ui/ConfirmDialog'
import type { AgentMember, Channel, ChannelMember } from '@/data/types'
import type { AgentConfig } from '../../../../shared/types/channels'
import { channelActions, useChannels } from './store'
import { canManageTeam } from './teamModel'
import { addableAgents, memberLoad } from './model'
import { TeamSettingsDialog } from './TeamDialog'
import { AgentDialog } from './ChannelDialogs'
import { agentCredit, MemberAvatar } from './ChannelMessage'

/** 顶栏的成员头像组 + 状态字；点开弹出成员卡（@ 派活、⋯ 编辑 / 复制 / 移出、牵头标记、添加 AI 成员、底下一条进右侧面板） */
function MembersPill({
  channel,
  members,
  archived,
  onMention,
  onOpenPanel,
  onOpenSession,
  onAddAgent,
  onAgentDialog,
  onRemoveAgent,
}: {
  channel: Channel
  members: readonly ChannelMember[]
  archived: boolean
  /** 成员卡上每个 AI 的 @；没有时不出 */
  onMention?: (member: AgentMember) => void
  onOpenPanel: () => void
  /** 成员卡上点一个有会话的 AI：打开它的会话 */
  onOpenSession?: (sessionId: string) => void
  /** 本机频道：成员卡底下的「添加 AI 成员」；没有时不出 */
  onAddAgent?: () => void
  /** 编辑 / 复制某个 AI 的设置（弹窗在 ChannelBar 里，关弹层不影响） */
  onAgentDialog: (config: AgentConfig, from: boolean) => void
  onRemoveAgent: (member: AgentMember) => void
}) {
  useI18n()
  const [open, setOpen] = useState(false)
  const [rowMenu, setRowMenu] = useState<{ member: AgentMember; x: number; y: number } | null>(null)
  const anchor = useRef<HTMLButtonElement>(null)
  // 只剩我自己、又没有添加入口时不出（我不算成员）
  const others = members.filter(m => !(m.kind === 'human' && m.you))
  if (others.length === 0 && !onAddAgent) return null
  const agents = members.filter((m): m is AgentMember => m.kind === 'agent')
  const humans = members.filter(m => m.kind === 'human')
  const busy = agents.filter(m => memberLoad(channel, m).state === 'running').length
  const summary =
    agents.length === 0
      ? onAddAgent
        ? tr('channels.bar.noAgents')
        : tr('channels.bar.people', { count: others.length })
      : busy === 0
        ? tr('channels.bar.agentsIdle', { count: agents.length })
        : tr('channels.bar.agentsBusy', { count: agents.length, busy })
  return (
    <>
      <button
        ref={anchor}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        data-channel-members=""
        onClick={() => setOpen(o => !o)}
        title={summary}
        aria-label={summary}
        className="press flex h-9 shrink-0 items-center gap-2 rounded-lg px-1.5 text-meta text-fg-secondary hover:bg-hover"
      >
        <span className="flex items-center pl-1">
          {others.length === 0 ? (
            <span className="inline-flex size-[22px] items-center justify-center rounded-full border border-dashed border-line text-fg-faint">
              <Bot size={12} strokeWidth={1.5} />
            </span>
          ) : (
            others
              .slice(0, 4)
              .map((m, i) => (
                <MemberAvatar
                  key={m.id}
                  member={m}
                  size={24}
                  className={cn('ring-2 ring-surface', i > 0 && '-ml-1.5')}
                />
              ))
          )}
        </span>
        <span className="whitespace-nowrap">
          {others.length === 0 ? summary : tr('channels.work.members', { count: members.length })}
        </span>
      </button>
      <Popover
        open={open}
        onClose={() => setOpen(false)}
        anchor={anchor}
        align="end"
        offset={6}
        bare
        role="dialog"
        aria-label={tr('channels.bar.popLabel')}
        className="w-[300px] p-2"
      >
        {agents.length === 0 && onAddAgent && (
          <p className="px-1.5 pt-1 pb-2 text-meta text-fg-muted">{tr('channels.members.noAgents')}</p>
        )}
        {agents.map(m => {
          const at = onMention && !(m.mine === false && m.policy === 'owner')
          // 状态按这个频道里的活算（和原来成员行一样），不看全局的 m.status
          const load = memberLoad(channel, m)
          const status =
            load.state === 'running'
              ? load.queued > 0
                ? `+${load.queued}`
                : tr('channels.list.agentRunning')
              : load.state === 'waiting'
                ? tr('channels.status.waiting')
                : load.state === 'queued'
                  ? tr('channels.list.agentQueued', { count: load.queued })
                  : tr(load.state === 'offline' ? 'channels.status.offline' : 'channels.status.idle')
          // 有会话的点了打开它（先关弹层）；别人的 AI 不开
          const sessionId = m.mine === false ? null : (m.sessionId ?? m.boundSession?.id ?? null)
          const who = (
            <>
              <MemberAvatar member={m} size={26} />
              <div className="min-w-0 flex-1">
                <div className="flex min-w-0 items-center gap-1.5">
                  <span className="min-w-0 truncate text-ui font-medium text-fg">{m.name}</span>
                  {channel.lead === m.id && (
                    <span className="shrink-0 rounded-sm bg-accent-soft px-1.5 text-label text-accent-fg">
                      {tr('channels.members.lead')}
                    </span>
                  )}
                </div>
                <div className="truncate text-meta text-fg-muted">
                  {[agentCredit(m), status].filter(Boolean).join(' · ')}
                </div>
              </div>
            </>
          )
          // 别人的 AI：只读，没有编辑 / 复制（移出还可以，和右侧面板一样）；归档的不能改
          const foreign = m.mine === false
          const hasMenu = (!!m.config && !foreign) || !archived
          return (
            <div key={m.id} className="flex items-center gap-1 rounded-lg hover:bg-hover">
              {sessionId ? (
                <button
                  type="button"
                  title={tr('channels.list.openAgentSession', { name: m.name })}
                  onClick={() => {
                    setOpen(false)
                    onOpenSession?.(sessionId)
                  }}
                  className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-1.5 py-1.5 text-left"
                >
                  {who}
                </button>
              ) : (
                <div
                  title={tr('channels.list.noAgentSession', { name: m.name })}
                  className="flex min-w-0 flex-1 items-center gap-2.5 px-1.5 py-1.5"
                >
                  {who}
                </div>
              )}
              {at && (
                <IconButton
                  icon={AtSign}
                  label={tr('unify.mention', { name: m.name })}
                  size={24}
                  iconSize={13}
                  data-mention-agent={m.id}
                  onClick={() => {
                    setOpen(false)
                    onMention?.(m)
                  }}
                />
              )}
              {hasMenu && (
                <IconButton
                  icon={Ellipsis}
                  label={tr('channels.members.menu', { name: m.name })}
                  size={24}
                  iconSize={14}
                  className="mr-1"
                  onClick={e => {
                    const r = e.currentTarget.getBoundingClientRect()
                    setRowMenu({ member: m, x: r.right - 180, y: r.bottom + 4 })
                  }}
                />
              )}
            </div>
          )
        })}
        {agents.length > 0 && humans.length > 0 && <div className="my-1.5 border-t border-line-subtle" />}
        {humans.map(m => (
          <div key={m.id} className="flex items-center gap-2.5 rounded-lg px-1.5 py-1.5">
            <MemberAvatar member={m} size={26} />
            <span className="min-w-0 flex-1 truncate text-ui text-fg">
              {m.name}
              {m.kind === 'human' && m.you && <span className="text-fg-muted">{tr('channels.youSuffix')}</span>}
            </span>
          </div>
        ))}
        {onAddAgent && (
          <Button
            variant="primary"
            icon={Bot}
            data-channel-add-agent=""
            className="mt-1.5 h-8 w-full justify-center text-meta"
            onClick={() => {
              setOpen(false)
              onAddAgent()
            }}
          >
            {tr('channels.members.addAgent')}
          </Button>
        )}
        <button
          type="button"
          onClick={() => {
            setOpen(false)
            onOpenPanel()
          }}
          className="mt-1 h-8 w-full rounded-md px-2 text-left text-meta text-accent-fg hover:bg-hover"
        >
          {tr('channels.bar.panel')}
        </button>
      </Popover>
      {rowMenu && (
        <ActionMenu
          x={rowMenu.x}
          y={rowMenu.y}
          label={tr('channels.members.menu', { name: rowMenu.member.name })}
          actions={agentRowActions(rowMenu.member, archived, channel, onAgentDialog, onRemoveAgent)}
          onClose={() => setRowMenu(null)}
        />
      )}
    </>
  )
}

/** 成员卡上一个 AI 的 ⋯ 菜单：和右侧面板成员行的规则一致（别人的只能移出；归档的不能改、不能移出） */
function agentRowActions(
  member: AgentMember,
  archived: boolean,
  channel: Channel,
  onAgentDialog: (config: AgentConfig, from: boolean) => void,
  onRemoveAgent: (member: AgentMember) => void,
): MenuAction[] {
  const foreign = member.mine === false
  const config = member.config
  const remove: MenuAction[] = archived
    ? []
    : [
        {
          label: tr('channels.members.remove'),
          icon: UserMinus,
          danger: true,
          separator: true,
          run: () => onRemoveAgent(member),
        },
      ]
  if (foreign) return remove
  return [
    ...(config ? [{ label: tr('channels.members.edit'), icon: Pencil, run: () => onAgentDialog(config, false) }] : []),
    // 复制：新成员加进这个频道，所以归档的、团队的频道没有
    ...(config && !archived && channel.scope === 'local'
      ? [{ label: tr('channels.members.duplicate'), icon: Copy, run: () => onAgentDialog(config, true) }]
      : []),
    ...remove,
  ]
}

export type ChannelTab = 'messages' | 'tasks'
/** 标签条上的一格：团队的频道多一格「我的协作」（docs/ui/channels-unify.md §7.2） */
export type BarTab = ChannelTab | 'side'

/** 「只有我」或「团队名 · N 人」 */
export function audienceLabel(
  channel: Pick<Channel, 'scope'>,
  team: { name: string; members: unknown[] } | null,
): string {
  return channel.scope === 'team' && team
    ? tr('unify.aud.team', { name: team.name, count: team.members.length })
    : tr('unify.aud.me')
}

export function ChannelBar({
  channel,
  tab,
  onTab,
  openTasks,
  onShare,
  onUnshare,
  onAddAgent,
  side,
  members,
  allMembers,
  archived = false,
  membersShown,
  onMention,
  onOpenPanel,
  onOpenSession,
}: {
  channel: Channel
  tab: BarTab
  onTab: (tab: BarTab) => void
  /** 团队的频道、我不是观察者：有「我的协作」这一格；unread 是那一页里没读的 */
  side?: { unread: number } | null
  /** 还没结束的活有几件（写在「任务」上） */
  openTasks: number
  /** 只有我的频道：邀请队友（共享到团队）；没有时不出这一项 */
  onShare?: () => void
  /** 团队的频道、我是所有者：改回只有我 */
  onUnshare?: () => void
  /** 本机频道：成员卡底下的「添加 AI 成员」；没有时不出 */
  onAddAgent?: () => void
  /** 频道的成员（头像组和成员卡用）；只剩我自己时不出头像组 */
  members?: readonly ChannelMember[]
  /** 全部成员（「从已有成员添加」用） */
  allMembers?: readonly ChannelMember[]
  /** 归档的频道只读：成员卡上不能改、复制、移出 */
  archived?: boolean
  /** 详情或成员面板打开时隐藏设置按钮，保留位置以免顶栏左右移动。 */
  membersShown?: boolean
  /** 成员卡上 AI 成员行尾的 @；没有时不出 @ */
  onMention?: (member: AgentMember) => void
  /** 打开右侧成员面板（成员卡底下的「成员和设置」、⚙） */
  onOpenPanel?: () => void
  /** 成员卡上点有会话的 AI：打开它的会话 */
  onOpenSession?: (sessionId: string) => void
}) {
  useI18n()
  const team = useChannels(s => (channel.teamId ? (s.teams.find(t => t.id === channel.teamId) ?? null) : null))
  const toast = useToast()
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)
  const [settings, setSettings] = useState<{ invite: boolean } | null>(null)
  // 成员卡里的编辑 / 复制 / 移出：弹窗放在弹层外面，关了成员卡也不会没
  const [agentDialog, setAgentDialog] = useState<{ editing: AgentConfig | null; from?: AgentConfig } | null>(null)
  const [removing, setRemoving] = useState<AgentMember | null>(null)
  const [busy, setBusy] = useState(false)
  const shared = channel.scope === 'team'
  const owner = canManageTeam(team?.role)
  const actions: MenuAction[] = shared
    ? [
        ...(team ? [{ label: tr('unify.aud.manage'), icon: Settings, run: () => setSettings({ invite: false }) }] : []),
        ...(team && owner
          ? [{ label: tr('unify.aud.invite'), icon: UserPlus, run: () => setSettings({ invite: true }) }]
          : []),
        ...(onUnshare && owner
          ? [{ label: tr('unify.unshare.action'), icon: ArrowLeftRight, separator: true, run: onUnshare }]
          : []),
      ]
    : onShare
      ? [{ label: tr('unify.aud.invite'), icon: UserPlus, run: onShare }]
      : []
  const Icon = shared ? Users : Lock
  const label = audienceLabel(channel, team)
  const pill = cn(
    'flex h-7 min-w-0 shrink items-center gap-1.5 rounded-full px-2.5 text-meta',
    shared ? 'bg-accent-soft text-accent-fg' : 'bg-subtle text-fg-secondary',
  )
  const hint = tr(shared ? 'unify.aud.teamBody' : 'unify.aud.meBody')
  const others = addableAgents(channel, allMembers ?? [])
  return (
    <div data-channel-bar="" className="flex h-15 shrink-0 items-center gap-3 border-b border-line-subtle pr-3 pl-5">
      <h2
        className="flex max-w-[24%] min-w-0 items-center gap-1.5 text-prose font-semibold text-fg"
        title={channel.name}
      >
        <Hash size={18} className="shrink-0 text-accent-fg" />
        <span className="truncate">{channel.name}</span>
      </h2>
      {actions.length > 0 ? (
        <button
          type="button"
          data-channel-audience={shared ? 'team' : 'me'}
          aria-haspopup="menu"
          aria-label={tr('unify.aud.label', { who: label })}
          title={hint}
          onClick={e => {
            const r = e.currentTarget.getBoundingClientRect()
            setMenu({ x: r.left, y: r.bottom + 4 })
          }}
          className={cn(pill, 'press hover:opacity-85')}
        >
          <Icon size={13} strokeWidth={1.75} className="shrink-0" />
          <span className="min-w-0 truncate">{label}</span>
        </button>
      ) : (
        <span data-channel-audience={shared ? 'team' : 'me'} title={hint} className={pill}>
          <Icon size={13} strokeWidth={1.75} className="shrink-0" />
          <span className="min-w-0 truncate">{label}</span>
        </span>
      )}
      {channel.project && !shared && (
        <span
          data-channel-project=""
          title={channel.project}
          className="flex min-w-0 shrink items-center gap-1 text-meta text-fg-muted"
        >
          <FolderClosed size={13} strokeWidth={1.5} className="shrink-0" />
          <span className="min-w-0 truncate">{channel.project}</span>
        </span>
      )}
      <p className="min-w-0 flex-1 truncate text-meta text-fg-faint" title={channel.topic ?? undefined}>
        {channel.topic}
      </p>
      <div role="tablist" aria-label={tr('unify.tab.label')} className={SEGMENT_TRACK}>
        {(['messages', 'tasks', ...(side ? (['side'] as const) : [])] as const).map(v => (
          <button
            key={v}
            type="button"
            role="tab"
            aria-selected={tab === v}
            data-channel-tab={v}
            onClick={() => onTab(v)}
            className={cn(segmentItem(tab === v), 'px-2.5 text-meta')}
          >
            {v === 'messages'
              ? tr('unify.tab.messages')
              : v === 'side'
                ? side && side.unread > 0
                  ? tr('unify.tab.sideCount', { count: side.unread })
                  : tr('unify.tab.side')
                : openTasks > 0
                  ? tr('unify.tab.tasksCount', { count: openTasks })
                  : tr('unify.tab.tasks')}
          </button>
        ))}
      </div>
      {members && onOpenPanel && (
        <MembersPill
          channel={channel}
          members={members}
          archived={archived}
          onMention={onMention}
          onOpenPanel={onOpenPanel}
          onOpenSession={onOpenSession}
          onAddAgent={onAddAgent}
          onAgentDialog={(config, from) => setAgentDialog(from ? { editing: null, from: config } : { editing: config })}
          onRemoveAgent={setRemoving}
        />
      )}
      {onOpenPanel && (
        <IconButton
          icon={Settings2}
          label={tr('channels.bar.panel')}
          className={membersShown ? 'invisible' : undefined}
          size={28}
          iconSize={15}
          onClick={onOpenPanel}
        />
      )}
      {menu && (
        <ActionMenu
          x={menu.x}
          y={menu.y}
          label={tr('unify.aud.title')}
          actions={actions}
          onClose={() => setMenu(null)}
        />
      )}
      {settings && channel.teamId && (
        <TeamSettingsDialog
          teamId={channel.teamId}
          tab="members"
          focusInvite={settings.invite}
          onClose={() => setSettings(null)}
        />
      )}
      {agentDialog && (
        <AgentDialog
          channel={channel}
          editing={agentDialog.editing}
          from={agentDialog.from}
          others={others}
          onClose={() => setAgentDialog(null)}
        />
      )}
      {removing && (
        <ConfirmDialog
          danger
          title={tr('channels.members.removeTitle', { name: removing.name })}
          description={
            removing.task || removing.queued
              ? tr('channels.members.removeBody', { count: (removing.task ? 1 : 0) + (removing.queued ?? 0) })
              : tr('channels.members.removeBodyIdle')
          }
          confirmLabel={tr('channels.members.remove')}
          cancelLabel={tr('channels.dialog.cancel')}
          busy={busy}
          onConfirm={() => {
            setBusy(true)
            channelActions
              .removeMember(channel.id, removing.id)
              .then(
                () => setRemoving(null),
                e => toast(tr('channels.task.actionFailed', { error: translateMessage((e as Error).message) })),
              )
              .finally(() => setBusy(false))
          }}
          onCancel={() => setRemoving(null)}
        />
      )}
    </div>
  )
}
