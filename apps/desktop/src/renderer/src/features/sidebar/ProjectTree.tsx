import { useI18n } from '@/i18n/I18nProvider'
import { tr } from '../../i18n/core'
import { useEffect, useMemo, useRef, useState, type DragEvent, type MouseEvent } from 'react'
import {
  Archive,
  ChevronRight,
  Ellipsis,
  Folder,
  FolderOpen,
  Folders,
  Hash,
  Layers,
  ListPlus,
  PencilLine,
  SlidersHorizontal,
  Trash2,
  Ungroup,
  X,
} from 'lucide-react'
import { Dot, Spinner, cn } from '@/ui'
import { ActionMenu } from '@/ui/ActionMenu'
import type { Project, Session } from '@/data'
import { useSessionCards } from '@/features/board/useSessionCards'
import {
  setProjectArrangement,
  setProjectGroups,
  setProjectsCollapsed,
  useSidebarPrefs,
  type ProjectGroup,
} from '@/features/appearance/sidebar'
import { cardsOf, lanesOf } from './runFilter'
import { LANE_LABEL, LANE_TONE } from './RunStatusPill'
import type { SessionLane } from '@/features/board/sessionLanes'
import { SessionItem } from './SessionItem'
import { useChannels } from '@/features/channels/store'
import { ProjectRow } from './ProjectRow'
import { GroupNameDialog } from './GroupNameDialog'
import { useSettings } from '@/features/settings/SettingsProvider'
import { machineOf } from '@/features/machines/store'
import type { ArchivedScope } from './archivedDelete'
import { openArchivedDelete } from './archivedDeleteData'
import {
  ARCHIVED_PAGE,
  extraConversations,
  foldChannels,
  needsYou,
  nextBatchCount,
  projectCounts,
  projectPreview,
  projectFolders,
  visibleArchived,
  type ExpandedScopeState,
} from './projectTreeModel'
import {
  addToGroup,
  arrangeProjects,
  createGroup,
  dissolveGroup,
  dropPlace,
  dropProjects,
  groupKey,
  groupOf,
  moveGroup,
  newGroupId,
  rangeBetween,
  removeFromGroups,
  renameGroup,
  type DropPlace,
} from './projectGroups'

/** 拖项目时 dataTransfer 里的类型（值是项目 ID 的 JSON 数组） */
const PROJECT_DRAG_TYPE = 'application/x-pixelsky-projects'
/** 拖分区时 dataTransfer 里的类型（值是分区 ID） */
const GROUP_DRAG_TYPE = 'application/x-pixelsky-project-group'

/** 拖动时的落点：into 是放进分区（盒子描边），before / after 是排到这个项目 / 分区的前面、后面（一道主题色横线） */
type DropAt = { key: string; place: 'into' | DropPlace }

/** 落点按标题行算：标题行上半排到前面，下半和下面的对话 / 项目排到后面（展开的项目很高，按整块的中线算会跳） */
function placeBy(event: DragEvent<HTMLElement>, header: string): DropPlace {
  const head = event.currentTarget.querySelector(header)?.getBoundingClientRect()
  return head && event.clientY <= head.bottom ? dropPlace(head, event.clientY) : 'after'
}

/**
 * 项目列表（docs/ui/sidebar-hierarchy.md）：项目行像小标题，展开后对话挂在一条竖线下面；
 * 每个项目先列 5 个对话，其余收进「还有 N 个对话」。收起哪些项目记在侧栏偏好里，重启后还在。
 * 分区（docs/ui/sidebar-groups.md）：几个项目归成一组放在最上面；Ctrl / Shift 点项目多选，右键组成分区，
 * 也能把项目拖进拖出分区。右键项目打开项目菜单。
 * 拖动换位置：项目拖到别的项目上半 / 下半就排到它前面 / 后面（目标在分区里就跟着进去），分区标题拖到别的分区上同理；
 * 按状态筛选时只能拖进拖出分区，不改先后（看到的只是一部分）
 */
