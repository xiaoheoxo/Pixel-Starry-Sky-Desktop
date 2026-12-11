import { useI18n } from '@/i18n/I18nProvider'
import { tr, translateMessage } from '../../i18n/core'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Archive,
  ArrowLeftRight,
  BookmarkPlus,
  ArchiveRestore,
  AtSign,
  ChevronDown,
  Copy,
  FolderOpen,
  CloudOff,
  Ellipsis,
  Hash,
  Inbox,
  Lock,
  LogOut,
  Pencil,
  Plus,
  Search,
  Settings,
  Sparkles,
  Trash2,
  UserPlus,
  Users,
  Zap,
  type LucideIcon,
} from 'lucide-react'
import { Avatar, Button, cn, CountBadge, IconButton, Popover, Spinner, useToast } from '@/ui'
import { ActionMenu, type MenuAction } from '@/ui/ActionMenu'
import { ConfirmDialog } from '@/ui/ConfirmDialog'
import { SidebarEmpty } from '@/features/sidebar/SidebarSection'
import { FlowSessions } from './FlowSessions'
import { useAccount } from '@/features/account'
import type { AgentMember, Channel, ChannelMember } from '@/data/types'
import type { PendingInvite, TeamInfo } from '../../../../shared/types/channels'
import { channelActions, channelsLive, selfMember, useChannels } from './store'
import { useNeeds } from './needs'
import { unreadInbox } from './teamInboxModel'
import { SavePresetDialog } from './ChannelPresets'
import { usePresets } from './presets'
import { NewChannelDialog } from './NewChannelDialog'
import { pickFolders } from '@/features/engine/store'
import { MemberAvatar } from './ChannelMessage'
import { channelLoad } from './model'
import { ChannelDialog } from './ChannelDialogs'
import { MemberList } from './MemberList'
import { AgentDialog } from './ChannelDialogs'
import { TeamSettingsDialog } from './TeamDialog'
import { ShareChannelDialog, UnshareChannelDialog } from './ShareDialogs'
import { roleLabel } from './TeamParts'
import { formatShortTime, formatSyncTime } from './format'
import { hitPlace, useChannelSearch } from './search'
import type { SearchFragment } from '@pixelsky/protocol'
import {
  ARCHIVED_SECTION,
  canCreateChannel,
  canDispatch,
  canManageTeam,
  groupChannels,
  hasThreads,
  onlineMembers,
  parseCollapsed,
  toggleCollapsed,
} from './teamModel'

const COLLAPSED_KEY = 'pixelsky.channels.collapsed'
/** 「已归档」默认收起：列表里记的是「展开了它」 */
const ARCHIVED_OPEN = 'archived:open'
/** 「AI 成员」组（docs/ui/member-page.md §2.1）收起时记在同一张收起表里 */
const MEMBERS_SECTION = 'members'

/** 折叠的段（团队 id / 'local'）存在 localStorage，换电脑不同步 */
function useCollapsed(): [readonly string[], (id: string) => void] {
  const [list, setList] = useState<string[]>(() => {
    try {
      return parseCollapsed(localStorage.getItem(COLLAPSED_KEY))
    } catch {
      return []
    }
  })
  const toggle = (id: string) =>
    setList(current => {
      const next = toggleCollapsed(current, id)
      try {
        localStorage.setItem(COLLAPSED_KEY, JSON.stringify(next))
      } catch {
        /* 存不了就只在本次运行里记住 */
      }
      return next
    })
  return [list, toggle]
}

