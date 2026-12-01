// 新建频道（docs/ui/channel-workspace.md §2）：照 Linear 新建 issue 的小弹窗——大号名字、一段约定、一行属性胶囊
// （文件夹 / 成员 / 牵头），左上是「谁能看到」，右上是模板。提醒、打回上限这些不在这里问，建好后在频道详情里改
import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import {
  BookOpen,
  Check,
  ChevronDown,
  Copy,
  Crown,
  Folder,
  FolderPlus,
  Hash,
  Lock,
  Plus,
  Search,
  Settings2,
  Sparkles,
  Star,
  Users,
  X,
} from 'lucide-react'
import { useI18n } from '@/i18n/I18nProvider'
import { tr, translateMessage } from '../../i18n/core'
import { cn, Popover, useToast } from '@/ui'
import { DiscardBar } from '@/ui/DiscardBar'
import { useAccount } from '@/features/account'
import { useEngineState } from '@/features/engine'
import { pickFolders } from '@/features/engine/store'
import type { AgentMember } from '@/data/types'
import type { ChannelFolder } from '../../../../shared/types/channels'
import { folderName, FOLDERS_MAX, samePath } from '../../../../shared/channels/workspace'
import { MemberAvatar } from './ChannelMessage'
import { channelActions, useChannels } from './store'
import { matchAgents } from './model'
import { canCreateChannel } from './teamModel'
import { ManagePresetsDialog } from './ChannelPresets'
import { AgentDialog } from './ChannelDialogs'
import {
  COPY_SOURCE,
  createFromForm,
  formFromPreset,
  presetFromChannel,
  usePresets,
  type PresetForm,
  type PresetSource,
} from './presets'

/** 「照着已有频道」带过来的部分：不带默认项目（文件夹单独带） */
const COPY_PARTS = ['members', 'dispatch', 'notes', 'alerts'] as const
const AUD_ME = 'me'
const AUD_NEW = 'new'

/** 新建频道时可以选的文件夹：已有项目的主文件夹和附加文件夹 */
function useRecentFolders(): { path: string; name: string; projectId: string }[] {
  const projects = useEngineState(s => s.projects)
  return useMemo(() => {
    const out: { path: string; name: string; projectId: string }[] = []
    for (const p of projects) {
      if (!out.some(x => samePath(x.path, p.path))) out.push({ path: p.path, name: p.name, projectId: p.id })
      for (const f of p.folders ?? [])
        if (!out.some(x => samePath(x.path, f.path)))
          out.push({ path: f.path, name: folderName(f.path), projectId: p.id })
    }
    return out
  }, [projects])
}

/** 弹窗外壳：遮罩、Esc、点背景；有改动时先问一句 */
function Shell({
  children,
  dirty,
  busy,
  onClose,
  label,
}: {
  children: ReactNode
  dirty: boolean
  busy: boolean
  onClose: () => void
  label: string
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [asking, setAsking] = useState(false)
  const state = useRef({ dirty, busy, asking, onClose })
  state.current = { dirty, busy, asking, onClose }
  const request = () => {
    const s = state.current
    if (s.busy) return
    if (s.dirty && !s.asking) setAsking(true)
    else s.onClose()
  }
  const requestRef = useRef(request)
  requestRef.current = request
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing || e.defaultPrevented) return
      // 胶囊的菜单开着时 Esc 只关菜单
      if (document.querySelector('[data-popover]')) return
      e.preventDefault()
      if (state.current.asking) setAsking(false)
      else requestRef.current()
    }
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('keydown', key)
      if (previous?.isConnected) previous.focus({ preventScroll: true })
    }
  }, [])
  return createPortal(
    <div
      className="fixed inset-0 z-[80] flex items-start justify-center bg-scrim p-4 pt-[12vh]"
      onMouseDown={e => {
        if (e.target === e.currentTarget) request()
      }}
    >
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        data-new-channel=""
        className="pop-in flex max-h-full w-full max-w-[640px] flex-col rounded-xl border border-line-card bg-popover text-fg shadow-popover outline-none"
      >
        {children}
        {asking && (
          <div className="px-5 pb-4">
            <DiscardBar onKeep={() => setAsking(false)} onDiscard={onClose} />
          </div>
        )}
      </div>
    </div>,
    document.body,
  )
}

