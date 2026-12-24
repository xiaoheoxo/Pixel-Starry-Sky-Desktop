import { useMemo, useRef, useState } from 'react'
import {
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  Ellipsis,
  Folder,
  FolderInput,
  MessageSquare,
  Search,
  Trash2,
} from 'lucide-react'
import type { ProjectRecord } from '@pixelsky/protocol'
import { getLocale, tr, translateMessage } from '@/i18n/core'
import { Button, cn, useToast } from '@/ui'
import { ConfirmDialog } from '@/ui/ConfirmDialog'
import { removeProjects, useEngineState } from '@/features/engine/store'
import { relativeTime } from '@/features/engine/labels'
import { machineOf, useMachines } from '@/features/machines/store'
import {
  GROUP_LIMIT,
  GROUP_MEMBER_LIMIT,
  GROUP_NAME_LIMIT,
  getSidebarPrefs,
  setProjectGroups,
  setSidebarPrefs,
  useSidebarPrefs,
  type ProjectGroup,
} from '@/features/appearance/sidebar'
import { addToGroup, createGroup, groupOf, newGroupId, removeFromGroups } from '@/features/sidebar/projectGroups'
import { usePendingRemoval } from '../usePendingRemoval'
import banner from './project-banner.png'

type Row = ProjectRecord & { count: number; latest: number; group: ProjectGroup | undefined }
const filters = {
  all: () => true,
  empty: (row: Row) => !row.count,
  ungrouped: (row: Row) => !row.group,
  active: (row: Row) => row.count > 0,
}
const sorts = {
  recent: (a: Row, b: Row) => b.latest - a.latest,
  alphabetical: (a: Row, b: Row) => a.name.localeCompare(b.name, getLocale(), { numeric: true }),
  fewest: (a: Row, b: Row) => a.count - b.count,
  most: (a: Row, b: Row) => b.count - a.count,
  added: (a: Row, b: Row) => a.addedAt - b.addedAt,
}
const colors = ['#529577', '#5b88ca', '#cb9750', '#9177c0', '#c47e78']
const control =
  'h-8 rounded-lg border border-line bg-surface px-2 text-meta text-fg outline-none focus:border-accent-line'
const grid =
  'grid grid-cols-[20px_minmax(0,1fr)_16%_11%_12%_28px] items-center gap-3 px-4 @max-[700px]:grid-cols-[20px_minmax(0,1fr)_18%_28px] @max-[500px]:grid-cols-[18px_minmax(0,1fr)_26px] @max-[500px]:gap-2 @max-[500px]:px-2'
const checkbox = 'size-4 cursor-pointer accent-accent'

export function ProjectManagement() {
  const machine = useMachines().currentId
  return <ProjectList key={machine} machine={machine} />
}