export function ProjectTree({
  projects,
  selectedSessionId,
  onSelectSession,
  filtering = false,
  expandedMore,
  onExpandMore,
  onExpandAll,
  onCollapseMore,
}: {
  projects: Project[]
  selectedSessionId: string | null
  onSelectSession: (id: string) => void
  /** 侧栏按状态筛选时：项目和分区全部展开（不改记住的展开状态）、对话全部列出，右边写原因 */
  filtering?: boolean
  /** 由侧栏统一协调的手风琴展开状态（不传时退回本组件局部状态） */
  expandedMore?: ExpandedScopeState | null
  onExpandMore?: (projectId: string) => void
  onExpandAll?: (projectId: string) => void
  onCollapseMore?: () => void
}) {
  useI18n()
  const cards = useSessionCards()
  const lanes = useMemo(() => lanesOf(cards), [cards])
  const cardById = useMemo(() => cardsOf(cards), [cards])
  const prefs = useSidebarPrefs()
  const collapsed = new Set(prefs.collapsed ?? [])
  const groups = prefs.groups ?? []
  const saved = prefs.order ?? []
  const pinned = prefs.pinned ?? []
  const [localExpanded, setLocalExpanded] = useState<ExpandedScopeState | null>(null)
  const activeExpanded = expandedMore !== undefined ? expandedMore : localExpanded
  const expandMore =
    onExpandMore ??
    ((projectId: string) =>
      setLocalExpanded(cur => ({ scope: projectId, pages: cur?.scope === projectId ? cur.pages + 1 : 1 })))
  const expandAll = onExpandAll ?? ((projectId: string) => setLocalExpanded({ scope: projectId, pages: Infinity }))
  const collapseMore = onCollapseMore ?? (() => setLocalExpanded(null))
  const [archivedOpen, setArchivedOpen] = useState<Record<string, boolean>>({})
  // 频道收成的那一行点开没有（项目 + 频道名；这次打开应用里记住），docs/ui/sidebar-channel-fold.md
  const [channelOpen, setChannelOpen] = useState<Record<string, boolean>>({})
  const sessionChannels = useChannels(s => s.sessionChannels)
  const [archivedShown, setArchivedShown] = useState<Record<string, number>>({})
  // Ctrl / Shift 选中的项目（准备组成分区）；Esc 或普通点击清掉
  const [picked, setPicked] = useState<string[]>([])
  const anchor = useRef<string | null>(null)
  const [naming, setNaming] = useState<{ ids: string[] } | { group: ProjectGroup } | null>(null)
  const [drop, setDrop] = useState<DropAt | null>(null)
  // 正在拖的（拖动途中 dataTransfer 读不到值，只能看类型）；从别处拖进来时为 null
  const dragging = useRef<{ ids: string[] } | { group: string } | null>(null)
  const [groupMenu, setGroupMenu] = useState<{ group: ProjectGroup; x: number; y: number } | null>(null)

  const entries = arrangeProjects(projects, groups, saved, pinned)
  const shownGroups = entries.flatMap(e => (e.kind === 'group' ? [e.group] : []))
  const order = entries.flatMap(e => (e.kind === 'group' ? e.projects.map(p => p.id) : [e.project.id]))
  const pickedNow = picked.filter(id => order.includes(id))

  useEffect(() => {
    if (!pickedNow.length) return
    const key = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setPicked([])
    }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [pickedNow.length])

  const save = (next: ProjectGroup[]): void => {
    setProjectGroups(next)
    setPicked([])
  }
  const clickProject = (p: Project, open: boolean, event: MouseEvent<HTMLButtonElement>): void => {
    if (event.ctrlKey || event.metaKey) {
      setPicked(prev => (prev.includes(p.id) ? prev.filter(id => id !== p.id) : [...prev, p.id]))
      anchor.current = p.id
      return
    }
    if (event.shiftKey) {
      const range = rangeBetween(order, anchor.current, p.id)
      setPicked(prev => [...new Set([...prev, ...range])])
      return
    }
    anchor.current = p.id
    if (pickedNow.length) setPicked([])
    setProjectsCollapsed([p.id], open)
  }
  /** 项目菜单里的分区操作：右键的是选中的项目之一时对整批，否则只对这一个 */
  const groupActions = (p: Project) => {
    const multi = pickedNow.length > 1 && pickedNow.includes(p.id)
    const ids = multi ? pickedNow : [p.id]
    const count = ids.length
    const current = groupOf(groups, p.id)
    return [
      {
        label: multi ? tr('sidebar.group.createPicked', { count }) : tr('sidebar.group.create'),
        icon: Layers,
        run: () => setNaming({ ids }),
      },
      ...shownGroups
        .filter(g => multi || g.id !== current?.id)
        .map(g => ({
          label: multi
            ? tr('sidebar.group.joinPicked', { count, name: g.name })
            : tr('sidebar.group.join', { name: g.name }),
          icon: ListPlus,
          run: () => save(addToGroup(groups, g.id, ids)),
        })),
      ...(ids.some(id => groupOf(groups, id))
        ? [
            {
              label: multi ? tr('sidebar.group.leavePicked', { count }) : tr('sidebar.group.leave'),
              icon: Ungroup,
              run: () => save(removeFromGroups(groups, ids)),
            },
          ]
        : []),
      ...(multi ? [{ label: tr('sidebar.group.clearPicked'), icon: X, run: () => setPicked([]) }] : []),
    ]
  }
  const dragStart = (p: Project) => (event: DragEvent<HTMLDivElement>) => {
    const ids = pickedNow.includes(p.id) ? pickedNow : [p.id]
    dragging.current = { ids }
    event.dataTransfer.setData(PROJECT_DRAG_TYPE, JSON.stringify(ids))
    event.dataTransfer.effectAllowed = 'move'
  }
  const dragGroup = (group: ProjectGroup) => (event: DragEvent<HTMLDivElement>) => {
    dragging.current = { group: group.id }
    event.dataTransfer.setData(GROUP_DRAG_TYPE, group.id)
    event.dataTransfer.effectAllowed = 'move'
  }
  const draggedIds = (event: DragEvent): string[] => {
    try {
      const ids: unknown = JSON.parse(event.dataTransfer.getData(PROJECT_DRAG_TYPE) || '[]')
      return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : []
    } catch {
      return []
    }
  }
  const dragEnd = (): void => {
    dragging.current = null
    setDrop(null)
  }
  const over = (event: DragEvent, at: DropAt): void => {
    event.preventDefault()
    event.stopPropagation()
    event.dataTransfer.dropEffect = 'move'
    if (drop?.key !== at.key || drop.place !== at.place) setDrop(at)
  }
  const done = (event: DragEvent): void => {
    event.preventDefault()
    event.stopPropagation()
    setDrop(null)
  }
  /**
   * 项目上的落点：拖项目来时，上半 / 下半排到它前面 / 后面（筛选时不排，分区外的项目上是移出分区）；
   * 拖的就是它自己时不接。拖分区来时不管，交给外面的分区盒子
   */
  const projectDrop = (p: Project, inGroup: boolean, top = false) => ({
    onDragOver: (event: DragEvent<HTMLDivElement>) => {
      if (!event.dataTransfer.types.includes(PROJECT_DRAG_TYPE)) return
      // 置顶的项目上不接：拖动排序只在没置顶的里面（docs/ui/project-pin.md §2）；从别的行移过来时去掉留下的横线
      if (top) {
        if (drop) setDrop(null)
        return
      }
      const self = !!dragging.current && 'ids' in dragging.current && dragging.current.ids.includes(p.id)
      if (self) {
        event.stopPropagation()
        if (drop) setDrop(null)
        return
      }
      if (filtering) {
        if (!inGroup) over(event, { key: p.id, place: 'into' })
        return
      }
      over(event, { key: p.id, place: placeBy(event, '[data-project-row]') })
    },
    onDrop: (event: DragEvent<HTMLDivElement>) => {
      if (!event.dataTransfer.types.includes(PROJECT_DRAG_TYPE) || (filtering && inGroup) || top) return
      done(event)
      const ids = draggedIds(event).filter(id => id !== p.id)
      if (!ids.length) return
      if (filtering) return save(removeFromGroups(groups, ids))
      const place = placeBy(event, '[data-project-row]')
      setProjectArrangement(dropProjects({ groups, order: saved }, order, ids, p.id, place))
      setPicked([])
    },
  })
  /** 分区盒子上的落点：拖项目来就放进去；拖分区来就排到它前面 / 后面（上半 / 下半） */
  const groupDrop = (group: ProjectGroup) => ({
    onDragOver: (event: DragEvent<HTMLElement>) => {
      const types = event.dataTransfer.types
      if (types.includes(PROJECT_DRAG_TYPE)) return over(event, { key: group.id, place: 'into' })
      if (!types.includes(GROUP_DRAG_TYPE) || filtering) return
      if (dragging.current && 'group' in dragging.current && dragging.current.group === group.id) {
        if (drop) setDrop(null)
        return
      }
      over(event, { key: group.id, place: placeBy(event, '[data-section-header]') })
    },
    onDrop: (event: DragEvent<HTMLElement>) => {
      const types = event.dataTransfer.types
      if (types.includes(PROJECT_DRAG_TYPE)) {
        done(event)
        const ids = draggedIds(event)
        if (ids.length) save(addToGroup(groups, group.id, ids))
        return
      }
      if (!types.includes(GROUP_DRAG_TYPE) || filtering) return
      done(event)
      const id = event.dataTransfer.getData(GROUP_DRAG_TYPE)
      const place = placeBy(event, '[data-section-header]')
      if (id && id !== group.id) save(moveGroup(groups, id, group.id, place))
    },
  })
  const lineAt = (key: string): DropPlace | null => (drop?.key === key && drop.place !== 'into' ? drop.place : null)

  const renderProject = (p: Project, inGroup = false, top = false) => {
    const open = filtering || !collapsed.has(p.id)
    const { running, waiting } = projectCounts(p.sessions, lanes)
    const pages = activeExpanded?.scope === p.id ? activeExpanded.pages : 0
    const channelOf = (id: string) => (filtering ? null : (sessionChannels[id] ?? null))
    // 按状态筛选时不收，全部平铺；平时保留「在跑 / 等你 / 新回复 / 当前打开」例外，其余按批次递增展开
    const preview = foldChannels(p.sessions, {
      channelOf,
      all: filtering,
      selected: selectedSessionId,
      lanes,
    })
    const { entries: rows, hidden } = pages
      ? foldChannels(p.sessions, {
          channelOf,
          all: filtering || !Number.isFinite(pages),
          additional: extraConversations(pages),
          selected: selectedSessionId,
          lanes,
        })
      : preview
    const item = (s: Session, inChannel = false) => (
      <SessionItem
        key={s.id}
        session={s}
        selected={s.id === selectedSessionId}
        onSelect={onSelectSession}
        lane={lanes.get(s.id)}
        card={cardById.get(s.id)}
        reason={filtering}
        flipKey={`${p.id}/${s.id}`}
        inChannel={inChannel}
      />
    )
    const folders = projectFolders(p).map(f => f.name)
    // 收起时名字下面露最该看的那个对话（docs/ui/sidebar-project-preview.md）
    const latest = open ? null : projectPreview(p.sessions, lanes)
    return (
      <div
        key={p.id}
        data-project-group={p.id}
        className={cn(
          'relative flex flex-col gap-px rounded-md',
          open && p.sessions.length > 0 && 'mb-1',
          drop?.key === p.id && drop.place === 'into' && 'ring-1 ring-accent-line',
        )}
        {...projectDrop(p, inGroup, top)}
      >
        <DropLine place={lineAt(p.id)} />
        <ProjectRow
          project={p}
          open={open}
          onToggle={event => clickProject(p, open, event)}
          picked={pickedNow.includes(p.id)}
          groupActions={top ? [] : groupActions(p)}
          onDragStart={top ? undefined : dragStart(p)}
          pinned={top}
          trailing={
            <ProjectStatus project={p} open={open} running={running} waiting={waiting} time={latest?.session.time} />
          }
          preview={latest && <ProjectPreview title={latest.session.title} lane={latest.lane} />}
        />
        {open && folders.length > 0 && (
          <div
            data-project-folders
            title={tr('sidebar.tree.folders', { names: folders.join(', ') })}
            className="-mt-1 flex h-5 min-w-0 items-center gap-2.5 pr-2 pl-1.5 text-meta text-fg-faint"
          >
            <Folders size={12} strokeWidth={1.5} className="shrink-0" />
            <span className="min-w-0 truncate">{folders.join(' · ')}</span>
          </div>
        )}
        {open && (p.sessions.length > 0 || !!p.archived?.length) && (
          <div data-project-sessions className="flex flex-col gap-px">
            {rows.map(row => {
              if (row.kind === 'session') return item(row.session)
              const key = `${p.id}/${row.key}`
              // 只有 1 条会话的频道默认展开展示在卡片内；多条会话默认收起，选中其中一条时自动展开
              const opened =
                channelOpen[key] ?? (row.sessions.length === 1 || row.sessions.some(s => s.id === selectedSessionId))
              // 收起时也露出来：等你处理的、当前打开的
              const members = opened
                ? row.sessions
                : row.sessions.filter(s => s.id === selectedSessionId || needsYou(lanes.get(s.id)))
              return (
                <div
                  key={key}
                  data-channel-fold-group={row.name}
                  className="my-1 ml-1.5 flex flex-col overflow-hidden rounded-lg border border-status-working/25 border-l-[2.5px] border-l-status-working bg-status-working/[0.045]"
                >
                  <ChannelFoldRow
                    name={row.name}
                    count={row.sessions.length}
                    running={row.running}
                    waiting={row.waiting}
                    time={row.sessions.find(s => s.time)?.time}
                    unread={row.sessions.some(s => s.status === 'unread' || lanes.get(s.id) === 'unread')}
                    open={opened}
                    onClick={() => setChannelOpen(state => ({ ...state, [key]: !opened }))}
                  />
                  {members.length > 0 && (
                    <div className="flex flex-col gap-px border-t border-status-working/15 p-1">
                      {members.map(s => item(s, true))}
                    </div>
                  )}
                </div>
              )
            })}
            {!filtering && preview.hidden > 0 && (
              <MoreRow
                label={hidden > 0 ? tr('sidebar.tree.more', { count: hidden }) : tr('sidebar.tree.less')}
                open={!hidden}
                title={hidden > 0 ? tr('sidebar.tree.moreHint', { batch: nextBatchCount(pages, hidden) }) : undefined}
                onClick={() => (hidden > 0 ? expandMore(p.id) : collapseMore())}
                onShowAll={hidden > 0 ? () => expandAll(p.id) : undefined}
                onCollapse={hidden > 0 && pages > 0 ? collapseMore : undefined}
              />
            )}
            <ArchivedRows
              archived={p.archived ?? []}
              scope={{ kind: 'project', id: p.id, name: p.name }}
              selectedSessionId={selectedSessionId}
              onSelectSession={onSelectSession}
              open={!!archivedOpen[p.id]}
              onToggle={() => setArchivedOpen(state => ({ ...state, [p.id]: !state[p.id] }))}
              limit={archivedShown[p.id]}
              onMore={limit => setArchivedShown(state => ({ ...state, [p.id]: limit }))}
            />
          </div>
        )}
      </div>
    )
  }

  return (
    <div
      className="contents"
      onDragEnd={dragEnd}
      onDragLeave={event => {
        // 拖出整个列表（不是在行和行之间移动）时去掉横线 / 描边
        const next = event.relatedTarget as Node | null
        const list = (event.currentTarget as HTMLElement).parentElement
        if (!next || !list?.contains(next)) setDrop(null)
      }}
    >
      {pickedNow.length > 0 && (
        <div
          data-projects-picked={pickedNow.length}
          className="mb-1 flex h-7 shrink-0 items-center gap-1 rounded-md bg-accent-soft pr-1 pl-2.5 text-meta text-accent-fg"
        >
          <span className="min-w-0 flex-1 truncate">{tr('sidebar.group.picked', { count: pickedNow.length })}</span>
          <button
            type="button"
            aria-label={tr('sidebar.group.clearPicked')}
            title={tr('sidebar.group.clearPicked')}
            onClick={() => setPicked([])}
            className="inline-flex size-5 items-center justify-center rounded hover:bg-hover"
          >
            <X size={12} strokeWidth={2} />
          </button>
        </div>
      )}
      {entries.map(entry => {
        if (entry.kind === 'project') return renderProject(entry.project, false, !!entry.pinned)
        const { group, projects: members } = entry
        const open = filtering || !collapsed.has(groupKey(group.id))
        const totals = members.reduce(
          (sum, p) => {
            const c = projectCounts(p.sessions, lanes)
            return { running: sum.running + c.running, waiting: sum.waiting + c.waiting }
          },
          { running: 0, waiting: 0 },
        )
        return (
          <section
            key={group.id}
            data-project-section={group.id}
            aria-label={group.name}
            className={cn(
              'relative my-0.5 flex flex-col gap-px rounded-lg transition-shadow',
              drop?.key === group.id && drop.place === 'into' && 'ring-1 ring-accent-line',
            )}
            {...groupDrop(group)}
          >
            <DropLine place={lineAt(group.id)} />
            <GroupHeader
              group={group}
              open={open}
              count={members.length}
              running={totals.running}
              waiting={totals.waiting}
              onToggle={() => setProjectsCollapsed([groupKey(group.id)], open)}
              onMenu={(x, y) => setGroupMenu({ group, x, y })}
              onDragStart={filtering ? undefined : dragGroup(group)}
            />
            {open && (
              <div className="relative ml-3.5 flex flex-col gap-px pl-2 before:absolute before:top-0.5 before:bottom-1.5 before:left-0 before:border-l before:border-line-subtle">
                {members.map(p => renderProject(p, true))}
              </div>
            )}
          </section>
        )
      })}
      {groupMenu && (
        <ActionMenu
          x={groupMenu.x}
          y={groupMenu.y}
          label={tr('sidebar.group.menu')}
          onClose={() => setGroupMenu(null)}
          actions={[
            { label: tr('sidebar.group.rename'), icon: PencilLine, run: () => setNaming({ group: groupMenu.group }) },
            {
              label: tr('sidebar.group.dissolve'),
              icon: Ungroup,
              run: () => save(dissolveGroup(groups, groupMenu.group.id)),
            },
          ]}
        />
      )}
      {naming && (
        <GroupNameDialog
          title={tr('ids' in naming ? 'sidebar.group.newTitle' : 'sidebar.group.renameTitle')}
          initial={'ids' in naming ? tr('sidebar.group.defaultName') : naming.group.name}
          onSave={name =>
            'ids' in naming
              ? save(createGroup(groups, { id: newGroupId(), name }, naming.ids))
              : save(renameGroup(groups, naming.group.id, name))
          }
          onClose={() => setNaming(null)}
        />
      )}
    </div>
  )
}

