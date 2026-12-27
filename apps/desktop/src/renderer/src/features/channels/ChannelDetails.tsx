// 频道详情栏（docs/ui/channel-workspace.md §3）：照 Slack 频道详情和 Claude Projects 的右侧栏——约定、工作区、成员、配合，
// 每一项点一下原地改；提醒、定时任务、牵头的细项是一行入口，点开再改。只给本机频道用，团队频道还是成员面板
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  Archive,
  ArchiveRestore,
  Bell,
  BookmarkPlus,
  BookOpen,
  ChevronRight,
  Clock,
  Crown,
  Ellipsis,
  Eye,
  Folder,
  MessageSquare,
  Pin,
  Plus,
  Trash2,
  X,
} from 'lucide-react'
import { isChatProject } from '@pixelsky/protocol'
import { useI18n } from '@/i18n/I18nProvider'
import { tr, translateMessage } from '../../i18n/core'
import { Button, cn, EngineIcon, IconButton, Popover, Select, Switch, useToast } from '@/ui'
import { ActionMenu } from '@/ui/ActionMenu'
import { ConfirmDialog } from '@/ui/ConfirmDialog'
import { useEngineState } from '@/features/engine'
import { relativeTime } from '@/features/engine/labels'
import { pickFolders } from '@/features/engine/store'
import type { AgentMember, Channel, ChannelMember } from '@/data/types'
import type { AgentConfig, ChannelFolder, ChannelNotify, ChannelRole } from '../../../../shared/types/channels'
import { DEFAULT_LEAD_AUTO, followsChannel, usesTaskCopies } from '../../../../shared/types/channels'
import { folderName, FOLDERS_MAX, samePath, withMainFolder, workspaceText } from '../../../../shared/channels/workspace'
import {
  DEFAULT_MAX_REJECTS,
  DIGEST_HOUR,
  MAX_REJECTS_RANGE,
  STALLED_MINUTES,
  alertRulesOf,
} from '../../../../shared/channels/alerts'
import { MemberAvatar } from './ChannelMessage'
import { AgentDialog, ScheduleList } from './ChannelDialogs'
import { LinkSessionDialog } from './LinkSessionDialog'
import { AlertRulesEditor } from './AlertRules'
import { LeadAutoEditor } from './LeadAutoEditor'
import { LeadReviewDialog } from './LeadReviewDialog'
import { reviewScope } from '../../../../shared/channels/leadReview'
import { SavePresetDialog } from './ChannelPresets'
import { addableAgents } from './model'
import { useNeeds } from './needs'
import { channelActions, useChannels, type DetailsSection } from './store'

const NOTIFY_OPTIONS = ['all', 'important', 'mute'] as const satisfies readonly ChannelNotify[]

function Block({
  title,
  count,
  action,
  children,
  section,
}: {
  /** 空：不出标题行（最后一组二级入口） */
  title: string
  count?: number
  action?: ReactNode
  children: ReactNode
  section: DetailsSection | 'more'
}) {
  return (
    <section
      data-details-section={section}
      className="mx-2 border-b border-[color-mix(in_srgb,var(--ink)_6%,transparent)] px-2 py-3 last:border-b-0"
    >
      {title && (
        <div className="mb-1.5 flex h-6 items-center gap-1.5">
          <h3 className="text-list font-semibold text-fg">{title}</h3>
          {count !== undefined && <span className="text-meta text-fg-faint">{count}</span>}
          <span className="flex-1" />
          {action}
        </div>
      )}
      {children}
    </section>
  )
}

/** 一行：图标、两行字、右边的 ⋯；点一下展开下面的编辑区 */
function Row({
  icon,
  title,
  badges,
  sub,
  sub2,
  open,
  onToggle,
  children,
  dataId,
}: {
  icon: ReactNode
  title: string
  badges?: ReactNode
  sub?: ReactNode
  sub2?: ReactNode
  open: boolean
  onToggle: () => void
  children?: ReactNode
  dataId?: string
}) {
  return (
    <div data-details-row={dataId}>
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className={cn(
          'group -mx-1.5 flex w-[calc(100%+12px)] min-w-0 items-start gap-2 rounded-md px-1.5 py-1.5 text-left hover:bg-hover',
          open && 'bg-hover',
        )}
      >
        <span className="flex w-5 shrink-0 justify-center pt-0.5 text-fg-muted">{icon}</span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex min-w-0 items-center gap-1.5 text-list font-medium text-fg">
            <span className="truncate">{title}</span>
            {badges}
          </span>
          {sub && <span className="text-meta break-words text-fg-muted">{sub}</span>}
          {sub2 && <span className="truncate text-meta text-fg-faint">{sub2}</span>}
        </span>
        <Ellipsis size={14} className="mt-0.5 shrink-0 text-fg-faint opacity-0 group-hover:opacity-100" />
      </button>
      {open && (
        <div className="mt-1 mb-2 ml-6 flex flex-col gap-2 rounded-md bg-subtle p-2.5 text-meta">{children}</div>
      )}
    </div>
  )
}

function Badge({ tone, children }: { tone: 'gold' | 'blue'; children: ReactNode }) {
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center gap-0.5 rounded px-1 text-label leading-4 font-semibold',
        tone === 'gold' ? 'bg-warn-soft text-warn' : 'bg-accent-soft text-accent-fg',
      )}
    >
      {children}
    </span>
  )
}