function ProjectList({ machine }: { machine: string }) {
  const toast = useToast()
  const projects = useEngineState(s => s.projects)
  const sessions = useEngineState(s => s.sessions)
  const { groups = [] } = useSidebarPrefs()
  const [filter, setFilter] = useState<keyof typeof filters>('all')
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<keyof typeof sorts>('recent')
  const [page, setPage] = useState(1)
  const [size, setSize] = useState(10)
  const [picked, setPicked] = useState(new Set<string>())
  const anchor = useRef<string | null>(null)
  const [dialog, setDialog] = useState<{ kind: 'detail' | 'move' | 'remove'; rows: Row[] } | null>(null)
  const [destination, setDestination] = useState('')
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const { pending, schedule, status, locked } = usePendingRemoval(n => tr('projects.pending', { n }), commitRemoval)

  const rows = useMemo(() => {
    // 归档和置顶会话也计入，避免把有历史记录的项目列为无会话。
    const usage = new Map<string, { count: number; latest: number }>()
    for (const { record } of sessions) {
      const item = usage.get(record.projectId) ?? { count: 0, latest: 0 }
      item.count++
      item.latest = Math.max(item.latest, record.updatedAt)
      usage.set(record.projectId, item)
    }
    const removing = new Set(pending.map(p => p.id))
    return projects
      .filter(p => machineOf(p.id) === machine && !removing.has(p.id))
      .map(p => ({
        ...p,
        group: groupOf(groups, p.id),
        ...(usage.get(p.id) ?? { count: 0, latest: 0 }),
      }))
  }, [projects, sessions, machine, pending, groups])

  const term = query.trim().toLowerCase()
  const matches = rows
    .filter(
      p => filters[filter](p) && (!term || p.name.toLowerCase().includes(term) || p.path.toLowerCase().includes(term)),
    )
    .sort(sorts[sort])
  const totalPages = size ? Math.max(1, Math.ceil(matches.length / size)) : 1
  const current = Math.min(page, totalPages)
  const start = (current - 1) * size
  const visible = size ? matches.slice(start, start + size) : matches
  const selected = matches.filter(p => picked.has(p.id))
  const checked = visible.filter(p => picked.has(p.id)).length
  const newName = Array.from(name.trim()).slice(0, GROUP_NAME_LIMIT).join('')

  function clearSelection() {
    setPicked(new Set())
    anchor.current = null
  }
  function search(next: keyof typeof filters, value = '') {
    setFilter(next)
    setQuery(value)
    setPage(1)
    clearSelection()
  }
  function select(items: Row[], on: boolean) {
    const next = new Set(picked)
    for (const row of items) {
      if (on) next.add(row.id)
      else next.delete(row.id)
    }
    setPicked(next)
  }
  function toggle(row: Row, shift: boolean) {
    const from = matches.findIndex(p => p.id === anchor.current)
    const to = matches.indexOf(row)
    const items = shift && from >= 0 ? matches.slice(Math.min(from, to), Math.max(from, to) + 1) : [row]
    select(items, !picked.has(row.id))
    anchor.current = row.id
  }

  function open(kind: 'detail' | 'move' | 'remove', items: Row[]) {
    setDestination(groups[0]?.id ?? '')
    setName('')
    setError('')
    setDialog({ kind, rows: items })
  }

  function move(items: Row[]) {
    const before = getSidebarPrefs()
    const previous = before.groups ?? []
    const ids = items.map(item => item.id)
    const target =
      destination === '__new' ? previous.find(g => g.name === newName) : previous.find(g => g.id === destination)
    if ((destination && destination !== '__new' && !target) || ids.some(id => !projects.some(p => p.id === id))) {
      setError(tr('projects.changed'))
      return
    }
    let next: ProjectGroup[]
    if (target) next = addToGroup(previous, target.id, ids)
    else if (destination === '__new') next = createGroup(previous, { id: newGroupId(), name: newName }, ids)
    else next = removeFromGroups(previous, ids)
    if (next.length > GROUP_LIMIT || next.some(group => group.projects.length > GROUP_MEMBER_LIMIT)) {
      setError(tr('projects.groupLimit'))
      return
    }
    setProjectGroups(next)
    const moved = getSidebarPrefs()
    setDialog(null)
    clearSelection()
    toast(
      tr('projects.moved', { n: ids.length, name: target?.name || (destination ? newName : tr('projects.ungrouped')) }),
      {
        duration: 7000,
        action: {
          label: tr('channelSettings.undo'),
          run: () => {
            const current = getSidebarPrefs()
            if (JSON.stringify([current.groups, current.pinned]) !== JSON.stringify([moved.groups, moved.pinned])) {
              toast(tr('projects.changed'))
              return
            }
            setSidebarPrefs({ groups: before.groups, pinned: before.pinned })
          },
        },
      },
    )
  }

  async function commitRemoval(items: Row[]) {
    let result
    try {
      result = await removeProjects(items.map(({ id, name, path, count }) => ({ id, name, path, count })))
    } catch (e) {
      const message = tr('projects.failed') + ' · ' + translateMessage(e instanceof Error ? e.message : String(e))
      setError(message)
      toast(message)
      return
    }
    const { ids, changed } = result
    if (ids.length) {
      const removed = new Set(ids)
      const prefs = getSidebarPrefs()
      setSidebarPrefs({
        groups: removeFromGroups(prefs.groups ?? [], ids),
        pinned: prefs.pinned?.filter(id => !removed.has(id)),
        order: prefs.order?.filter(id => !removed.has(id)),
        collapsed: prefs.collapsed?.filter(id => !removed.has(id)),
      })
    }
    if (changed.length) {
      const message = tr('projects.failed') + ' · ' + changed.join('、') + ' · ' + tr('projects.changed')
      setError(message)
      toast(message)
    } else toast(tr('projects.removed', { n: ids.length }))
  }

  const withSessions = dialog?.rows.filter(row => row.count).length ?? 0
  const detail = dialog?.rows[0]
  return (
    <>
      {status}
      <div className="relative mb-5 flex min-h-[126px] flex-col justify-center overflow-hidden rounded-xl bg-[#e7f5ee] px-6 py-3 text-[#184d3d] @max-[520px]:px-4">
        <img
          src={banner}
          alt=""
          className="pointer-events-none absolute inset-y-0 right-0 h-full max-w-none @max-[900px]:[mask-image:linear-gradient(90deg,transparent_48%,black)] @max-[600px]:opacity-25"
        />
        <strong className="relative text-ui">
          <b className="mr-2 text-[34px] tracking-tight">{rows.length}</b>
          {tr('projects.total')}
        </strong>
        <div className="relative mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-meta text-[#48685b]">
          {tr('projects.emptyCount', { n: rows.filter(filters.empty).length })}
          <button
            type="button"
            className="flex items-center gap-1 font-semibold text-[#16674d] hover:underline"
            onClick={() => search('empty')}
          >
            {tr('projects.viewEmpty')} <ArrowRight size={15} />
          </button>
        </div>
      </div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1">
          {(Object.keys(filters) as (keyof typeof filters)[]).map(key => (
            <button
              key={key}
              type="button"
              aria-pressed={filter === key}
              className={cn(
                'rounded-lg px-2.5 py-1.5 text-meta',
                filter === key ? 'bg-accent-soft font-semibold text-accent-fg' : 'text-fg-secondary hover:bg-hover',
              )}
              onClick={() => search(key)}
            >
              {tr(`projects.${key}`)}{' '}
              <span className="ml-1 text-label tabular-nums opacity-80">{rows.filter(filters[key]).length}</span>
            </button>
          ))}
        </div>
        <div className="flex min-w-0 flex-1 items-center justify-end gap-2 @max-[780px]:basis-full">
          <label
            className={cn(
              control,
              'flex min-w-0 flex-1 items-center gap-2 text-fg-muted focus-within:border-accent-line @min-[780px]:max-w-60',
            )}
          >
            <Search size={15} className="shrink-0" />
            <input
              type="search"
              aria-label={tr('projects.search')}
              placeholder={tr('projects.search')}
              value={query}
              onChange={e => search(filter, e.target.value)}
              className="min-w-0 flex-1 text-fg outline-none"
            />
          </label>
          <select
            aria-label={tr('projects.sort')}
            value={sort}
            className={control}
            onChange={e => {
              setSort(e.target.value as keyof typeof sorts)
              setPage(1)
              anchor.current = null
            }}
          >
            {(Object.keys(sorts) as (keyof typeof sorts)[]).map(key => (
              <option key={key} value={key}>
                {tr(`projects.${key}`)}
              </option>
            ))}
          </select>
        </div>
      </div>
      {error && !dialog && (
        <p role="alert" className="mb-2 text-meta break-words text-danger">
          {error}
        </p>
      )}
      <div className="overflow-hidden rounded-xl border border-line bg-surface text-meta">
        <div
          className={cn(
            'min-h-11 text-fg-muted',
            selected.length
              ? 'flex flex-wrap items-center gap-3 bg-accent-soft px-4 py-1 text-accent-fg'
              : cn(grid, 'bg-subtle'),
          )}
        >
          <input
            type="checkbox"
            aria-label={tr('projects.selectPage')}
            className={checkbox}
            disabled={!visible.length || locked}
            checked={!!visible.length && checked === visible.length}
            ref={el => {
              if (el) el.indeterminate = checked > 0 && checked < visible.length
            }}
            onChange={e => select(visible, e.target.checked)}
          />
          {selected.length ? (
            <>
              <b>{tr('projects.selected', { n: selected.length })}</b>
              {selected.length < matches.length && (
                <button className="hover:underline" onClick={() => select(matches, true)}>
                  {tr('projects.selectAll', { n: matches.length })}
                </button>
              )}
              <span className="flex-1" />
              <Button icon={FolderInput} onClick={() => open('move', selected)}>
                {tr('projects.move')}
              </Button>
              <Button icon={Trash2} className="text-danger" onClick={() => open('remove', selected)}>
                {tr('projects.remove')}
              </Button>
              <Button variant="ghost" onClick={clearSelection}>
                {tr('customApi.cancel')}
              </Button>
            </>
          ) : (
            <>
              <span>{tr('project.name')}</span>
              <span className="@max-[700px]:hidden">{tr('projects.group')}</span>
              <span className="@max-[500px]:hidden">{tr('projects.sessions')}</span>
              <span className="@max-[700px]:hidden">{tr('projects.recent')}</span>
            </>
          )}
        </div>

        {visible.map(row => {
          const color = row.group ? colors[groups.indexOf(row.group) % colors.length] : '#9baaa4'
          return (
            <div
              key={row.id}
              className={cn(
                grid,
                'min-h-16 border-t border-line-subtle py-2',
                picked.has(row.id) ? 'bg-accent-soft' : 'hover:bg-hover',
                !locked && 'cursor-pointer',
              )}
              onClick={e => {
                if (!locked) toggle(row, e.shiftKey)
              }}
            >
              <input
                type="checkbox"
                aria-label={tr('projects.select', { name: row.name })}
                checked={picked.has(row.id)}
                disabled={locked}
                readOnly
                className={checkbox}
              />
              <div className="flex min-w-0 items-center gap-3">
                <Folder
                  size={28}
                  strokeWidth={1.4}
                  color={color}
                  fill={color}
                  fillOpacity={0.22}
                  className="shrink-0 @max-[500px]:hidden"
                />
                <div className="min-w-0" title={row.path}>
                  <div className="truncate text-ui font-semibold text-fg">{row.name}</div>
                  <div className="mt-0.5 truncate text-label text-fg-muted">{row.path}</div>
                  <div className="mt-0.5 truncate text-label text-fg-muted @min-[700px]:hidden">
                    {row.group?.name || tr('projects.ungrouped')} · {row.latest ? relativeTime(row.latest) : '—'}
                    <span className="@min-[500px]:hidden"> · {tr('projects.count', { n: row.count })}</span>
                  </div>
                </div>
              </div>
              <div className="truncate text-fg-muted @max-[700px]:hidden">
                {row.group ? (
                  <span className="inline-flex max-w-full items-center gap-1.5 rounded-md bg-subtle px-2 py-1 text-label text-fg-secondary">
                    <i className="size-2 shrink-0 rounded-full" style={{ backgroundColor: color }} />
                    <span className="truncate">{row.group.name}</span>
                  </span>
                ) : (
                  tr('projects.ungrouped')
                )}
              </div>
              <span className="flex items-center gap-1.5 text-fg-muted tabular-nums @max-[500px]:hidden">
                {row.count ? (
                  <>
                    <MessageSquare size={14} />
                    {row.count}
                  </>
                ) : (
                  tr('projects.empty')
                )}
              </span>
              <span className="truncate text-fg-muted @max-[700px]:hidden">
                {row.latest ? relativeTime(row.latest) : '—'}
              </span>
              <button
                aria-label={tr('projects.more', { name: row.name })}
                className="grid size-7 place-items-center rounded-md text-fg-muted hover:bg-subtle hover:text-fg"
                disabled={locked}
                onClick={e => {
                  e.stopPropagation()
                  open('detail', [row])
                }}
              >
                <Ellipsis size={16} />
              </button>
            </div>
          )
        })}
        {!visible.length && (
          <div className="p-6 text-center text-fg-muted">
            {tr('projects.noRows')}
            {(term || filter !== 'all') && (
              <Button className="mx-auto mt-2" onClick={() => search('all')}>
                {tr('projects.reset')}
              </Button>
            )}
          </div>
        )}
      </div>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-meta text-fg-muted">
        <span>
          {tr('projects.range', {
            start: matches.length ? start + 1 : 0,
            end: start + visible.length,
            n: matches.length,
          })}
        </span>
        <div className="flex flex-wrap items-center gap-1">
          <select
            className={control}
            value={size}
            aria-label={tr('projects.size')}
            onChange={e => {
              setSize(Number(e.target.value))
              setPage(1)
            }}
          >
            {[10, 20, 50, 0].map(n => (
              <option key={n} value={n}>
                {n ? tr('projects.perPage', { n }) : tr('projects.all')}
              </option>
            ))}
          </select>
          <button
            aria-label={tr('projects.prev')}
            disabled={current === 1}
            className="p-1.5 disabled:opacity-35"
            onClick={() => setPage(current - 1)}
          >
            <ChevronLeft size={15} />
          </button>
          {Array.from({ length: totalPages }, (_, i) => i + 1).map(n => {
            const distance = Math.abs(n - current)
            if (n !== 1 && n !== totalPages && distance > 1) return distance === 2 ? <span key={n}>…</span> : null
            return (
              <button
                key={n}
                aria-current={current === n ? 'page' : undefined}
                className={cn(
                  'h-8 min-w-8 rounded-md px-1',
                  current === n ? 'bg-accent-soft font-medium text-accent-fg' : 'hover:bg-hover',
                )}
                onClick={() => setPage(n)}
              >
                {n}
              </button>
            )
          })}
          <button
            aria-label={tr('projects.next')}
            disabled={current === totalPages}
            className="p-1.5 disabled:opacity-35"
            onClick={() => setPage(current + 1)}
          >
            <ChevronRight size={15} />
          </button>
        </div>
      </div>
      {dialog && detail && (
        <ConfirmDialog
          busy={false}
          title={
            dialog.kind === 'detail'
              ? detail.name
              : tr(dialog.kind === 'move' ? 'projects.moveTitle' : 'projects.removeTitle', { n: dialog.rows.length })
          }
          cancelLabel={tr('customApi.cancel')}
          onCancel={() => {
            setDialog(null)
            setError('')
          }}
          error={error}
          danger={dialog.kind === 'remove'}
          extra={
            dialog.kind === 'detail'
              ? { label: tr('projects.remove'), onClick: () => open('remove', dialog.rows) }
              : undefined
          }
          confirmLabel={tr(
            dialog.kind === 'detail'
              ? 'projects.move'
              : dialog.kind === 'move'
                ? 'projects.moveConfirm'
                : 'projects.removeConfirm',
          )}
          confirmDisabled={dialog.kind === 'move' && destination === '__new' && !newName}
          onConfirm={() => {
            if (dialog.kind === 'detail') open('move', dialog.rows)
            else if (dialog.kind === 'move') move(dialog.rows)
            else {
              schedule(dialog.rows)
              clearSelection()
              setDialog(null)
            }
          }}
          description={
            dialog.kind === 'detail' ? (
              <>
                <p className="select-text break-all">{detail.path}</p>
                <p className="mt-2">
                  {detail.group?.name || tr('projects.ungrouped')} · {tr('projects.count', { n: detail.count })}
                </p>
              </>
            ) : dialog.kind === 'move' ? (
              <div className="grid gap-3">
                <p>{tr('projects.moveHint')}</p>
                <select
                  className={control}
                  aria-label={tr('projects.group')}
                  value={destination}
                  onChange={e => {
                    setError('')
                    setDestination(e.target.value)
                  }}
                >
                  <option value="">{tr('projects.ungrouped')}</option>
                  {groups.map(g => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                  <option value="__new">{tr('projectImport.newGroup')}</option>
                </select>
                {destination === '__new' && (
                  <input
                    autoFocus
                    aria-label={tr('projectImport.groupName')}
                    placeholder={tr('projectImport.groupName')}
                    maxLength={GROUP_NAME_LIMIT}
                    className={control}
                    value={name}
                    onChange={e => setName(e.target.value)}
                  />
                )}
              </div>
            ) : (
              <>
                <p>{tr('projects.removeHint')}</p>
                {withSessions > 0 && <p className="mt-2 text-danger">{tr('projects.warning', { n: withSessions })}</p>}
                <div className="mt-3 max-h-52 overflow-y-auto rounded-lg bg-subtle p-2">
                  {dialog.rows.map(p => (
                    <div key={p.id} title={p.path} className="truncate px-1 py-0.5">
                      {p.name}
                      {p.count > 0 && ' · ' + tr('projects.count', { n: p.count })}
                    </div>
                  ))}
                </div>
              </>
            )
          }
        />
      )}
    </>
  )
}