/** 拖动换位置时落点上的一道主题色横线：排到前面画在上沿，排到后面画在下沿 */
function DropLine({ place }: { place: DropPlace | null }) {
  if (!place) return null
  return (
    <span
      aria-hidden
      data-drop-line={place}
      className={cn(
        'pointer-events-none absolute inset-x-1 z-10 h-0.5 rounded-full bg-accent',
        place === 'before' ? '-top-px' : '-bottom-px',
      )}
    />
  )
}

/** 分区标题（「大文件夹」版）：大一号带淡填充的文件夹（展开时打开）+ 加粗的名字 + 小框里的项目数，展开时整行淡底 + 「N 个项目」，右边是组里在跑 / 等你的合计；悬停出 ⋯，右键同一个菜单 */
function GroupHeader({
  group,
  open,
  count,
  running,
  waiting,
  onToggle,
  onMenu,
  onDragStart,
}: {
  group: ProjectGroup
  open: boolean
  count: number
  running: number
  waiting: number
  onToggle: () => void
  onMenu: (x: number, y: number) => void
  /** 拖分区标题换位置（筛选时不能拖） */
  onDragStart?: (event: DragEvent<HTMLDivElement>) => void
}) {
  return (
    <div
      data-section-header={group.id}
      draggable={!!onDragStart}
      onDragStart={onDragStart}
      onContextMenu={event => {
        event.preventDefault()
        onMenu(event.clientX, event.clientY)
      }}
      className={cn(
        'group/section relative flex h-[34px] min-w-0 shrink-0 items-center rounded-md hover:bg-hover',
        open && 'bg-fg/[0.035]',
      )}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        title={group.name}
        className="flex h-full min-w-0 flex-1 items-center gap-2 rounded-md pl-0.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
      >
        {open ? (
          <FolderOpen
            size={22}
            strokeWidth={1.5}
            fill="currentColor"
            fillOpacity={0.16}
            className="shrink-0 text-fg-secondary"
          />
        ) : (
          <Folder
            size={22}
            strokeWidth={1.5}
            fill="currentColor"
            fillOpacity={0.16}
            className="shrink-0 text-fg-secondary"
          />
        )}
        <span className="min-w-0 truncate text-[14px] font-bold text-fg">{group.name}</span>
        <span
          title={tr('sidebar.group.count', { count })}
          className="shrink-0 rounded border border-line-subtle px-1 text-label leading-4 text-fg-faint tabular-nums"
        >
          {count}
        </span>
      </button>
      <span className="flex shrink-0 items-center pr-1.5 group-focus-within/section:invisible group-hover/section:invisible">
        <StatusPills running={running} waiting={waiting} />
      </span>
      <button
        type="button"
        aria-haspopup="menu"
        aria-label={tr('sidebar.group.actions', { name: group.name })}
        title={tr('sidebar.group.menu')}
        onClick={event => {
          const rect = event.currentTarget.getBoundingClientRect()
          onMenu(rect.left, rect.bottom + 4)
        }}
        className="invisible absolute right-1 flex size-6 items-center justify-center rounded-md text-fg-muted group-focus-within/section:visible group-hover/section:visible hover:bg-selected hover:text-fg"
      >
        <Ellipsis size={16} strokeWidth={1.5} />
      </button>
    </div>
  )
}