/** 失焦时才存的单行输入框（不然每打一个字存一次） */
function LazyInput({
  value,
  onSave,
  placeholder,
  label,
  maxLength,
  className,
}: {
  value: string
  onSave: (v: string) => void
  placeholder?: string
  label: string
  maxLength: number
  className?: string
}) {
  const [draft, setDraft] = useState(value)
  useEffect(() => setDraft(value), [value])
  return (
    <input
      value={draft}
      aria-label={label}
      maxLength={maxLength}
      placeholder={placeholder}
      onChange={e => setDraft(e.target.value)}
      onBlur={() => draft.trim() !== value.trim() && onSave(draft.trim())}
      onKeyDown={e => {
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) (e.target as HTMLInputElement).blur()
        if (e.key === 'Escape') {
          setDraft(value)
          e.stopPropagation()
        }
      }}
      data-own-escape=""
      className={cn(
        'h-7 min-w-0 flex-1 rounded-md border border-line bg-surface px-2 text-meta text-fg outline-none placeholder:text-fg-faint focus:border-accent-line',
        className,
      )}
    />
  )
}

/** 约定：点一下原地编辑，失焦保存（Claude Projects 的 Instructions） */
function NotesEditor({ value, onSave, readOnly }: { value: string; onSave: (v: string) => void; readOnly: boolean }) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(value)
  const ref = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (!editing) setDraft(value)
  }, [value, editing])
  useEffect(() => {
    if (editing) ref.current?.focus()
  }, [editing])
  if (editing)
    return (
      <textarea
        ref={ref}
        value={draft}
        maxLength={2000}
        rows={5}
        data-own-escape=""
        aria-label={tr('channels.detail.notes')}
        onChange={e => setDraft(e.target.value)}
        onBlur={() => {
          setEditing(false)
          if (draft.trim() !== value.trim()) onSave(draft.trim())
        }}
        onKeyDown={e => {
          if (e.key === 'Escape') {
            e.stopPropagation()
            setDraft(value)
            setEditing(false)
          }
        }}
        className="w-full resize-none rounded-lg border border-accent-line bg-surface px-3 py-2 text-list leading-relaxed text-fg outline-none"
      />
    )
  return (
    <button
      type="button"
      disabled={readOnly}
      data-channel-notes=""
      onClick={() => setEditing(true)}
      className={cn(
        'w-full rounded-lg bg-subtle px-3 py-2 text-left text-list leading-relaxed break-words whitespace-pre-wrap',
        value ? 'text-fg-secondary' : 'text-fg-faint',
        !readOnly && 'cursor-text hover:bg-hover',
      )}
    >
      {value || tr('channels.detail.notesEmpty')}
    </button>
  )
}

/** 派活时成员会收到的频道相关的那几段（主进程 dispatchPrompt 里的身份、职责、工作区、约定） */
export function contextPreview(
  channel: Channel,
  member: AgentMember,
  others: readonly AgentMember[],
  dir: string | null,
): string {
  const en = tr('channels.detail.previewLang') === 'en'
  const lines: string[] = []
  lines.push(
    tr(channel.topic ? 'channels.detail.previewChannelTopic' : 'channels.detail.previewChannel', {
      name: channel.name,
      topic: channel.topic ?? '',
    }),
  )
  const role = member.config?.instructions.trim()
  if (role) lines.push(tr('channels.detail.previewRole', { text: role }))
  const duty = channel.roles?.[member.id]?.duty?.trim()
  if (duty) lines.push(tr('channels.detail.previewDuty', { text: duty }))
  const local = member.machineId === 'local'
  const ws = workspaceText(
    channel.folders ?? [],
    dir,
    en,
    local && !member.config?.copyId && !(member.config && usesTaskCopies(member.config)),
  )
  if (ws) lines.push(ws)
  if (channel.notes?.trim()) lines.push(tr('channels.detail.previewNotes', { text: channel.notes.trim() }))
  if (channel.lead)
    lines.push(
      channel.lead === member.id
        ? tr('channels.detail.previewIsLead')
        : tr('channels.detail.previewHasLead', { name: others.find(o => o.id === channel.lead)?.name ?? '' }),
    )
  if (!local && channel.relay && channel.lead !== member.id && others.length)
    lines.push(
      tr('channels.detail.previewRelay', { names: others.map(o => o.name).join(tr('channels.composer.nameSep')) }),
    )
  return lines.join('\n\n')
}