/** 一个属性胶囊和它的菜单 */
function Prop({
  icon,
  label,
  empty,
  disabled,
  title,
  open,
  onOpen,
  onClose,
  children,
  width = 'w-[360px]',
  name,
}: {
  icon: ReactNode
  label: ReactNode
  empty: boolean
  disabled?: boolean
  title?: string
  open: boolean
  onOpen: () => void
  onClose: () => void
  children: ReactNode
  width?: string
  name: string
}) {
  const ref = useRef<HTMLButtonElement>(null)
  return (
    <>
      <button
        ref={ref}
        type="button"
        data-prop={name}
        disabled={disabled}
        title={title}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => (open ? onClose() : onOpen())}
        className={cn(
          'press flex h-7 max-w-[280px] min-w-0 items-center gap-1.5 rounded-md border px-2.5 text-list text-fg-secondary',
          empty ? 'border-dashed border-line text-fg-muted' : 'border-line bg-surface',
          disabled ? 'cursor-default text-fg-faint' : 'hover:border-line-strong hover:bg-hover',
        )}
      >
        {icon}
        <span className="flex min-w-0 items-center gap-1 truncate">{label}</span>
      </button>
      <Popover
        open={open}
        onClose={onClose}
        anchor={ref}
        className={cn(width, 'max-h-[420px] overflow-y-auto overscroll-contain [scrollbar-width:thin]')}
        role="menu"
        layer="dialog"
      >
        {children}
      </Popover>
    </>
  )
}

function MenuSearch({
  value,
  onChange,
  placeholder,
}: {
  value: string
  onChange: (v: string) => void
  placeholder: string
}) {
  return (
    <div className="sticky -top-1 z-10 -mx-1 -mt-1 mb-1 flex items-center gap-1.5 border-b border-line-subtle bg-popover px-3 pt-2 pb-2 text-fg-faint">
      <Search size={13} className="shrink-0" />
      <input
        autoFocus
        value={value}
        onChange={e => onChange(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter') e.preventDefault()
        }}
        placeholder={placeholder}
        spellCheck={false}
        className="min-w-0 flex-1 bg-transparent text-ui text-fg outline-none placeholder:text-fg-faint"
      />
    </div>
  )
}

function MenuGroup({ children }: { children: ReactNode }) {
  return <div className="px-2 pt-1.5 pb-0.5 text-label font-medium text-fg-faint">{children}</div>
}