/** 在跑几个（橙色胶囊带转圈）、等你几个（黄底数字）；项目行和分区标题共用 */
/** 同一频道的成员会话收进嵌卡容器的标题行（方案 A）：# 徽章 + 频道名 + 在跑/等你/AI 数 + 折叠箭头 + 时间 */
function ChannelFoldRow({
  name,
  count,
  running,
  waiting,
  time,
  unread,
  open,
  onClick,
}: {
  name: string
  count: number
  running: number
  waiting: number
  time?: string
  /** 有成员会话有新回复：收起时那几个会话不露出来，蓝点挂在这一行上 */
  unread: boolean
  open: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      data-channel-fold={name}
      aria-expanded={open}
      title={tr('sidebar.channelFold.toggle', { name, count })}
      onClick={onClick}
      className="flex h-[30px] w-full min-w-0 shrink-0 items-center gap-1.5 px-2 text-left text-[12.5px] font-medium text-fg outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
    >
      <span
        aria-hidden
        className="inline-flex size-[17px] shrink-0 items-center justify-center rounded-[4px] bg-status-working/15 text-status-working"
      >
        <Hash size={11} strokeWidth={2.2} />
      </span>
      <span className="min-w-0 flex-1 truncate">{name}</span>
      {running > 0 && (
        <span
          title={tr('sidebar.channelFold.running', { count: running })}
          className="inline-flex shrink-0 items-center gap-1 text-meta text-active tabular-nums"
        >
          <Spinner size={10} className="text-active!" />
          {running}
        </span>
      )}
      {waiting > 0 && (
        <span
          title={tr('sidebar.channelFold.waiting', { count: waiting })}
          className="inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-warn px-1 text-[10.5px] font-semibold text-panel tabular-nums"
        >
          {waiting}
        </span>
      )}
      {!open && unread && running === 0 && waiting === 0 && <Dot tone="accent" size={6} />}
      <span className="shrink-0 text-meta text-fg-faint tabular-nums">
        {tr('sidebar.channelFold.agents', { count })}
      </span>
      <ChevronRight
        size={12}
        strokeWidth={1.75}
        className={cn('shrink-0 text-fg-faint transition-transform duration-150', open && 'rotate-90')}
      />
      {time && <span className="shrink-0 pl-0.5 text-meta text-fg-faint tabular-nums">{time}</span>}
    </button>
  )
}