function ChannelRow({
  channel,
  members,
  selected,
  onSelect,
  onMenu,
}: {
  channel: Channel
  /** 这个频道的成员（算行尾的在做 / 排队） */
  members: readonly ChannelMember[]
  selected: boolean
  onSelect: () => void
  /** 右键或点「⋯」：编辑、归档 / 恢复、删除；团队的频道是编辑、邀请队友、删除（演示模式没有） */
  onMenu?: (x: number, y: number) => void
}) {
  useI18n()
  // 只有带 load 的（本机）频道显示；团队频道用全局状态会把别的频道的活算进来
  const busy = channel.load ? channelLoad(channel, members) : { running: 0, queued: 0 }
  const agents = members.filter((m): m is AgentMember => m.kind === 'agent')
  const label = [
    channel.name,
    busy.running > 0 ? tr('channels.list.busyLabel', { count: busy.running }) : '',
    busy.queued > 0 ? tr('channels.list.queuedLabel', { count: busy.queued }) : '',
    channel.unread > 0 ? tr('channels.unreadCount', { count: channel.unread }) : '',
    channel.mentioned ? tr('channels.mentioned') : '',
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <div className="group relative shrink-0">
      <button
        type="button"
        aria-current={selected || undefined}
        aria-label={label}
        title={channel.topic ? `${channel.name}\n${channel.topic}` : channel.name}
        onClick={onSelect}
        onContextMenu={
          onMenu
            ? e => {
                e.preventDefault()
                onMenu(e.clientX, e.clientY)
              }
            : undefined
        }
        className={cn(
          'flex h-8 w-full min-w-0 items-center gap-2 rounded-md px-2.5 text-left text-list transition-colors',
          onMenu && 'group-hover:pr-9 group-focus-within:pr-9',
          // 选中：跟侧栏一样的中性选中底，只给 # 号留强调色，免得一大块绿色抢眼
          selected ? 'bg-selected font-medium text-fg' : 'text-fg-secondary hover:bg-hover',
        )}
      >
        <Hash
          size={14}
          strokeWidth={selected ? 2 : 1.5}
          className={cn('shrink-0', selected ? 'text-accent-fg' : 'text-fg-faint')}
        />
        <span className={cn('min-w-0 flex-1 truncate', channel.unread > 0 && 'font-medium text-fg')}>
          {channel.name}
        </span>
        {/* 选中的频道行尾露出成员头像（最多 3 个叠着），代替原来展开的成员行 */}
        {selected && agents.length > 0 && (
          <span className="flex shrink-0 items-center pl-0.5">
            {agents.slice(0, 3).map((m, i) => (
              <MemberAvatar key={m.id} member={m} size={16} className={cn('ring-2 ring-surface', i > 0 && '-ml-1')} />
            ))}
          </span>
        )}
        {!selected && busy.running > 0 && (
          <span className="flex shrink-0 items-center gap-1 text-label text-accent-fg">
            <Spinner size={11} className="text-accent-fg" mono />
            {busy.queued > 0 && busy.queued}
          </span>
        )}
        {!selected && busy.running === 0 && busy.queued > 0 && (
          <span className="shrink-0 text-label text-fg-faint">
            {tr('channels.list.agentQueued', { count: busy.queued })}
          </span>
        )}
        {channel.mentioned && <AtSign size={13} strokeWidth={2} className="shrink-0 text-accent-fg" />}
        {channel.unread > 0 && <CountBadge count={channel.unread} />}
      </button>
      {onMenu && (
        <IconButton
          icon={Ellipsis}
          label={tr('channels.members.channelMenu')}
          size={24}
          iconSize={14}
          className="absolute top-1 right-1 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 group-focus-within:opacity-100"
          onClick={e => {
            const r = e.currentTarget.getBoundingClientRect()
            onMenu(r.right - 180, r.bottom + 4)
          }}
        />
      )}
    </div>
  )
}

function Snippet({ parts }: { parts: readonly SearchFragment[] }) {
  return (
    <>
      {parts.map((p, i) =>
        p.match ? (
          <mark key={i} className="rounded-sm bg-accent-soft px-0.5 text-accent-fg">
            {p.text}
          </mark>
        ) : (
          <span key={i}>{p.text}</span>
        ),
      )}
    </>
  )
}

/** 搜索时列表下面的「消息」段（docs/ui/channels-local-ai.md §3.1 #8）：点一条切到那个频道并跳到那条消息 */
function MessageHits({
  query,
  channels,
  names,
}: {
  query: string
  channels: readonly Channel[]
  names: ReadonlyMap<string, string>
}) {
  useI18n()
  const { hits, truncated, loading } = useChannelSearch(query, { limit: 50 })
  return (
    <section data-channel-search-hits="" className="mt-2 flex shrink-0 flex-col">
      <h3 className="flex h-7 items-center gap-1.5 px-2 text-label font-medium text-fg-muted">
        {tr('channels.search.messages')}
        {loading && <Spinner size={11} />}
      </h3>
      {!loading && hits.length === 0 && <SidebarEmpty>{tr('channels.search.noMessages')}</SidebarEmpty>}
      <div className="flex flex-col gap-px">
        {hits.map(hit => {
          const place = hitPlace(hit, channels, names)
          return (
            <button
              key={hit.messageId}
              type="button"
              data-search-hit={hit.messageId}
              onClick={() => void channelActions.focusMessage(hit.channelId, hit.messageId, hit.at)}
              className="flex w-full min-w-0 flex-col gap-0.5 rounded-md px-2.5 py-1.5 text-left hover:bg-hover"
            >
              <span className="flex w-full min-w-0 items-center gap-2 text-label text-fg-faint">
                <span className="min-w-0 flex-1 truncate">
                  {tr('channels.search.place', { channel: place.channel, author: place.author })}
                  {place.archived && ` · ${tr('channels.search.archived')}`}
                </span>
                <span className="shrink-0">{formatShortTime(hit.at)}</span>
              </span>
              <span className="line-clamp-2 text-meta break-words text-fg-secondary">
                <Snippet parts={hit.snippet} />
              </span>
            </button>
          )
        })}
      </div>
      {truncated && (
        <p className="px-2.5 py-1 text-label text-fg-faint">{tr('channels.search.latest', { count: hits.length })}</p>
      )}
    </section>
  )
}