function MenuRow({
  icon,
  title,
  sub,
  checked,
  onClick,
  disabled,
  after,
}: {
  icon: ReactNode
  title: ReactNode
  sub?: ReactNode
  checked?: boolean
  onClick?: () => void
  disabled?: boolean
  after?: ReactNode
}) {
  return (
    <div
      role="menuitemcheckbox"
      aria-checked={!!checked}
      aria-disabled={disabled}
      tabIndex={disabled ? -1 : 0}
      data-menu-item=""
      onClick={disabled ? undefined : onClick}
      onKeyDown={e => {
        if (!disabled && (e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) {
          e.preventDefault()
          onClick?.()
        }
      }}
      className={cn(
        'flex min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-ui outline-none',
        disabled ? 'cursor-default text-fg-faint' : 'cursor-pointer hover:bg-hover focus-visible:bg-hover',
      )}
    >
      <span className="flex w-4 shrink-0 justify-center text-accent-fg">{checked && <Check size={13} />}</span>
      <span className="flex shrink-0 items-center text-fg-muted">{icon}</span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate">{title}</span>
        {sub && <span className="truncate text-meta text-fg-muted">{sub}</span>}
      </span>
      {after}
    </div>
  )
}

type Menu = 'aud' | 'tpl' | 'folders' | 'members' | 'lead' | null

export function NewChannelDialog({
  agents,
  teamId,
  initial,
  onClose,
}: {
  /** 可以一起加进来的已有 AI 成员 */
  agents: readonly AgentMember[]
  /** 从团队分段的 ＋ 打开：「谁能看到」预选这个团队 */
  teamId?: string | null
  /** 从入口菜单打开时预先选好的：模板 / 照着哪个频道 / 文件夹 */
  initial?: { presetId?: string; copyFrom?: string; folders?: string[] } | null
  onClose: () => void
}) {
  useI18n()
  const toast = useToast()
  const account = useAccount()
  const presets = usePresets()
  const recent = useRecentFolders()
  const projects = useEngineState(s => s.projects)
  const currentProject = useEngineState(s => s.currentProjectId)
  const teams = useChannels(s => s.teams)
  const connection = useChannels(s => s.teamsConnection)
  const copyable = useChannels(s => s.channels).filter(c => c.scope === 'local' && !c.sideOf && !c.archivedAt)
  const leadable = useMemo(() => new Set(agents.filter(a => a.machineId === 'local').map(a => a.id)), [agents])

  const startFolders = (): ChannelFolder[] => {
    if (initial?.folders?.length) return initial.folders.map(path => ({ path }))
    const p = projects.find(x => x.id === currentProject)
    return p ? [{ path: p.path }] : []
  }
  const sourceOf = (presetId?: string | null, copyFrom?: string | null): PresetSource | null => {
    const c = copyFrom ? copyable.find(x => x.id === copyFrom) : undefined
    if (c)
      return {
        id: COPY_SOURCE,
        name: `#${c.name}`,
        preset: presetFromChannel(c, agents, { id: COPY_SOURCE, name: c.name, updatedAt: 0 }, COPY_PARTS),
      }
    const p = presets.items.find(x => x.id === presetId)
    return p ? { id: p.id, name: p.name, preset: p } : null
  }
  const [source, setSource] = useState<PresetSource | null>(() =>
    sourceOf(initial?.presetId ?? (initial?.copyFrom ? null : presets.defaultId), initial?.copyFrom),
  )
  const [form, setForm] = useState<PresetForm>(() => formFromPreset(source?.preset ?? null, agents))
  const [aud, setAud] = useState<string>(teamId ?? AUD_ME)
  const [teamName, setTeamName] = useState('')
  const [topic, setTopic] = useState('')
  const [name, setName] = useState('')
  const [folders, setFolders] = useState<ChannelFolder[]>(() => {
    // 照着频道建：带上它的工作区
    const c = initial?.copyFrom ? copyable.find(x => x.id === initial.copyFrom) : undefined
    if (c?.folders?.length) return c.folders.map(f => ({ ...f }))
    const p = source?.preset.projectId ? projects.find(x => x.id === source.preset.projectId) : undefined
    return p ? [{ path: p.path }] : startFolders()
  })
  const [members, setMembers] = useState<string[]>(form.members)
  const [lead, setLead] = useState<string | null>(form.lead || null)
  const [openAfter, setOpenAfter] = useState(true)
  const [menu, setMenu] = useState<Menu>(null)
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [managing, setManaging] = useState(false)
  // 新增成员：建好后顺手选上（新成员要等主进程推回状态才出现在列表里）
  const [creatingAgent, setCreatingAgent] = useState(false)
  const nameRef = useRef<HTMLInputElement>(null)
  const audRef = useRef<HTMLButtonElement>(null)
  const tplRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    nameRef.current?.focus()
  }, [])

  const inTeam = aud !== AUD_ME
  const picked = agents.filter(a => members.includes(a.id))
  const team = teams.find(t => t.id === aud)
  const teamMissing = aud === AUD_NEW && !teamName.trim()
  const offline = connection === 'offline' || connection === 'connecting'
  const dirty = !!name.trim() || !!topic.trim() || !!teamName.trim()

  const open = (m: Menu) => {
    setQuery('')
    setMenu(m)
  }
  const close = () => setMenu(null)

  const applySource = (next: PresetSource | null, copyFolders?: ChannelFolder[]) => {
    const values = formFromPreset(next?.preset ?? null, agents)
    setSource(next)
    setForm(values)
    setMembers(values.members)
    setLead(values.lead || null)
    if (copyFolders?.length) setFolders(copyFolders.map(f => ({ ...f })))
    else {
      const p = next?.preset.projectId ? projects.find(x => x.id === next.preset.projectId) : undefined
      if (p) setFolders([{ path: p.path }])
    }
    close()
  }

  // ---- 文件夹 ----
  const toggleFolder = (path: string) =>
    setFolders(list =>
      list.some(f => samePath(f.path, path))
        ? list.filter(f => !samePath(f.path, path))
        : list.length >= FOLDERS_MAX
          ? list
          : [...list, { path }],
    )
  const setMain = (path: string) =>
    setFolders(list => {
      const f = list.find(x => samePath(x.path, path))
      return f ? [{ ...f, readOnly: false }, ...list.filter(x => x !== f)] : list
    })
  const toggleReadOnly = (path: string) =>
    setFolders(list => {
      const next = list.map(f => (samePath(f.path, path) ? { ...f, readOnly: !f.readOnly } : f))
      // 主目录不能只读：换一个能改的当主目录
      if (next[0]?.readOnly) {
        const rw = next.findIndex(f => !f.readOnly)
        if (rw > 0) return [next[rw], ...next.filter((_, i) => i !== rw)]
      }
      return next
    })
  const browse = async () => {
    close()
    const paths = await pickFolders()
    if (paths?.length)
      setFolders(list => {
        const next = [...list]
        for (const p of paths)
          if (!next.some(f => samePath(f.path, p)) && next.length < FOLDERS_MAX) next.push({ path: p })
        return next
      })
  }

  // ---- 成员 ----
  const toggleMember = (id: string) =>
    setMembers(list => {
      if (list.includes(id)) {
        if (lead === id) setLead(null)
        return list.filter(x => x !== id)
      }
      return [...list, id]
    })

  const submit = () => {
    if (!name.trim() || teamMissing || busy) return
    setBusy(true)
    setError(null)
    // 主目录对上某个项目时记成默认项目：添加 AI 成员时预选它
    const mainProject = folders[0] ? projects.find(p => samePath(p.path, folders[0].path))?.id : undefined
    const done = inTeam
      ? (aud === AUD_NEW
          ? channelActions.createTeam(teamName).then(id => {
              setAud(id)
              return id
            })
          : Promise.resolve(aud)
        ).then(id => channelActions.createChannel({ name, teamId: id, topic: topic.trim() || null }))
      : createFromForm(
          channelActions,
          { name, topic: topic.trim() || null, projectId: mainProject ?? null, folders },
          { ...form, members, lead: lead && members.includes(lead) && leadable.has(lead) ? lead : '' },
        ).then(({ failed }) => {
          for (const e of failed)
            toast(tr('channels.dialog.notesFailed', { error: translateMessage((e as Error).message) }))
        })
    done.then(
      () => {
        if (openAfter && !inTeam) channelActions.requestDetails()
        onClose()
      },
      e => {
        setError(translateMessage((e as Error).message ?? String(e)))
        setBusy(false)
      },
    )
  }

  if (managing) return <ManagePresetsDialog onClose={() => setManaging(false)} />
  if (creatingAgent)
    return (
      <AgentDialog
        channel={null}
        editing={null}
        others={[]}
        onClose={() => setCreatingAgent(false)}
        onCreated={id => setMembers(list => (list.includes(id) ? list : [...list, id]))}
      />
    )

  const audLabel =
    aud === AUD_ME ? tr('unify.aud.me') : aud === AUD_NEW ? tr('unify.aud.newTeam') : (team?.name ?? tr('unify.aud.me'))
  const sourceLabel = source
    ? source.id === COPY_SOURCE
      ? tr('channels.create.copyOf', { name: source.name })
      : tr('channels.create.tplOf', { name: source.name })
    : tr('channels.create.tpl')

  return (
    <Shell dirty={dirty} busy={busy} onClose={onClose} label={tr('channels.dialog.newTitle')}>
      <div
        onKeyDown={e => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault()
            submit()
          }
        }}
        className="flex min-h-0 flex-col"
      >
        {/* 顶行：谁能看到 › 新建频道 ……… 模板 ✕ */}
        <div className="flex items-center gap-1.5 pt-3 pr-3 pl-4 text-list text-fg-muted">
          {connection !== 'unavailable' && (
            <>
              <button
                ref={audRef}
                type="button"
                data-new-channel-audience=""
                aria-haspopup="menu"
                aria-expanded={menu === 'aud'}
                onClick={() => (menu === 'aud' ? close() : open('aud'))}
                className="press flex h-6 items-center gap-1.5 rounded-md border border-line px-2 font-medium text-fg-secondary hover:bg-hover"
              >
                {inTeam ? <Users size={12} /> : <Lock size={12} />}
                <span className="max-w-[180px] truncate">{audLabel}</span>
                <ChevronDown size={12} />
              </button>
              <span className="text-fg-faint">›</span>
            </>
          )}
          <span>{tr('channels.dialog.newTitle')}</span>
          <span className="flex-1" />
          {!inTeam && (
            <button
              ref={tplRef}
              type="button"
              data-new-channel-template=""
              aria-haspopup="menu"
              aria-expanded={menu === 'tpl'}
              onClick={() => (menu === 'tpl' ? close() : open('tpl'))}
              className={cn(
                'press flex h-6 max-w-[220px] items-center gap-1.5 rounded-md px-2',
                source ? 'bg-accent-soft text-accent-fg' : 'hover:bg-hover hover:text-fg',
              )}
            >
              <Sparkles size={12} className="shrink-0" />
              <span className="truncate">{sourceLabel}</span>
            </button>
          )}
          <button
            type="button"
            aria-label={tr('channels.dialog.cancel')}
            onClick={onClose}
            className="press grid size-7 place-items-center rounded-md text-fg-muted hover:bg-hover hover:text-fg"
          >
            <X size={15} />
          </button>
        </div>

        {/* 名字和描述 */}
        <div className="flex min-h-0 flex-col overflow-y-auto px-5 pt-3 [scrollbar-width:thin]">
          <div className="flex items-center gap-1.5">
            <Hash size={20} className="shrink-0 text-fg-faint" />
            <input
              ref={nameRef}
              value={name}
              maxLength={40}
              data-new-channel-name=""
              aria-label={tr('channels.dialog.name')}
              placeholder={tr('channels.create.namePlaceholder')}
              onChange={e => setName(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  submit()
                }
              }}
              className="min-w-0 flex-1 bg-transparent py-0.5 text-[20px] leading-tight font-semibold text-fg outline-none placeholder:font-medium placeholder:text-fg-faint"
            />
          </div>
          {/* 描述存成频道主题：频道顶栏名字旁边那一句 */}
          <input
            value={topic}
            maxLength={200}
            data-new-channel-topic=""
            aria-label={tr('channels.create.topicPlaceholder')}
            placeholder={tr('channels.create.topicPlaceholder')}
            onChange={e => setTopic(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                submit()
              }
            }}
            className="mt-1.5 ml-[26px] bg-transparent text-prose text-fg-secondary outline-none placeholder:text-fg-faint"
          />
          {aud === AUD_NEW && (
            <input
              value={teamName}
              maxLength={40}
              data-audience-team-name=""
              placeholder={tr('channels.create.teamName')}
              onChange={e => setTeamName(e.target.value)}
              className="mt-2 ml-[26px] h-8 rounded-md border border-line bg-surface px-2.5 text-ui outline-none focus:border-accent-line"
            />
          )}
          {inTeam && <p className="mt-2 ml-[26px] text-list text-fg-muted">{tr('unify.aud.teamNote')}</p>}
        </div>

        {/* 属性胶囊 */}
        {!inTeam && (
          <>
            <div className="flex flex-wrap gap-1.5 px-5 pt-4 pb-4">
              <Prop
                name="folders"
                open={menu === 'folders'}
                onOpen={() => open('folders')}
                onClose={close}
                empty={!folders.length}
                width="w-[400px]"
                icon={<Folder size={13} className="shrink-0" />}
                label={
                  folders.length ? (
                    <>
                      <span className="truncate">{folderName(folders[0].path)}</span>
                      {folders.length > 1 && <span className="text-fg-faint">+{folders.length - 1}</span>}
                    </>
                  ) : (
                    tr('channels.create.folders')
                  )
                }
              >
                <FolderMenu
                  query={query}
                  onQuery={setQuery}
                  folders={folders}
                  recent={recent}
                  onToggle={toggleFolder}
                  onMain={setMain}
                  onReadOnly={toggleReadOnly}
                  onBrowse={() => void browse()}
                />
              </Prop>
              <Prop
                name="members"
                open={menu === 'members'}
                onOpen={() => open('members')}
                onClose={close}
                empty={!picked.length}
                width="w-[380px]"
                icon={
                  picked.length ? (
                    <span className="flex shrink-0">
                      {picked.slice(0, 3).map((a, i) => (
                        <MemberAvatar
                          key={a.id}
                          member={a}
                          size={16}
                          className={cn('rounded-full ring-2 ring-surface', i > 0 && '-ml-1')}
                        />
                      ))}
                    </span>
                  ) : (
                    <Users size={13} className="shrink-0" />
                  )
                }
                label={
                  picked.length === 0
                    ? tr('channels.create.members')
                    : picked.length <= 2
                      ? picked.map(a => a.name).join(tr('channels.composer.nameSep'))
                      : tr('channels.create.membersN', { n: picked.length })
                }
              >
                <MenuSearch value={query} onChange={setQuery} placeholder={tr('channels.dialog.membersSearch')} />
                {matchAgents(agents, query).map(a => (
                  <MenuRow
                    key={a.id}
                    checked={members.includes(a.id)}
                    onClick={() => toggleMember(a.id)}
                    icon={<MemberAvatar member={a} size={24} />}
                    title={
                      <>
                        <span className="font-medium">{a.name}</span>
                        <span className="ml-1.5 text-meta text-fg-faint">
                          {[a.model, a.project].filter(Boolean).join(' · ')}
                        </span>
                      </>
                    }
                    sub={a.config?.instructions.split(/\r?\n/)[0] || undefined}
                  />
                ))}
                {agents.length > 0 && matchAgents(agents, query).length === 0 && (
                  <p className="px-2 py-2 text-meta text-fg-faint">{tr('channels.dialog.membersNoMatch')}</p>
                )}
                {agents.length > 0 && <div className="my-1 border-t border-line-subtle" />}
                <MenuRow
                  onClick={() => {
                    close()
                    setCreatingAgent(true)
                  }}
                  icon={<Plus size={14} />}
                  title={tr('channels.create.newMember')}
                />
              </Prop>
              <Prop
                name="lead"
                open={menu === 'lead'}
                onOpen={() => open('lead')}
                onClose={close}
                empty={!lead}
                disabled={!picked.length}
                title={picked.length ? undefined : tr('channels.create.leadNeedsMembers')}
                width="w-[320px]"
                icon={<Crown size={13} className="shrink-0" />}
                label={
                  lead && picked.some(a => a.id === lead)
                    ? tr('channels.create.leadOf', { name: picked.find(a => a.id === lead)!.name })
                    : tr('channels.create.lead')
                }
              >
                <MenuGroup>{tr('channels.create.leadHint')}</MenuGroup>
                <MenuRow
                  checked={!lead}
                  onClick={() => {
                    setLead(null)
                    close()
                  }}
                  icon={<span className="grid size-6 place-items-center rounded-md bg-subtle text-fg-faint">—</span>}
                  title={tr('channels.dialog.leadNone')}
                  sub={tr('channels.create.leadNoneHint')}
                />
                {picked.map(a => (
                  <MenuRow
                    key={a.id}
                    checked={lead === a.id}
                    disabled={!leadable.has(a.id)}
                    onClick={() => {
                      setLead(a.id)
                      close()
                    }}
                    icon={<MemberAvatar member={a} size={24} />}
                    title={a.name}
                    sub={
                      leadable.has(a.id)
                        ? a.config?.instructions.split(/\r?\n/)[0] || undefined
                        : tr('channels.create.leadLocalOnly')
                    }
                  />
                ))}
              </Prop>
            </div>
          </>
        )}

        {error && (
          <p role="alert" className="px-5 pb-2 text-meta break-words text-danger">
            {error}
          </p>
        )}
        <div className="flex items-center gap-2 border-t border-line-subtle py-2.5 pr-3.5 pl-5">
          {!inTeam && (
            <label className="flex cursor-pointer items-center gap-1.5 text-list text-fg-muted">
              <input
                type="checkbox"
                checked={openAfter}
                onChange={e => setOpenAfter(e.target.checked)}
                className="accent-[var(--accent)]"
              />
              {tr('channels.create.openAfter')}
            </label>
          )}
          <span className="flex-1" />
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="press h-8 rounded-md px-3 text-ui text-fg-muted hover:bg-hover hover:text-fg disabled:opacity-50"
          >
            {tr('channels.dialog.cancel')}
          </button>
          <button
            type="button"
            data-new-channel-create=""
            disabled={busy || !name.trim() || teamMissing}
            onClick={submit}
            className="press flex h-8 items-center gap-2 rounded-md bg-primary px-3.5 text-ui font-medium text-primary-fg disabled:opacity-50"
          >
            {tr(aud === AUD_NEW ? 'unify.aud.createBoth' : 'channels.create.submit')}
            <span className="font-mono text-label opacity-70">Ctrl ↵</span>
          </button>
        </div>
      </div>

      {/* 谁能看到 */}
      <Popover
        open={menu === 'aud'}
        onClose={close}
        anchor={audRef as RefObject<HTMLElement>}
        className="w-[300px]"
        role="menu"
        layer="dialog"
      >
        <MenuGroup>{tr('unify.aud.title')}</MenuGroup>
        <MenuRow
          checked={aud === AUD_ME}
          onClick={() => {
            setAud(AUD_ME)
            close()
          }}
          icon={<Lock size={14} />}
          title={tr('unify.aud.me')}
          sub={tr('unify.aud.meHint')}
        />
        {connection === 'signed-out' ? (
          <MenuRow
            onClick={() => void account.login()}
            icon={<Users size={14} />}
            title={tr('unify.aud.signIn')}
            sub={tr('unify.aud.signInHint')}
          />
        ) : (
          <>
            {teams
              .filter(t => canCreateChannel(t.role))
              .map(t => (
                <MenuRow
                  key={t.id}
                  checked={aud === t.id}
                  disabled={offline}
                  onClick={() => {
                    setAud(t.id)
                    close()
                  }}
                  icon={<Users size={14} />}
                  title={t.name}
                  sub={offline ? tr('unify.aud.offline') : tr('channels.create.teamPeople', { n: t.members.length })}
                />
              ))}
            <div className="my-1 border-t border-line-subtle" />
            <MenuRow
              checked={aud === AUD_NEW}
              disabled={offline}
              onClick={() => {
                setAud(AUD_NEW)
                close()
              }}
              icon={<Plus size={14} />}
              title={tr('unify.aud.newTeam')}
              sub={tr('unify.aud.newTeamHint')}
            />
          </>
        )}
      </Popover>

      {/* 模板 */}
      <Popover
        open={menu === 'tpl'}
        onClose={close}
        anchor={tplRef as RefObject<HTMLElement>}
        align="end"
        className="w-[300px]"
        role="menu"
        layer="dialog"
      >
        <MenuGroup>{tr('channels.preset.choose')}</MenuGroup>
        <MenuRow
          checked={!source}
          onClick={() => applySource(null)}
          icon={<Hash size={14} />}
          title={tr('channels.preset.blank')}
          sub={tr('channels.preset.blankHint')}
        />
        {presets.items.map(p => (
          <MenuRow
            key={p.id}
            checked={source?.id === p.id}
            onClick={() => applySource({ id: p.id, name: p.name, preset: p })}
            icon={<Sparkles size={14} />}
            title={p.name}
            sub={
              p.members?.length
                ? p.members.map(m => m.config.name).join(tr('channels.composer.nameSep'))
                : tr('channels.create.tplNoMembers')
            }
          />
        ))}
        {copyable.length > 0 && (
          <>
            <div className="my-1 border-t border-line-subtle" />
            <MenuGroup>{tr('channels.create.copyGroup')}</MenuGroup>
            {copyable.slice(0, 8).map(c => (
              <MenuRow
                key={c.id}
                checked={source?.id === COPY_SOURCE && source.name === `#${c.name}`}
                onClick={() =>
                  applySource(
                    {
                      id: COPY_SOURCE,
                      name: `#${c.name}`,
                      preset: presetFromChannel(c, agents, { id: COPY_SOURCE, name: c.name, updatedAt: 0 }, COPY_PARTS),
                    },
                    c.folders,
                  )
                }
                icon={<Copy size={14} />}
                title={`#${c.name}`}
              />
            ))}
          </>
        )}
        <div className="my-1 border-t border-line-subtle" />
        <MenuRow
          onClick={() => {
            close()
            setManaging(true)
          }}
          icon={<Settings2 size={14} />}
          title={tr('channels.create.managePresets')}
        />
      </Popover>
    </Shell>
  )
}