function StatusPills({ running, waiting }: { running: number; waiting: number }) {
  if (!running && !waiting) return null
  return (
    <span className="flex shrink-0 items-center gap-1 text-meta tabular-nums">
      {running > 0 && (
        <span
          data-project-running={running}
          title={tr('sidebar.tree.running', { count: running })}
          className="flex h-4 items-center gap-0.5 rounded-full bg-active/12 pr-1.5 pl-1 text-active"
        >
          <Spinner size={10} className="text-active!" />
          {running}
        </span>
      )}
      {waiting > 0 && (
        <span
          data-project-waiting={waiting}
          title={tr('sidebar.tree.waiting', { count: waiting })}
          className="flex h-4 min-w-4 items-center justify-center rounded-full bg-warn px-1 font-semibold text-panel"
        >
          {waiting}
        </span>
      )}
    </span>
  )
}

/** 收起的项目第二行：状态（等你 / 出错 / 新回复 / 运行中…）+ 那个对话的标题 */
function ProjectPreview({ title, lane }: { title: string; lane?: SessionLane }) {
  return (
    <span data-project-preview className="-mt-1 flex h-[18px] min-w-0 items-center gap-1.5 text-meta text-fg-muted">
      {lane && (
        <span className={cn('shrink-0 font-semibold', lane === 'running' ? 'text-active' : LANE_TONE[lane])}>
          {tr(LANE_LABEL[lane])}
        </span>
      )}
      <span className="min-w-0 truncate">{title}</span>
    </span>
  )
}