/** 邀请卡：别人邀请我加入团队，要点「加入」才加入（docs/ui/channels-phase-c.md §2.3） */
function InviteCard({ invite }: { invite: PendingInvite }) {
  useI18n()
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const respond = (accept: boolean) => {
    if (busy) return
    setBusy(true)
    channelActions
      .respondInvite(invite.id, accept)
      .catch(e => toast(tr('channels.task.actionFailed', { error: translateMessage((e as Error).message) })))
      .finally(() => setBusy(false))
  }
  return (
    <div className="mb-2 rounded-lg border border-line-card bg-surface p-3 shadow-sm">
      <p className="text-meta text-fg-muted">{tr('team.invite.card', { inviter: invite.inviter })}</p>
      <p className="mt-0.5 truncate text-list font-medium text-fg" title={invite.teamName}>
        {tr('team.invite.cardTeam', { team: invite.teamName, role: roleLabel(invite.role) })}
      </p>
      <div className="mt-2 flex justify-end gap-2">
        <Button className="h-7 px-2.5 text-meta" disabled={busy} onClick={() => respond(false)}>
          {tr('team.invite.decline')}
        </Button>
        <Button variant="primary" className="h-7 px-2.5 text-meta" disabled={busy} onClick={() => respond(true)}>
          {tr('team.invite.accept')}
        </Button>
      </div>
    </div>
  )
}

/** 段标题：折叠箭头、名字、（团队）在线头像 / 连不上云端的图标 / ⋯ 菜单、+ 新建频道 */
function SectionHeader({
  title,
  icon: Icon,
  collapsed,
  onToggle,
  team,
  names,
  selfId,
  offlineTip,
  onMenu,
  onAdd,
}: {
  title: string
  /** 谁能看到：只有我是锁、团队是多人；「已归档」没有 */
  icon?: LucideIcon
  collapsed: boolean
  onToggle: () => void
  team: TeamInfo | null
  names: ReadonlyMap<string, string>
  selfId: string | null
  offlineTip: string | null
  onMenu: (rect: DOMRect) => void
  onAdd: (() => void) | null
}) {
  useI18n()
  const online = team ? onlineMembers(team, names, selfId) : []
  return (
    <div className="flex h-7 shrink-0 items-center gap-1 pr-1 pl-1">
      <button
        type="button"
        aria-expanded={!collapsed}
        aria-label={tr('team.section.toggle', { name: title })}
        onClick={onToggle}
        className="flex min-w-0 flex-1 items-center gap-1 rounded-md px-1 text-left text-label font-medium text-fg-muted hover:text-fg-secondary"
      >
        <ChevronDown
          size={12}
          strokeWidth={1.75}
          className={cn('shrink-0 transition-transform', collapsed && '-rotate-90')}
        />
        {Icon && <Icon size={12} strokeWidth={1.75} className="shrink-0 text-fg-faint" />}
        <h3 className="min-w-0 truncate">{title}</h3>
        {offlineTip && (
          <span title={offlineTip} aria-label={offlineTip} className="shrink-0 text-warn">
            <CloudOff size={13} strokeWidth={1.75} />
          </span>
        )}
      </button>
      {online.length > 0 && (
        <span
          className="flex shrink-0 items-center pr-0.5"
          title={tr('team.section.online', { names: online.map(m => m.name).join(', ') })}
        >
          {online.map((m, i) => (
            <Avatar key={m.id} name={m.name} size={16} className={cn('ring-2 ring-surface', i > 0 && '-ml-1')} />
          ))}
        </span>
      )}
      {team && (
        <IconButton
          icon={Ellipsis}
          label={tr('team.menu', { name: title })}
          size={22}
          iconSize={14}
          onClick={e => onMenu(e.currentTarget.getBoundingClientRect())}
        />
      )}
      {onAdd && (
        <IconButton
          icon={Plus}
          label={team ? tr('team.newChannelIn', { name: title }) : tr('channels.new')}
          size={22}
          iconSize={14}
          onClick={onAdd}
        />
      )}
    </div>
  )
}