function FolderMenu({
  query,
  onQuery,
  folders,
  recent,
  onToggle,
  onMain,
  onReadOnly,
  onBrowse,
}: {
  query: string
  onQuery: (v: string) => void
  folders: ChannelFolder[]
  recent: { path: string; name: string }[]
  onToggle: (path: string) => void
  onMain: (path: string) => void
  onReadOnly: (path: string) => void
  onBrowse: () => void
}) {
  const q = query.trim().toLowerCase()
  const match = (path: string, name: string) => !q || path.toLowerCase().includes(q) || name.toLowerCase().includes(q)
  const rest = recent.filter(r => !folders.some(f => samePath(f.path, r.path)) && match(r.path, r.name))
  // 搜索框里贴了一个完整路径：直接加
  const typedPath = /^([a-zA-Z]:[\\/]|\/|\\\\)/.test(query.trim()) ? query.trim() : null
  return (
    <>
      <MenuSearch value={query} onChange={onQuery} placeholder={tr('channels.create.folderSearch')} />
      {folders.length > 0 && <MenuGroup>{tr('channels.create.folderPicked')}</MenuGroup>}
      {folders
        .filter(f => match(f.path, folderName(f.path)))
        .map(f => {
          const main = samePath(f.path, folders[0].path)
          return (
            <MenuRow
              key={f.path}
              checked
              onClick={() => onToggle(f.path)}
              icon={f.readOnly ? <BookOpen size={14} /> : <Folder size={14} />}
              title={folderName(f.path)}
              sub={f.path}
              after={
                <span className="flex shrink-0 gap-0.5" onClick={e => e.stopPropagation()}>
                  <button
                    type="button"
                    title={tr(main ? 'channels.ws.mainOn' : 'channels.ws.makeMain')}
                    aria-label={tr(main ? 'channels.ws.mainOn' : 'channels.ws.makeMain')}
                    aria-pressed={main}
                    onClick={() => onMain(f.path)}
                    className={cn(
                      'grid size-6 place-items-center rounded-md hover:bg-selected',
                      main ? 'text-warn' : 'text-fg-faint hover:text-fg',
                    )}
                  >
                    <Star size={13} fill={main ? 'currentColor' : 'none'} />
                  </button>
                  <button
                    type="button"
                    title={tr(f.readOnly ? 'channels.ws.readOnlyOn' : 'channels.ws.makeReadOnly')}
                    aria-label={tr(f.readOnly ? 'channels.ws.readOnlyOn' : 'channels.ws.makeReadOnly')}
                    aria-pressed={!!f.readOnly}
                    onClick={() => onReadOnly(f.path)}
                    className={cn(
                      'grid size-6 place-items-center rounded-md hover:bg-selected',
                      f.readOnly ? 'text-accent-fg' : 'text-fg-faint hover:text-fg',
                    )}
                  >
                    <BookOpen size={13} />
                  </button>
                </span>
              }
            />
          )
        })}
      {typedPath && !folders.some(f => samePath(f.path, typedPath)) && (
        <MenuRow
          onClick={() => {
            onToggle(typedPath)
            onQuery('')
          }}
          icon={<FolderPlus size={14} />}
          title={tr('channels.create.addPath', { path: folderName(typedPath) })}
          sub={typedPath}
        />
      )}
      {rest.length > 0 && <MenuGroup>{tr('channels.create.folderRecent')}</MenuGroup>}
      {rest.map(r => (
        <MenuRow
          key={r.path}
          onClick={() => onToggle(r.path)}
          icon={<Folder size={14} />}
          title={r.name}
          sub={r.path}
        />
      ))}
      <div className="sticky -bottom-1 z-10 -mx-1 -mb-1 border-t border-line-subtle bg-popover px-1 py-1">
        <MenuRow onClick={onBrowse} icon={<FolderPlus size={14} />} title={tr('channels.create.browse')} />
      </div>
    </>
  )
}