/** 项目行右边：在跑 / 等你的数目；都没有时，收起写第二行那个对话的时间（悬停写全「N 个对话 · 时间」），没对话写「还没有对话」 */
function ProjectStatus({
  project,
  open,
  running,
  waiting,
  time,
}: {
  project: Project
  open: boolean
  running: number
  waiting: number
  /** 收起时第二行那个对话的时间 */
  time?: string
}) {
  if (running || waiting) return <StatusPills running={running} waiting={waiting} />
  if (!project.sessions.length)
    return <span className="shrink-0 pr-1 text-meta text-fg-faint">{tr('sidebar.tree.empty')}</span>
  if (open) return null
  const count = project.sessions.length
  const latest = project.sessions[0]?.time
  return (
    <span
      title={latest ? tr('sidebar.tree.summary', { count, time: latest }) : undefined}
      className="shrink-0 pr-1 text-meta text-fg-faint tabular-nums"
    >
      {time ?? count}
    </span>
  )
}

/**
 * 「已归档 N 个」，展开后列归档的会话（项目下面、「对话」分组下面共用）。
 * 开没开、列到第几个由调用方记着：收起项目、切换筛选后再展开还是原样。
 * 右键、悬停时的 ⋯、ContextMenu 键 / Shift+F10 打开菜单：删除这一组全部已归档对话（docs/ui/archived-bulk-delete.md）
 */