/** 频道列表（docs/ui/channels.md §4，团队分段见 channels-phase-c.md §3.1）：搜索、本机 + 每个团队一段、邀请卡、新建频道 / 团队 */
/** 列表顶部「需要你 N」（docs/ui/channels-collab-v2.md §2）：点开在右边看所有频道里等你处理的事 */
function NeedsEntry() {
  useI18n()
  const open = useChannels(s => s.needsOpen && s.overview === 'needs')
  const { needs } = useNeeds()
  // 团队收件箱里没读的也算（docs/ui/channels-unify.md §1）
  const team = useChannels(s => unreadInbox(s.inbox, Date.now()))
  const count = needs.length + team
  return (
    <button
      type="button"
      data-needs-entry=""
      aria-pressed={open}
      onClick={() => channelActions.openNeeds(!open)}
      className={cn(
        'mt-2 flex h-8 w-full items-center gap-2 rounded-md px-2.5 text-list',
        open ? 'bg-selected font-medium text-fg' : 'text-fg-secondary hover:bg-hover hover:text-fg',
      )}
    >
      <Inbox size={15} strokeWidth={1.5} className="shrink-0" />
      <span className="min-w-0 flex-1 truncate text-left">{tr('needs.entry')}</span>
      {count > 0 && <CountBadge count={count} max={99} />}
    </button>
  )
}

/** 「正在做 N」（docs/ui/channels-unify.md §2）：所有频道里每个 AI 成员手上的活 */
function DoingEntry() {
  useI18n()
  const open = useChannels(s => s.needsOpen && s.overview === 'doing')
  const { following } = useNeeds()
  const team = useChannels(
    s => s.members.filter(m => m.kind === 'agent' && !!m.teamAgentId && m.status === 'running').length,
  )
  const count = following.length + team
  return (
    <button
      type="button"
      data-doing-entry=""
      aria-pressed={open}
      onClick={() => channelActions.openNeeds(!open, 'doing')}
      className={cn(
        'mt-px flex h-8 w-full items-center gap-2 rounded-md px-2.5 text-list',
        open ? 'bg-selected font-medium text-fg' : 'text-fg-secondary hover:bg-hover hover:text-fg',
      )}
    >
      <Zap size={15} strokeWidth={1.5} className="shrink-0" />
      <span className="min-w-0 flex-1 truncate text-left">{tr('unify.doing.title')}</span>
      {count > 0 && (
        <span className="flex shrink-0 items-center gap-1 text-label text-accent-fg">
          <Spinner size={11} className="text-accent-fg" mono />
          {count}
        </span>
      )}
    </button>
  )
}