export function ChannelDetails({
  channel,
  members,
  allMembers,
  section,
  onClose,
  onOpenSession,
}: {
  channel: Channel
  members: readonly ChannelMember[]
  allMembers: readonly ChannelMember[]
  /** 打开时要滚到哪一段 */
  section: { n: number; section: DetailsSection | null }
  onClose: () => void
  onOpenSession: (sessionId: string) => void
}) {
  useI18n()
  const toast = useToast()
  const engineProjects = useEngineState(s => s.projects)
  const engineSessions = useEngineState(s => s.sessions)
  const engines = useEngineState(s => s.engines)
  const archived = !!channel.archivedAt
  const agents = members.filter((m): m is AgentMember => m.kind === 'agent')
  const folders = channel.folders ?? []
  const linkedSessions = channel.linkedSessions ?? []
  const roles = channel.roles ?? {}
  const [open, setOpen] = useState<string | null>(null)
  const [dialog, setDialog] = useState<
    | { kind: 'alerts' | 'schedules' | 'lead' | 'review' | 'preview' | 'savePreset' | 'delete' | 'link' }
    | { kind: 'agent'; editing: AgentConfig | null }
    | { kind: 'remove'; member: AgentMember }
    | null
  >(null)
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)
  const [adding, setAdding] = useState(false)
  const [busy, setBusy] = useState(false)
  const addRef = useRef<HTMLButtonElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const policy = useChannels(s => s.leadAutoPolicy)
  // 打开「派活不用我确认」时问一次：以前停在那里的提议一起派出还是留着（用量到上限、聊天派来的另外处理）
  const [askOld, setAskOld] = useState(false)
  const { all: waiting } = useNeeds()
  const oldProposals = askOld
    ? waiting.filter(
        n =>
          n.kind === 'proposal' &&
          n.channelId === channel.id &&
          n.fromId === channel.lead &&
          !n.gone &&
          n.detail !== 'hour' &&
          n.detail !== 'chat',
      )
    : []
  const others = addableAgents(channel, allMembers)

  const failed = (e: unknown) =>
    toast(tr('channels.task.actionFailed', { error: translateMessage((e as Error).message) }))
  const update = (patch: Parameters<typeof channelActions.updateChannel>[1]) =>
    void channelActions.updateChannel(channel.id, patch).catch(failed)
  const saveFolders = (next: ChannelFolder[]) => update({ folders: next })
  const saveRole = (id: string, role: ChannelRole) => update({ roles: { ...roles, [id]: role } })

  // 滚到要看的那一段，闪一下
  useEffect(() => {
    if (!section.section) return
    const el = scroller.current?.querySelector<HTMLElement>(`[data-details-section="${section.section}"]`)
    if (!el) return
    el.scrollIntoView({ block: 'start', behavior: 'smooth' })
    el.animate?.([{ backgroundColor: 'var(--accent-soft)' }, { backgroundColor: 'transparent' }], { duration: 900 })
  }, [section.n, section.section])

  const ownDirOf = (m: AgentMember): string | null =>
    engineProjects.find(p => p.id === m.config?.projectId)?.path ?? null
  // 跟着频道的成员在主目录干活（主目录只读时还在自己的目录），和主进程 workDirOf 一样判断
  const follows = (m: AgentMember): boolean => !!m.config && followsChannel(m.config)
  const dirOf = (m: AgentMember): string | null => {
    const main = folders[0]
    return follows(m) && main && !main.readOnly ? main.path : ownDirOf(m)
  }
  const folderOf = (m: AgentMember): string => {
    const dir = dirOf(m)
    const name = dir ? folderName(dir) : (m.project ?? '')
    if (!name || !m.config || m.config.machineId !== 'local') return name
    return `${name} · ${tr(follows(m) ? 'channels.detail.followDir' : 'channels.detail.pinnedDir')}`
  }

  const addFolders = async () => {
    const paths = await pickFolders()
    if (!paths?.length) return
    const next = [...folders]
    for (const p of paths) if (!next.some(f => samePath(f.path, p)) && next.length < FOLDERS_MAX) next.push({ path: p })
    saveFolders(next)
    setOpen(`f:${next[next.length - 1].path}`)
  }

  const alertsOn = Object.values(alertRulesOf(channel)).filter(Boolean).length
  const leader = agents.find(a => a.id === channel.lead)
  const engineConfig = useEngineState(s => s.config)
  const effectiveReview =
    leader && channel.leadReview ? reviewScope(channel.leadReview, leader.engine, engineConfig) : 'off'
  const reviewRow = leader && !channel.sideOf && (
    <NavRow
      icon={<BookOpen size={14} />}
      title={tr('channels.review.title')}
      value={tr(`channels.review.${effectiveReview}`)}
      disabled={archived}
      onClick={() => setDialog({ kind: 'review' })}
    />
  )

  return (
    <aside
      aria-label={tr('channels.detail.title')}
      data-channel-details=""
      data-channel-panel=""
      className="fade-in flex h-full min-w-0 flex-1 flex-col border-l border-line-subtle"
    >
      <div className="flex h-11 shrink-0 items-center gap-1 pr-2 pl-4">
        <h2 className="min-w-0 flex-1 truncate text-ui font-medium text-fg">{tr('channels.detail.title')}</h2>
        <IconButton
          icon={Ellipsis}
          label={tr('channels.members.channelMenu')}
          size={28}
          iconSize={15}
          onClick={e => {
            const r = e.currentTarget.getBoundingClientRect()
            setMenu({ x: r.right - 180, y: r.bottom + 4 })
          }}
        />
        <IconButton icon={X} label={tr('channels.members.hide')} size={28} iconSize={15} onClick={onClose} />
      </div>
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto pb-6 [scrollbar-width:thin]">
        {/* 频道信息 */}
        <Block section="notes" title={tr('channels.detail.info')}>
          <div className="flex min-w-0 items-center gap-2 text-list text-fg-muted">
            <span className="w-9 shrink-0">{tr('channels.detail.name')}</span>
            {archived ? (
              <span className="truncate text-fg-secondary">{channel.name}</span>
            ) : (
              <LazyInput
                value={channel.name}
                maxLength={40}
                label={tr('channels.detail.name')}
                onSave={v => v && update({ name: v })}
                className="border-transparent bg-transparent hover:border-line"
              />
            )}
          </div>
          <div className="flex min-w-0 items-center gap-2 text-list text-fg-muted">
            <span className="w-9 shrink-0">{tr('channels.detail.topic')}</span>
            {archived ? (
              <span className="truncate text-fg-secondary">{channel.topic}</span>
            ) : (
              <LazyInput
                value={channel.topic ?? ''}
                maxLength={200}
                label={tr('channels.detail.topic')}
                placeholder={tr('channels.detail.topicEmpty')}
                onSave={v => update({ topic: v || null })}
                className="border-transparent bg-transparent hover:border-line"
              />
            )}
          </div>
          <div className="mt-2.5 mb-1 text-meta text-fg-muted">{tr('channels.detail.notes')}</div>
          <NotesEditor value={channel.notes ?? ''} readOnly={archived} onSave={v => update({ notes: v || null })} />
        </Block>

        {/* 工作区 */}
        <Block
          section="folders"
          title={tr('channels.detail.folders')}
          count={folders.length}
          action={
            !archived &&
            folders.length < FOLDERS_MAX && (
              <HeadAction onClick={() => void addFolders()}>{tr('channels.detail.add')}</HeadAction>
            )
          }
        >
          {folders.map((f, i) => {
            const key = `f:${f.path}`
            return (
              <Row
                key={f.path}
                dataId={key}
                open={open === key}
                onToggle={() => setOpen(open === key ? null : key)}
                icon={f.readOnly ? <BookOpen size={14} /> : <Folder size={14} />}
                title={folderName(f.path)}
                badges={
                  <>
                    {i === 0 && <Badge tone="gold">{tr('channels.ws.main')}</Badge>}
                    {f.readOnly && <Badge tone="blue">{tr('channels.ws.readOnly')}</Badge>}
                  </>
                }
                sub={f.note || undefined}
              >
                <span className="font-mono text-label break-all text-fg-faint">{f.path}</span>
                {!archived && (
                  <>
                    <label className="flex items-center gap-2 text-fg-muted">
                      <span className="shrink-0">{tr('channels.detail.use')}</span>
                      <LazyInput
                        value={f.note ?? ''}
                        maxLength={200}
                        label={tr('channels.detail.use')}
                        placeholder={tr('channels.detail.usePlaceholder')}
                        onSave={v => saveFolders(folders.map(x => (x === f ? { ...x, note: v || null } : x)))}
                      />
                    </label>
                    <div className="flex items-center gap-2 text-fg-muted">
                      <span className="shrink-0">{tr('channels.detail.access')}</span>
                      <span className="inline-flex overflow-hidden rounded-md border border-line bg-surface">
                        {[false, true].map(ro => (
                          <button
                            key={String(ro)}
                            type="button"
                            aria-pressed={!!f.readOnly === ro}
                            disabled={i === 0 && ro}
                            title={i === 0 && ro ? tr('channels.detail.mainNotRo') : undefined}
                            onClick={() => saveFolders(folders.map(x => (x === f ? { ...x, readOnly: ro } : x)))}
                            className={cn(
                              'px-2 py-0.5 disabled:opacity-40',
                              !!f.readOnly === ro ? 'bg-fg text-surface' : 'text-fg-muted hover:bg-hover',
                            )}
                          >
                            {tr(ro ? 'channels.ws.readOnly' : 'channels.ws.writable')}
                          </button>
                        ))}
                      </span>
                      <span className="flex-1" />
                      {i === 0 ? (
                        <span className="text-warn">★ {tr('channels.ws.main')}</span>
                      ) : (
                        <button
                          type="button"
                          className="text-accent-fg hover:underline"
                          onClick={() => saveFolders(withMainFolder(folders, f.path))}
                        >
                          {tr('channels.ws.makeMain')}
                        </button>
                      )}
                      <button
                        type="button"
                        className="text-fg-muted hover:text-danger"
                        onClick={() => {
                          setOpen(null)
                          saveFolders(folders.filter(x => x !== f))
                        }}
                      >
                        {tr('channels.detail.remove')}
                      </button>
                    </div>
                  </>
                )}
              </Row>
            )
          })}
        </Block>

        {/* 关联对话 */}
        <Block
          section="linked"
          title={tr('channels.detail.linkedSessions')}
          count={linkedSessions.length}
          action={
            !archived && (
              <HeadAction onClick={() => setDialog({ kind: 'link' })}>{tr('channels.detail.add')}</HeadAction>
            )
          }
        >
          {linkedSessions.length === 0 ? (
            <p className="text-meta text-fg-faint">{tr('channels.detail.linkedEmpty')}</p>
          ) : (
            linkedSessions.map(sid => {
              const key = `s:${sid}`
              const session = engineSessions.find(x => x.record.id === sid)
              const rec = session?.record
              const engineName = rec ? (engines.find(e => e.id === rec.engine)?.name ?? rec.engine) : null
              const projName = rec ? engineProjects.find(p => p.id === rec.projectId)?.name : null
              const boundMember = agents.find(
                m => m.config?.bound && m.config.sharedSessionId === sid && channel.memberIds.includes(m.id),
              )
              const canConvert =
                !archived &&
                !boundMember &&
                !!rec &&
                !rec.archivedAt &&
                rec.engine !== 'dot' &&
                !isChatProject(rec.projectId) &&
                !!projName
              const convert = () => {
                if (!rec) return
                const name = rec.title.trim().slice(0, 20) || rec.id.slice(0, 12)
                void channelActions
                  .joinSession({ sessionId: sid, channelId: channel.id, name, instructions: '' })
                  .then(() => toast(tr('channels.detail.linkedConverted', { name })))
                  .catch(() => channelActions.openJoin(sid, rec.title))
              }
              return (
                <Row
                  key={sid}
                  dataId={key}
                  open={open === key}
                  onToggle={() => setOpen(open === key ? null : key)}
                  icon={
                    rec ? <EngineIcon engine={rec.engine} size={14} /> : <MessageSquare size={14} strokeWidth={1.5} />
                  }
                  title={rec?.title || sid}
                  badges={
                    boundMember ? (
                      <Badge tone="blue">{tr('channels.detail.linkedIsMember', { name: boundMember.name })}</Badge>
                    ) : undefined
                  }
                  sub={
                    rec
                      ? [engineName, projName, relativeTime(rec.updatedAt)].filter(Boolean).join(' · ')
                      : tr('channels.detail.linkedGone')
                  }
                >
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    {rec && (
                      <button
                        type="button"
                        className="text-accent-fg hover:underline"
                        onClick={() => onOpenSession(sid)}
                      >
                        {tr('channels.openSession')}
                      </button>
                    )}
                    {canConvert && (
                      <button type="button" className="text-accent-fg hover:underline" onClick={convert}>
                        {tr('channels.detail.linkedConvertMember')}
                      </button>
                    )}
                    <span className="flex-1" />
                    {!archived && (
                      <button
                        type="button"
                        className="text-fg-muted hover:text-danger"
                        onClick={() => {
                          setOpen(null)
                          void channelActions.unlinkSession(channel.id, sid).catch(failed)
                        }}
                      >
                        {tr('channels.detail.remove')}
                      </button>
                    )}
                  </div>
                </Row>
              )
            })
          )}
        </Block>

        {/* 成员 */}
        <Block
          section="members"
          title={tr('channels.detail.members')}
          count={agents.length}
          action={
            !archived && (
              <HeadAction ref={addRef} onClick={() => setAdding(v => !v)}>
                {tr('channels.detail.add')}
              </HeadAction>
            )
          }
        >
          {agents.map(m => {
            const key = `m:${m.id}`
            const duty = roles[m.id]?.duty ?? ''
            const own = m.config?.instructions.split(/\r?\n/)[0]?.trim() ?? ''
            const dir = dirOf(m)
            const outside = !!dir && folders.length > 0 && !folders.some(f => samePath(f.path, dir))
            return (
              <Row
                key={m.id}
                dataId={key}
                open={open === key}
                onToggle={() => setOpen(open === key ? null : key)}
                icon={<MemberAvatar member={m} size={20} />}
                title={m.name}
                badges={
                  channel.lead === m.id && (
                    <Badge tone="gold">
                      <Crown size={10} />
                      {tr('channels.members.lead')}
                    </Badge>
                  )
                }
                sub={duty || own || undefined}
                sub2={[m.model, folderOf(m) && `📁 ${folderOf(m)}`].filter(Boolean).join(' · ')}
              >
                {outside && (
                  <span className="text-warn">
                    {tr('channels.detail.outside', { name: folderName(dir!) })}{' '}
                    <button
                      type="button"
                      className="text-accent-fg hover:underline"
                      onClick={() => saveFolders([...folders, { path: dir! }])}
                    >
                      {tr('channels.detail.addIt')}
                    </button>
                  </span>
                )}
                {!archived && (
                  <label className="flex items-center gap-2 text-fg-muted">
                    <span className="shrink-0">{tr('channels.detail.duty')}</span>
                    <LazyInput
                      value={duty}
                      maxLength={500}
                      label={tr('channels.detail.duty')}
                      placeholder={own || tr('channels.detail.dutyPlaceholder')}
                      onSave={v => saveRole(m.id, { duty: v || null })}
                    />
                  </label>
                )}
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  {!archived && m.machineId === 'local' && (
                    <button
                      type="button"
                      className="text-accent-fg hover:underline"
                      onClick={() => update({ lead: channel.lead === m.id ? null : m.id })}
                    >
                      {tr(channel.lead === m.id ? 'channels.detail.unlead' : 'channels.detail.makeLead')}
                    </button>
                  )}
                  {m.config && !archived && (
                    <button
                      type="button"
                      className="text-accent-fg hover:underline"
                      onClick={() => channelActions.openMember(m.config!.id)}
                    >
                      {tr('channels.members.edit')}
                    </button>
                  )}
                  {m.sessionId && (
                    <button
                      type="button"
                      className="text-accent-fg hover:underline"
                      onClick={() => onOpenSession(m.sessionId!)}
                    >
                      {tr('channels.openSession')}
                    </button>
                  )}
                  <span className="flex-1" />
                  {!archived && (
                    <button
                      type="button"
                      className="text-fg-muted hover:text-danger"
                      onClick={() => setDialog({ kind: 'remove', member: m })}
                    >
                      {tr('channels.members.remove')}
                    </button>
                  )}
                </div>
              </Row>
            )
          })}
          {!archived && (
            <>
              <Popover
                open={adding}
                onClose={() => setAdding(false)}
                anchor={addRef}
                align="end"
                className="w-[320px]"
                role="menu"
              >
                {others.map(a => (
                  <button
                    key={a.id}
                    type="button"
                    data-menu-item=""
                    onClick={() => {
                      setAdding(false)
                      void channelActions.addMember(channel.id, a.id).catch(failed)
                    }}
                    className="flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-hover"
                  >
                    <MemberAvatar member={a} size={24} />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-ui text-fg">
                        {a.name} <span className="text-meta text-fg-faint">{a.model}</span>
                      </span>
                      {a.config?.instructions.trim() && (
                        <span className="truncate text-meta text-fg-muted">
                          {a.config.instructions.trim().split(/\r?\n/)[0]}
                        </span>
                      )}
                    </span>
                  </button>
                ))}
                {others.length > 0 && <div className="my-1 border-t border-line-subtle" />}
                <button
                  type="button"
                  data-menu-item=""
                  onClick={() => {
                    setAdding(false)
                    setDialog({ kind: 'agent', editing: null })
                  }}
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-ui text-fg hover:bg-hover"
                >
                  <Plus size={14} className="text-fg-muted" />
                  {tr('channels.detail.newAgent')}
                </button>
              </Popover>
            </>
          )}
        </Block>

        {/* 协作 */}
        <Block section="flow" title={tr('channels.detail.flow')}>
          <Toggle
            title={tr('channels.leadAuto.free')}
            hint={tr(
              !leader
                ? 'channels.leadAuto.freeNoLead'
                : policy === 'locked'
                  ? 'channels.leadAuto.locked'
                  : 'channels.leadAuto.freeHint',
            )}
            checked={!!leader && policy !== 'locked' && channel.leadAuto?.free === true}
            disabled={archived || !leader || policy === 'locked'}
            onChange={free => {
              setAskOld(free)
              update({ leadAuto: { ...(channel.leadAuto ?? { ...DEFAULT_LEAD_AUTO, on: false }), free } })
            }}
          />
          {askOld && channel.leadAuto?.free && oldProposals.length > 0 && (
            <div data-lead-free-old="" className="mb-2 rounded-md bg-subtle px-2.5 py-2">
              <p className="text-meta text-fg">{tr('channels.leadAuto.freeOld', { n: oldProposals.length })}</p>
              <div className="mt-1.5 flex gap-1.5">
                <Button
                  variant="primary"
                  className="h-7 px-2.5 text-meta"
                  onClick={() => {
                    setAskOld(false)
                    void channelActions.proposalAll(channel.id, oldProposals[0].messageId!, true).catch(failed)
                  }}
                >
                  {tr('channels.leadAuto.freeOldSend')}
                </Button>
                <Button variant="ghost" className="h-7 px-2.5 text-meta" onClick={() => setAskOld(false)}>
                  {tr('channels.leadAuto.freeOldKeep')}
                </Button>
              </div>
            </div>
          )}
          <details className="mt-2">
            <summary className="cursor-pointer py-2 text-list text-fg-secondary">
              {tr('channels.detail.advanced')}
            </summary>
            <Toggle
              title={tr('channels.detail.relay')}
              hint={tr('channels.detail.relayHint')}
              checked={channel.relay === true}
              disabled={archived}
              onChange={on => update({ relay: on })}
            />
            <Toggle
              title={tr('channels.detail.planFirst')}
              hint={tr(leader ? 'channels.detail.planFirstLeadHint' : 'channels.detail.planFirstHint')}
              checked={channel.planFirst === true}
              disabled={archived}
              onChange={on => update({ planFirst: on })}
            />
            <div className="flex min-h-[50px] items-center gap-3 border-t border-line-subtle py-2">
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="text-list text-fg">{tr('channels.detail.maxRejects')}</span>
                <span className="text-meta text-fg-muted">{tr('channels.detail.maxRejectsHint')}</span>
              </span>
              <Select
                label={tr('channels.detail.maxRejects')}
                value={String(channel.maxRejects ?? DEFAULT_MAX_REJECTS)}
                disabled={archived}
                options={Array.from({ length: MAX_REJECTS_RANGE[1] - MAX_REJECTS_RANGE[0] + 1 }, (_, i) => {
                  const n = MAX_REJECTS_RANGE[0] + i
                  return { value: String(n), label: tr('channels.detail.times', { n }) }
                })}
                onChange={v => update({ maxRejects: Number(v) })}
                className="h-7 w-[76px]"
              />
            </div>
          </details>
        </Block>

        {/* 更多：二级入口 */}
        <Block section="more" title="">
          <NavRow
            icon={<Bell size={14} />}
            title={tr('channels.detail.alerts')}
            value={tr('channels.detail.alertsOn', { n: alertsOn })}
            onClick={() => setDialog({ kind: 'alerts' })}
          />
          <NavRow
            icon={<Clock size={14} />}
            title={tr('channels.detail.schedules')}
            value={
              channel.schedules?.length
                ? tr('channels.detail.schedulesN', { n: channel.schedules.length })
                : tr('channels.detail.none')
            }
            onClick={() => setDialog({ kind: 'schedules' })}
          />
          {leader && (
            <NavRow
              icon={<Crown size={14} />}
              title={tr('channels.detail.leadMore')}
              value=""
              onClick={() => setDialog({ kind: 'lead' })}
            />
          )}
          {reviewRow}
          {(channel.pinned?.length ?? 0) > 0 && (
            <NavRow
              icon={<Pin size={14} />}
              title={tr('channels.detail.pinned')}
              value={String(channel.pinned!.length)}
              onClick={() => toast(tr('channels.members.pinnedHint'))}
            />
          )}
          <NavRow
            icon={<Eye size={14} />}
            title={tr('channels.detail.preview')}
            value=""
            disabled={!agents.length}
            onClick={() => setDialog({ kind: 'preview' })}
          />
        </Block>
      </div>

      {menu && (
        <ActionMenu
          x={menu.x}
          y={menu.y}
          label={tr('channels.members.channelMenu')}
          actions={[
            ...(archived
              ? [
                  {
                    label: tr('channels.channel.restore'),
                    icon: ArchiveRestore,
                    run: () => update({ archived: false }),
                  },
                ]
              : [
                  {
                    label: tr('channels.channel.savePreset'),
                    icon: BookmarkPlus,
                    run: () => setDialog({ kind: 'savePreset' }),
                  },
                  { label: tr('channels.channel.archive'), icon: Archive, run: () => update({ archived: true }) },
                ]),
            {
              label: tr('channels.channel.delete'),
              icon: Trash2,
              danger: true,
              separator: true,
              run: () => setDialog({ kind: 'delete' }),
            },
          ]}
          onClose={() => setMenu(null)}
        />
      )}
      {dialog?.kind === 'alerts' && (
        <ConfirmDialog
          hideConfirm
          title={tr('channels.detail.alerts')}
          cancelLabel={tr('channels.detail.done')}
          confirmLabel=""
          busy={false}
          onConfirm={() => setDialog(null)}
          onCancel={() => setDialog(null)}
          description={
            <div className="flex flex-col gap-4">
              <div className="flex items-center gap-3">
                <span className="min-w-0 flex-1 text-list text-fg">{tr('channels.members.notify')}</span>
                <Select
                  label={tr('channels.members.notify')}
                  value={channel.notify ?? 'all'}
                  options={NOTIFY_OPTIONS.map(v => ({ value: v, label: tr(`channels.notify.level.${v}`) }))}
                  onChange={v => update({ notify: v })}
                  className="h-8"
                />
              </div>
              <AlertRulesEditor
                value={alertRulesOf(channel)}
                digestHour={channel.digestHour ?? DIGEST_HOUR}
                stalledMinutes={channel.stalledMinutes ?? STALLED_MINUTES}
                onChange={alerts => update({ alerts })}
                onDigestHour={digestHour => update({ digestHour })}
                onStalledMinutes={stalledMinutes => update({ stalledMinutes })}
              />
            </div>
          }
        />
      )}
      {dialog?.kind === 'schedules' && (
        <ConfirmDialog
          hideConfirm
          title={tr('channels.detail.schedules')}
          cancelLabel={tr('channels.detail.done')}
          confirmLabel=""
          busy={false}
          onConfirm={() => setDialog(null)}
          onCancel={() => setDialog(null)}
          description={<ScheduleList channelId={channel.id} />}
        />
      )}
      {dialog?.kind === 'review' && leader && !channel.sideOf && (
        <LeadReviewDialog key={leader.id} channel={channel} leader={leader} onClose={() => setDialog(null)} />
      )}
      {dialog?.kind === 'lead' && leader && (
        <ConfirmDialog
          hideConfirm
          title={tr('channels.detail.leadMore')}
          cancelLabel={tr('channels.detail.done')}
          confirmLabel=""
          busy={false}
          onConfirm={() => setDialog(null)}
          onCancel={() => setDialog(null)}
          description={
            <div className="flex flex-col gap-1">
              {reviewRow}
              {channel.planFirst && (
                <Toggle
                  title={tr('channels.dialog.leadRoute')}
                  hint={tr('channels.dialog.leadRouteHint')}
                  checked={channel.leadRoute !== false}
                  onChange={on => update({ leadRoute: on })}
                />
              )}
              <Toggle
                title={tr('channels.dialog.leadWake')}
                hint={tr('channels.dialog.leadWakeHint')}
                checked={channel.leadWake !== false}
                onChange={on => update({ leadWake: on })}
              />
              <Toggle
                title={tr('channels.dialog.leadDispatchOnly')}
                hint={tr('channels.dialog.leadDispatchOnlyHint')}
                checked={channel.leadDispatchOnly === true}
                onChange={on => update({ leadDispatchOnly: on })}
              />
              <div className="mt-2">
                <LeadAutoEditor
                  value={channel.leadAuto ?? { ...DEFAULT_LEAD_AUTO, on: false }}
                  onChange={leadAuto =>
                    update({ leadAuto: policy === 'locked' ? { ...leadAuto, on: false, free: false } : leadAuto })
                  }
                  policy={policy}
                  onPolicy={p => void channelActions.setLeadAutoPolicy(p).catch(failed)}
                />
              </div>
            </div>
          }
        />
      )}
      {dialog?.kind === 'preview' && (
        <PreviewDialog channel={channel} agents={agents} dirOf={dirOf} onClose={() => setDialog(null)} />
      )}
      {dialog?.kind === 'agent' && (
        <AgentDialog channel={channel} editing={dialog.editing} others={others} onClose={() => setDialog(null)} />
      )}
      {dialog?.kind === 'link' && <LinkSessionDialog channel={channel} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'savePreset' && <SavePresetDialog channel={channel} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'delete' && (
        <ConfirmDialog
          danger
          title={tr('channels.channel.deleteTitle', { name: channel.name })}
          description={tr('channels.channel.deleteBody')}
          confirmLabel={tr('channels.channel.deleteConfirm')}
          cancelLabel={tr('channels.dialog.cancel')}
          busy={busy}
          onConfirm={() => {
            setBusy(true)
            channelActions
              .deleteChannel(channel.id)
              .then(() => setDialog(null), failed)
              .finally(() => setBusy(false))
          }}
          onCancel={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'remove' && (
        <ConfirmDialog
          danger
          title={tr('channels.members.removeTitle', { name: dialog.member.name })}
          description={
            dialog.member.task || dialog.member.queued
              ? tr('channels.members.removeBody', { count: (dialog.member.task ? 1 : 0) + (dialog.member.queued ?? 0) })
              : tr('channels.members.removeBodyIdle')
          }
          confirmLabel={tr('channels.members.remove')}
          cancelLabel={tr('channels.dialog.cancel')}
          busy={busy}
          onConfirm={() => {
            setBusy(true)
            channelActions
              .removeMember(channel.id, dialog.member.id)
              .then(() => setDialog(null), failed)
              .finally(() => setBusy(false))
          }}
          onCancel={() => setDialog(null)}
        />
      )}
    </aside>
  )
}

/** 组标题右边的「＋ 添加」 */
const HeadAction = ({
  ref,
  onClick,
  children,
}: {
  ref?: React.Ref<HTMLButtonElement>
  onClick: () => void
  children: ReactNode
}) => (
  <button
    ref={ref}
    type="button"
    onClick={onClick}
    className="-mr-1.5 flex h-6 items-center gap-1 rounded-md px-1.5 text-meta text-accent-fg hover:bg-hover"
  >
    <Plus size={12} />
    {children}
  </button>
)

function Toggle({
  title,
  hint,
  checked,
  disabled,
  onChange,
}: {
  title: string
  hint?: string
  checked: boolean
  disabled?: boolean
  onChange: (on: boolean) => void
}) {
  return (
    <div className="flex min-h-[50px] items-center gap-3 py-2 [&+&]:border-t [&+&]:border-line-subtle">
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="text-list text-fg">{title}</span>
        {hint && <span className="text-meta text-fg-muted">{hint}</span>}
      </span>
      <Switch size="sm" checked={checked} disabled={disabled} label={title} onChange={onChange} />
    </div>
  )
}

function NavRow({
  icon,
  title,
  value,
  onClick,
  disabled,
}: {
  icon: ReactNode
  title: string
  value: string
  onClick: () => void
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="-mx-1.5 flex min-h-9 w-[calc(100%+12px)] items-center gap-2 rounded-md px-1.5 py-1.5 text-left text-list text-fg hover:bg-hover disabled:opacity-50 disabled:hover:bg-transparent"
    >
      <span className="flex w-5 justify-center text-fg-muted">{icon}</span>
      <span className="min-w-0 flex-1 truncate">{title}</span>
      <span className="shrink-0 text-meta text-fg-faint">{value}</span>
      <ChevronRight size={13} className="shrink-0 text-fg-faint" />
    </button>
  )
}

function PreviewDialog({
  channel,
  agents,
  dirOf,
  onClose,
}: {
  channel: Channel
  agents: readonly AgentMember[]
  dirOf: (m: AgentMember) => string | null
  onClose: () => void
}) {
  const [who, setWho] = useState(agents[0]?.id ?? '')
  const member = agents.find(a => a.id === who) ?? agents[0]
  const text = useMemo(
    () =>
      member
        ? contextPreview(
            channel,
            member,
            agents.filter(a => a.id !== member.id),
            dirOf(member),
          )
        : '',
    [channel, member, agents, dirOf],
  )
  return (
    <ConfirmDialog
      hideConfirm
      wide
      title={tr('channels.detail.preview')}
      cancelLabel={tr('channels.detail.done')}
      confirmLabel=""
      busy={false}
      onConfirm={onClose}
      onCancel={onClose}
      description={
        <div className="flex flex-col gap-3">
          <p className="text-meta text-fg-muted">{tr('channels.detail.previewHint')}</p>
          <div className="flex flex-wrap gap-1.5">
            {agents.map(a => (
              <button
                key={a.id}
                type="button"
                aria-pressed={a.id === member?.id}
                onClick={() => setWho(a.id)}
                className={cn(
                  'flex h-7 items-center gap-1.5 rounded-full border pr-2.5 pl-1 text-meta',
                  a.id === member?.id ? 'border-fg bg-fg text-surface' : 'border-line hover:bg-hover',
                )}
              >
                <MemberAvatar member={a} size={20} className="rounded-full" />
                {a.name}
              </button>
            ))}
          </div>
          <pre className="selectable max-h-[50vh] overflow-y-auto rounded-lg bg-subtle px-3 py-2.5 font-mono text-meta leading-relaxed whitespace-pre-wrap text-fg-secondary">
            {text}
          </pre>
        </div>
      }
    />
  )
}