export function ArchivedRows({
  archived,
  scope,
  selectedSessionId,
  onSelectSession,
  open,
  onToggle,
  limit = ARCHIVED_PAGE,
  onMore,
}: {
  archived: Session[]
  /** 这一行属于哪一组：菜单里删除的范围 */
  scope: ArchivedScope
  selectedSessionId: string | null
  onSelectSession: (id: string) => void
  open: boolean
  onToggle: () => void
  /** 展开的归档列到第几个（每点一次「还有 N 个」多列 ARCHIVED_PAGE 个） */
  limit?: number
  onMore: (limit: number) => void
}) {
  const settings = useSettings()
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)
  if (!archived.length) return null
  const { shown, hidden: more } = open ? visibleArchived(archived, limit, selectedSessionId) : { shown: [], hidden: 0 }
  // 设置 › 存储 只管本机的会话：远端机器上的不给「在设置里挑着删」
  const local = machineOf(archived[0].id) === 'local'
  return (
    <>
      <div
        data-archived-row
        className="group/archived relative"
        onContextMenu={event => {
          event.preventDefault()
          setMenu({ x: event.clientX, y: event.clientY })
        }}
        onKeyDown={event => {
          if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
          event.preventDefault()
          const rect = event.currentTarget.getBoundingClientRect()
          setMenu({ x: rect.left + 28, y: rect.bottom + 2 })
        }}
      >
        <MoreRow icon label={tr('session.archivedCount', { count: archived.length })} open={open} onClick={onToggle} />
        <button
          type="button"
          aria-haspopup="menu"
          aria-label={tr('archivedDelete.menuLabel')}
          title={tr('archivedDelete.menuLabel')}
          onClick={event => {
            const rect = event.currentTarget.getBoundingClientRect()
            setMenu({ x: rect.left, y: rect.bottom + 4 })
          }}
          className="invisible absolute top-0.5 right-1 flex size-6 items-center justify-center rounded-md text-fg-muted group-focus-within/archived:visible group-hover/archived:visible hover:bg-selected hover:text-fg"
        >
          <Ellipsis size={15} strokeWidth={1.5} />
        </button>
      </div>
      {menu && (
        <ActionMenu
          x={menu.x}
          y={menu.y}
          label={tr('archivedDelete.menuLabel')}
          onClose={() => setMenu(null)}
          actions={[
            {
              label: tr('archivedDelete.menu'),
              icon: Trash2,
              danger: true,
              hint: tr('archivedDelete.menuCount', { count: archived.length }),
              run: () =>
                openArchivedDelete({
                  scope,
                  sessions: archived.map(s => ({ id: s.id, title: s.title, time: s.time })),
                }),
            },
            ...(local
              ? [
                  {
                    label: tr('archivedDelete.pick'),
                    icon: SlidersHorizontal,
                    separator: true,
                    run: () => settings.openSettings('storage'),
                  },
                ]
              : []),
          ]}
        />
      )}
      {shown.map(session => (
        <SessionItem
          key={session.id}
          session={session}
          selected={session.id === selectedSessionId}
          onSelect={onSelectSession}
        />
      ))}
      {more > 0 && (
        <MoreRow
          label={tr('sidebar.tree.more', { count: more })}
          open={false}
          onClick={() => onMore(limit + ARCHIVED_PAGE)}
        />
      )}
    </>
  )
}