export function ChannelList({
  channels,
  selectedId,
  onSelect,
  agents,
  onOpenSession,
}: {
  channels: readonly Channel[]
  /** 当前频道流程里的子对话：点了打开会话（只有本机频道） */
  onOpenSession?: (sessionId: string) => void
  /** 新建频道时可以一起加进来的 AI 成员 */
  agents: readonly AgentMember[]
  selectedId: string
  onSelect: (id: string) => void
}) {
  useI18n()
  const toast = useToast()
  const account = useAccount()
  const teams = useChannels(s => s.teams)
  const invites = useChannels(s => s.invites)
  const connection = useChannels(s => s.teamsConnection)
  const syncedAt = useChannels(s => s.teamsSyncedAt)
  const members = useChannels(s => s.members)
  const self = useChannels(selfMember)
  // 团队里我的 id 是账号的 owner key，和本机频道里的 you 不同
  const youIds = useMemo(() => new Set(members.filter(m => m.kind === 'human' && m.you).map(m => m.id)), [members])
  const selfInTeam = (team: TeamInfo): string | null => team.members.find(m => youIds.has(m.id))?.id ?? self?.id ?? null
  const names = useMemo(() => new Map(members.map(m => [m.id, m.name])), [members])
  const [query, setQuery] = useState('')
  const [collapsed, toggleCollapse] = useCollapsed()
  // 云端没有团队接口：不显示任何团队入口
  const teamUi = connection !== 'unavailable'
  const searching = query.trim().length > 0
  const sections = useMemo(() => {
    const q = query.trim().toLowerCase()
    const shown = q
      ? channels.filter(c => c.name.toLowerCase().includes(q) || c.topic?.toLowerCase().includes(q))
      : channels
    return groupChannels(shown, teamUi ? teams : [], { searching: q.length > 0 })
  }, [channels, teams, teamUi, query])
  const [dialog, setDialog] = useState<
    | {
        kind: 'channel'
        teamId: string | null
        initial?: { presetId?: string; copyFrom?: string; folders?: string[] } | null
      }
    | { kind: 'settings'; teamId: string; tab: 'members' | 'settings'; focusInvite?: boolean }
    | { kind: 'leave'; team: TeamInfo }
    | { kind: 'editChannel'; channel: Channel }
    | { kind: 'savePreset'; channel: Channel }
    | { kind: 'deleteChannel'; channel: Channel }
    | { kind: 'share'; channel: Channel }
    | { kind: 'unshare'; channel: Channel }
    | null
  >(null)
  const [menu, setMenu] = useState<{ x: number; y: number; team: TeamInfo } | null>(null)
  const [channelMenu, setChannelMenu] = useState<{ x: number; y: number; channel: Channel } | null>(null)
  const [busy, setBusy] = useState(false)
  const [newAgent, setNewAgent] = useState(false)

  const createLocal = () => setDialog({ kind: 'channel', teamId: null })
  // 频道页里 Ctrl+N 新建频道（docs/ui/channel-workspace.md §1）：输入框里也认，别的弹窗开着时不抢
  const createRef = useRef(createLocal)
  createRef.current = createLocal
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'n') return
      if (document.querySelector('[role="dialog"][aria-modal="true"],[data-session-confirm]')) return
      e.preventDefault()
      createRef.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  const presets = usePresets()
  const [newMenu, setNewMenu] = useState(false)
  const newMenuRef = useRef<HTMLButtonElement>(null)
  const copyable = channels.filter(c => c.scope === 'local' && !c.sideOf && !c.archivedAt).slice(0, 5)
  const fromFolder = async () => {
    setNewMenu(false)
    const paths = await pickFolders()
    if (paths?.length) setDialog({ kind: 'channel', teamId: null, initial: { folders: paths } })
  }
  const offlineTip =
    connection === 'offline'
      ? syncedAt
        ? tr('team.offlineSynced', { time: formatSyncTime(syncedAt) })
        : tr('team.offline')
      : null

  const menuActions = (team: TeamInfo): MenuAction[] => [
    {
      label: tr('team.menu.settings'),
      icon: Settings,
      run: () => setDialog({ kind: 'settings', teamId: team.id, tab: 'members' }),
    },
    ...(canManageTeam(team.role)
      ? [
          {
            label: tr('team.menu.invite'),
            icon: UserPlus,
            run: () => setDialog({ kind: 'settings', teamId: team.id, tab: 'members', focusInvite: true }),
          },
          {
            label: tr('team.menu.delete'),
            icon: Trash2,
            danger: true,
            separator: true,
            run: () => setDialog({ kind: 'settings', teamId: team.id, tab: 'settings' }),
          },
        ]
      : [
          {
            label: tr('team.menu.leave'),
            icon: LogOut,
            danger: true,
            separator: true,
            run: () => setDialog({ kind: 'leave', team }),
          },
        ]),
  ]

  // 频道的右键菜单：和成员栏「⋯」里的一样（归档的只能恢复、删除）
  const channelMenuActions = (c: Channel): MenuAction[] => {
    const archive = (on: boolean) =>
      void channelActions
        .updateChannel(c.id, { archived: on })
        .catch((e: unknown) =>
          toast(tr('channels.task.actionFailed', { error: translateMessage((e as Error).message) })),
        )
    if (c.scope === 'team') {
      const team = teams.find(t => t.id === c.teamId)
      const remove = {
        label: tr('channels.channel.delete'),
        icon: Trash2,
        danger: true,
        separator: true,
        run: () => setDialog({ kind: 'deleteChannel', channel: c }),
      }
      // 归档了只读：只能恢复、删除（谁能归档由云端判：建立人和所有者）
      if (c.archivedAt)
        return [{ label: tr('channels.channel.restore'), icon: ArchiveRestore, run: () => archive(false) }, remove]
      return [
        { label: tr('channels.channel.edit'), icon: Pencil, run: () => setDialog({ kind: 'editChannel', channel: c }) },
        ...(hasThreads(c) && canDispatch(team?.role)
          ? [{ label: tr('channels.channel.archive'), icon: Archive, run: () => archive(true) }]
          : []),
        ...(team && canManageTeam(team.role)
          ? [
              {
                label: tr('unify.aud.invite'),
                icon: UserPlus,
                run: () => setDialog({ kind: 'settings', teamId: team.id, tab: 'members' as const, focusInvite: true }),
              },
              {
                label: tr('unify.unshare.action'),
                icon: ArrowLeftRight,
                run: () => setDialog({ kind: 'unshare', channel: c }),
              },
            ]
          : []),
        remove,
      ]
    }
    return [
      ...(c.archivedAt
        ? [{ label: tr('channels.channel.restore'), icon: ArchiveRestore, run: () => archive(false) }]
        : [
            {
              label: tr('channels.detail.open'),
              icon: Pencil,
              // 本机频道的设置都在详情栏里（docs/ui/channel-workspace.md §3）
              run: () => {
                onSelect(c.id)
                channelActions.requestDetails()
              },
            },
            {
              label: tr('channels.channel.savePreset'),
              icon: BookmarkPlus,
              run: () => setDialog({ kind: 'savePreset', channel: c }),
            },
            ...(teamUi
              ? [{ label: tr('unify.aud.invite'), icon: UserPlus, run: () => setDialog({ kind: 'share', channel: c }) }]
              : []),
            { label: tr('channels.channel.archive'), icon: Archive, run: () => archive(true) },
          ]),
      {
        label: tr('channels.channel.delete'),
        icon: Trash2,
        danger: true,
        separator: true,
        run: () => setDialog({ kind: 'deleteChannel', channel: c }),
      },
    ]
  }

  return (
    <nav
      aria-label={tr('channels.list')}
      data-channel-panel=""
      className="flex w-[260px] shrink-0 flex-col border-r border-line bg-surface @max-[700px]:w-[220px]"
    >
      <div className="shrink-0 px-3 pt-3 pb-2">
        <label className="flex h-8 items-center gap-2 rounded-lg border border-transparent bg-surface px-2.5 text-fg-muted focus-within:border-accent focus-within:bg-surface">
          <Search size={14} strokeWidth={1.5} className="shrink-0" />
          <input
            type="search"
            value={query}
            onChange={e => setQuery(e.target.value)}
            aria-label={tr('channels.search')}
            placeholder={tr('channels.search')}
            className="min-w-0 flex-1 bg-transparent text-list text-fg outline-none placeholder:text-fg-faint"
          />
        </label>
        <NeedsEntry />
        <DoingEntry />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2 [scrollbar-width:thin]">
        {teamUi && invites.map(invite => <InviteCard key={invite.id} invite={invite} />)}
        {sections.map(section => {
          const team = section.team
          const archived = section.id === ARCHIVED_SECTION
          const isCollapsed =
            !searching && (archived ? !collapsed.includes(ARCHIVED_OPEN) : collapsed.includes(section.id))
          // 「已归档」收起时，正在看的那个归档频道还留一行
          const rows = !isCollapsed
            ? section.channels
            : archived
              ? section.channels.filter(c => c.id === selectedId)
              : []
          return (
            <section key={section.id} className="flex shrink-0 flex-col" data-channel-section={section.id}>
              <SectionHeader
                title={
                  team
                    ? team.name
                    : archived
                      ? tr('channels.archived.section', { count: section.channels.length })
                      : tr('team.section.local')
                }
                icon={team ? Users : archived ? undefined : Lock}
                collapsed={isCollapsed}
                onToggle={() => toggleCollapse(archived ? ARCHIVED_OPEN : section.id)}
                team={team}
                names={names}
                selfId={team ? selfInTeam(team) : (self?.id ?? null)}
                offlineTip={team ? offlineTip : null}
                onMenu={rect => team && setMenu({ x: rect.right - 180, y: rect.bottom + 4, team })}
                onAdd={
                  archived
                    ? null
                    : !team
                      ? createLocal
                      : canCreateChannel(team.role)
                        ? () => setDialog({ kind: 'channel', teamId: team.id })
                        : null
                }
              />
              {(!isCollapsed || rows.length > 0) && (
                <div className="flex flex-col gap-px">
                  {section.channels.length === 0 && searching && (
                    <SidebarEmpty>{tr('channels.searchEmpty')}</SidebarEmpty>
                  )}
                  {section.channels.length === 0 && !searching && team && (
                    <SidebarEmpty>{tr('team.section.empty')}</SidebarEmpty>
                  )}
                  {rows.map(c => (
                    <ChannelRow
                      key={c.id}
                      channel={c}
                      members={members.filter(m => c.memberIds.includes(m.id))}
                      selected={c.id === selectedId}
                      onSelect={() => onSelect(c.id)}
                      onMenu={channelsLive ? (x, y) => setChannelMenu({ x, y, channel: c }) : undefined}
                    />
                  ))}
                </div>
              )}
            </section>
          )
        })}
        {sections.length === 0 && <SidebarEmpty>{tr('channels.searchEmpty')}</SidebarEmpty>}
        {!searching && (
          <MemberList
            collapsed={collapsed.includes(MEMBERS_SECTION)}
            onToggle={() => toggleCollapse(MEMBERS_SECTION)}
            onNew={channelsLive ? () => setNewAgent(true) : null}
          />
        )}
        {!searching && onOpenSession && channels.some(c => c.id === selectedId && c.scope === 'local') && (
          <FlowSessions channelId={selectedId} onOpenSession={onOpenSession} />
        )}
        {searching && <MessageHits query={query} channels={channels} names={names} />}
        {!searching && teamUi && connection === 'signed-out' && (
          <div className="mt-2 flex flex-col items-start gap-2 rounded-lg px-2.5 py-2 text-meta text-fg-faint">
            <p>{tr('team.signedOut')}</p>
            <Button
              className="h-7 px-2.5 text-meta"
              disabled={account.status === 'signing-in'}
              onClick={() => void account.login()}
            >
              {tr('team.signIn')}
            </Button>
          </div>
        )}
      </div>
      <div className="flex shrink-0 gap-1 border-t border-line-subtle p-2">
        {/* 拆分按钮：左边直接新建空白频道，右边 ⌄ 是别的建法 */}
        <div className="flex h-8 min-w-0 flex-1 overflow-hidden rounded-md border border-line bg-surface">
          <button
            type="button"
            data-new-channel-button=""
            onClick={createLocal}
            className="flex min-w-0 flex-1 items-center gap-2 px-2.5 text-list text-fg-secondary hover:bg-hover"
          >
            <Plus size={14} strokeWidth={1.5} className="shrink-0 text-fg-muted" />
            <span className="truncate">{tr('channels.new')}</span>
            <span className="ml-auto shrink-0 font-mono text-label text-fg-faint">Ctrl N</span>
          </button>
          <button
            ref={newMenuRef}
            type="button"
            aria-label={tr('channels.create.more')}
            aria-haspopup="menu"
            aria-expanded={newMenu}
            onClick={() => setNewMenu(v => !v)}
            className="grid w-7 shrink-0 place-items-center border-l border-line text-fg-muted hover:bg-hover"
          >
            <ChevronDown size={13} />
          </button>
        </div>
        <Popover
          open={newMenu}
          onClose={() => setNewMenu(false)}
          anchor={newMenuRef}
          side="top"
          align="start"
          className="w-[280px]"
          role="menu"
        >
          <NewMenuItem
            icon={Hash}
            title={tr('channels.create.blank')}
            sub={tr('channels.create.blankHint')}
            onClick={() => {
              setNewMenu(false)
              createLocal()
            }}
          />
          <NewMenuItem
            icon={FolderOpen}
            title={tr('channels.create.fromFolder')}
            sub={tr('channels.create.fromFolderHint')}
            onClick={() => void fromFolder()}
          />
          {copyable.length > 0 && (
            <>
              <div className="my-1 border-t border-line-subtle" />
              <div className="px-2 pt-1 pb-0.5 text-label font-medium text-fg-faint">
                {tr('channels.create.copyGroup')}
              </div>
              {copyable.map(c => (
                <NewMenuItem
                  key={c.id}
                  icon={Copy}
                  title={`#${c.name}`}
                  onClick={() => {
                    setNewMenu(false)
                    setDialog({ kind: 'channel', teamId: null, initial: { copyFrom: c.id } })
                  }}
                />
              ))}
            </>
          )}
          {presets.items.length > 0 && (
            <>
              <div className="my-1 border-t border-line-subtle" />
              <div className="px-2 pt-1 pb-0.5 text-label font-medium text-fg-faint">
                {tr('channels.create.tplGroup')}
              </div>
              {presets.items.map(p => (
                <NewMenuItem
                  key={p.id}
                  icon={Sparkles}
                  title={p.name}
                  sub={p.members?.map(m => m.config.name).join(tr('channels.composer.nameSep'))}
                  onClick={() => {
                    setNewMenu(false)
                    setDialog({ kind: 'channel', teamId: null, initial: { presetId: p.id } })
                  }}
                />
              ))}
            </>
          )}
        </Popover>
      </div>
      {newAgent && (
        <AgentDialog
          channel={null}
          editing={null}
          others={[]}
          onClose={() => setNewAgent(false)}
          onCreated={id => channelActions.openMember(id)}
        />
      )}
      {menu && (
        <ActionMenu
          x={menu.x}
          y={menu.y}
          label={tr('team.menu', { name: menu.team.name })}
          actions={menuActions(menu.team)}
          onClose={() => setMenu(null)}
        />
      )}
      {channelMenu && (
        <ActionMenu
          x={channelMenu.x}
          y={channelMenu.y}
          label={tr('channels.members.channelMenu')}
          actions={channelMenuActions(channelMenu.channel)}
          onClose={() => setChannelMenu(null)}
        />
      )}
      {dialog?.kind === 'channel' && (
        <NewChannelDialog
          agents={agents}
          teamId={dialog.teamId}
          initial={dialog.initial}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'savePreset' && <SavePresetDialog channel={dialog.channel} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'share' && (
        <ShareChannelDialog
          channel={dialog.channel}
          agents={members.filter(
            (m): m is AgentMember => m.kind === 'agent' && dialog.channel.memberIds.includes(m.id),
          )}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'unshare' && <UnshareChannelDialog channel={dialog.channel} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'editChannel' && (
        <ChannelDialog channel={dialog.channel} agents={[]} onClose={() => setDialog(null)} />
      )}
      {dialog?.kind === 'deleteChannel' && (
        <ConfirmDialog
          danger
          title={tr('channels.channel.deleteTitle', { name: dialog.channel.name })}
          description={tr('channels.channel.deleteBody')}
          confirmLabel={tr('channels.channel.deleteConfirm')}
          cancelLabel={tr('channels.dialog.cancel')}
          busy={busy}
          onConfirm={() => {
            setBusy(true)
            channelActions
              .deleteChannel(dialog.channel.id)
              .then(
                () => setDialog(null),
                (e: unknown) =>
                  toast(tr('channels.task.actionFailed', { error: translateMessage((e as Error).message) })),
              )
              .finally(() => setBusy(false))
          }}
          onCancel={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'settings' && (
        <TeamSettingsDialog
          teamId={dialog.teamId}
          tab={dialog.tab}
          focusInvite={dialog.focusInvite}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'leave' && (
        <ConfirmDialog
          danger
          title={tr('team.leave.title', { name: dialog.team.name })}
          description={tr('team.leave.body')}
          confirmLabel={tr('team.leave.confirm')}
          cancelLabel={tr('channels.dialog.cancel')}
          busy={busy}
          onConfirm={() => {
            const team = dialog.team
            setBusy(true)
            channelActions
              .removeTeamMember(team.id, selfInTeam(team) ?? '')
              .then(
                () => setDialog(null),
                e => toast(tr('channels.task.actionFailed', { error: translateMessage((e as Error).message) })),
              )
              .finally(() => setBusy(false))
          }}
          onCancel={() => setDialog(null)}
        />
      )}
    </nav>
  )
}

function NewMenuItem({
  icon: Icon,
  title,
  sub,
  onClick,
}: {
  icon: LucideIcon
  title: string
  sub?: string
  onClick: () => void
}) {
  return (
    <button
      type="button"
      role="menuitem"
      data-menu-item=""
      onClick={onClick}
      className="flex w-full min-w-0 items-start gap-2.5 rounded-md px-2 py-1.5 text-left hover:bg-hover"
    >
      <Icon size={14} strokeWidth={1.5} className="mt-0.5 shrink-0 text-fg-muted" />
      <span className="flex min-w-0 flex-col">
        <span className="truncate text-ui text-fg">{title}</span>
        {sub && <span className="truncate text-meta text-fg-muted">{sub}</span>}
      </span>
    </button>
  )
}