/** 对话下面的小字行：「还有 N 个对话 ›」/「收起」文字、「已归档 N 个」图标均与会话标题左侧对齐；已展开多批时右侧并排提供「收起」 */
export function MoreRow({
  label,
  open,
  title,
  onClick,
  onShowAll,
  onCollapse,
  icon,
}: {
  label: string
  open: boolean
  title?: string
  onClick: () => void
  onShowAll?: () => void
  onCollapse?: () => void
  icon?: boolean
}) {
  const button = (
    <button
      type="button"
      aria-expanded={open}
      title={title}
      onClick={event => {
        if (event.shiftKey && onShowAll) onShowAll()
        else onClick()
      }}
      className={cn(
        'flex h-7 min-w-0 shrink-0 items-center rounded-md pr-2.5 pl-[28px] text-left text-meta text-fg-muted hover:bg-hover hover:text-fg',
        onCollapse ? 'flex-1' : 'w-full',
        icon ? 'gap-2.5' : 'gap-1.5',
      )}
    >
      {icon && <Archive size={12} strokeWidth={1.5} className="shrink-0" />}
      <span className="min-w-0 truncate">{label}</span>
      <ChevronRight
        size={12}
        strokeWidth={1.75}
        className={cn('shrink-0 transition-transform duration-150', open && (icon ? 'rotate-90' : '-rotate-90'))}
      />
    </button>
  )
  if (!onCollapse) return button
  return (
    <div data-more-row className="flex min-w-0 items-center gap-0.5">
      {button}
      <button
        type="button"
        data-more-collapse
        onClick={onCollapse}
        className="h-7 shrink-0 rounded-md px-2 text-meta text-fg-faint hover:bg-hover hover:text-fg"
      >
        {tr('sidebar.tree.less')}
      </button>
    </div>
  )
}
