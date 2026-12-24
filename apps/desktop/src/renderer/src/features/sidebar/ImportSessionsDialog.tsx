// 项目菜单「导入对话 ›」点了某个工具之后的选择框：顶上是设置 › 项目那排工具卡片（这里数对话，点了换工具），
// 下面是这个项目文件夹里该工具的对话，勾选几个一起导入。导入规则同「接着会话」：正开着的复制一份，原对话不动
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, Minus, Search, X } from 'lucide-react'
import type { NativeSessionSummary } from '@pixelsky/protocol'
import { useI18n } from '@/i18n/I18nProvider'
import { tr, translateMessage } from '@/i18n/core'
import { Button, IconButton, Segmented, Spinner, cn, useToast, useRestoreFocus } from '@/ui'
import { relativeTime } from '@/features/engine/labels'
import { unreadableText } from '@/features/resume/model'
import type { ResumeEngine } from '@/features/resume/store'
import { ToolCard } from '@/features/settings/projects/ToolCard'
import type { Project } from '@/data'
import {
  SESSION_TOOLS,
  UNSUPPORTED_TOOLS,
  importSessions,
  isImported,
  readProjectSessions,
  selectState,
  sessionCounts,
  toggleAll,
  visibleRows,
  type ImportFilter,
  type ToolSessions,
} from './sessionImport'

type Sessions = Record<ResumeEngine, ToolSessions> | null

const checkbox = (state: 'on' | 'some' | 'off', disabled = false) => (
  <span
    className={cn(
      'grid size-4 shrink-0 place-items-center rounded border-[1.5px]',
      state === 'off' ? 'border-line-strong' : 'border-accent bg-accent text-accent-on',
      disabled && 'opacity-35',
    )}
  >
    {state === 'on' && <Check size={11} strokeWidth={3.2} />}
    {state === 'some' && <Minus size={11} strokeWidth={3.2} />}
  </span>
)

export function ImportSessionsDialog({
  project,
  engine: initialEngine,
  sessions: initial,
  onSessions,
  onClose,
}: {
  project: Pick<Project, 'id' | 'name' | 'path' | 'folders'>
  /** 二级菜单里点的工具；「全部工具…」传第一个有对话的 */
  engine: ResumeEngine
  /** 菜单打开时已经读好的（还在读为 null，这里接着读） */
  sessions: Sessions
  /** 读到 / 导入之后把新的结果交回去，菜单下次打开计数就是新的 */
  onSessions?: (sessions: Sessions) => void
  onClose: () => void
}) {
  useI18n()
  const toast = useToast()
  const titleId = useId()
  const dialog = useRef<HTMLDivElement>(null)
  const [sessions, setSessions] = useState<Sessions>(initial)
  const [engine, setEngine] = useState(initialEngine)
  const [filter, setFilter] = useState<ImportFilter>('new')
  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [showUnsupported, setShowUnsupported] = useState(false)
  const [progress, setProgress] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(initial ? 0 : 1)
  const busy = progress !== null
  useRestoreFocus(true)

  // 菜单里还没读完、或者点了「重新扫描」：读一遍
  useEffect(() => {
    if (!attempt) return
    let dead = false
    setSessions(null)
    void readProjectSessions(project.id).then(next => {
      if (dead) return
      setSessions(next)
      onSessions?.(next)
    })
    return () => {
      dead = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt, project.id])

  const current = sessions?.[engine] ?? null
  const rows = useMemo(() => visibleRows(current?.rows ?? [], filter, query), [current, filter, query])
  const all = selectState(rows, picked)
  const pickedRows = (current?.rows ?? []).filter(r => picked.has(r.id) && !isImported(r))
  const anyLive = pickedRows.some(r => r.live === 'terminal' || r.live === 'other')

  const switchTool = (id: ResumeEngine): void => {
    if (busy || id === engine) return
    setEngine(id)
    setPicked(new Set())
    setError(null)
  }

  const toggle = (row: NativeSessionSummary): void => {
    if (busy || isImported(row)) return
    setPicked(previous => {
      const next = new Set(previous)
      if (next.has(row.id)) next.delete(row.id)
      else next.add(row.id)
      return next
    })
  }

  const submit = async (): Promise<void> => {
    if (busy || !pickedRows.length || !sessions) return
    setError(null)
    setProgress(0)
    const tool = engine
    try {
      const outcome = await importSessions(project.id, tool, pickedRows, i => setProgress(i))
      const owner = new Map(outcome.done.map(d => [d.id, d.sessionId]))
      const next: Sessions = {
        ...sessions,
        [tool]: {
          ...sessions[tool],
          rows: (sessions[tool].rows ?? []).map(r => (owner.has(r.id) ? { ...r, ownerId: owner.get(r.id)! } : r)),
        },
      }
      setSessions(next)
      onSessions?.(next)
      setPicked(new Set(outcome.failed.map(f => f.id)))
      const name = SESSION_TOOLS.find(t => t.id === tool)!.name
      if (outcome.failed.length) {
        if (outcome.done.length)
          toast(tr('sessionImport.done', { n: outcome.done.length, tool: name, name: project.name }))
        setError(
          tr('sessionImport.failed', {
            n: outcome.failed.length,
            error: translateMessage(outcome.failed[0].error),
          }),
        )
      } else {
        toast(tr('sessionImport.done', { n: outcome.done.length, tool: name, name: project.name }))
        onClose()
      }
    } finally {
      setProgress(null)
    }
  }

  // Esc 关掉（导入中不关）；Tab 留在框里
  const latest = useRef({ busy, onClose })
  latest.current = { busy, onClose }
  useEffect(() => {
    const key = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !event.isComposing) {
        event.preventDefault()
        event.stopPropagation()
        if (!latest.current.busy) latest.current.onClose()
      }
      if (event.key === 'Tab') {
        const items = [
          ...(dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled)') ?? []),
        ]
        const first = items[0],
          last = items.at(-1)
        if (!first) return
        if (event.shiftKey && (document.activeElement === first || !dialog.current?.contains(document.activeElement))) {
          event.preventDefault()
          last?.focus()
        } else if (
          !event.shiftKey &&
          (document.activeElement === last || !dialog.current?.contains(document.activeElement))
        ) {
          event.preventDefault()
          first.focus()
        }
      }
    }
    document.addEventListener('keydown', key, true)
    return () => document.removeEventListener('keydown', key, true)
  }, [])

  const extra = project.folders?.length ?? 0
  return createPortal(
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-scrim p-4"
      onMouseDown={event => {
        if (event.target === event.currentTarget && !busy) onClose()
      }}
    >
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-session-import
        className="pop-in flex max-h-full w-full max-w-3xl flex-col rounded-xl border border-line-card bg-popover text-fg shadow-popover outline-none @container"
      >
        <div className="flex shrink-0 items-start gap-2 px-5 pt-4">
          <div className="min-w-0 flex-1">
            <h3 id={titleId} className="truncate text-section font-semibold">
              {tr('sessionImport.title', { name: project.name })}
            </h3>
            {project.path && (
              <p className="mt-0.5 truncate font-mono text-label text-fg-muted" title={project.path}>
                {project.path}
                {extra > 0 && <span className="ml-2 font-sans">{tr('sessionImport.extraFolders', { n: extra })}</span>}
              </p>
            )}
          </div>
          <IconButton icon={X} label={tr('resume.close')} disabled={busy} onClick={onClose} />
        </div>

        <div className="mt-3 flex shrink-0 items-baseline justify-between px-5 pb-2">
          <span className="text-label font-medium text-fg-muted">{tr('projectImport.fromTools')}</span>
          <button
            type="button"
            disabled={busy || !sessions}
            onClick={() => setAttempt(n => n + 1)}
            className="text-label text-accent-fg hover:underline disabled:opacity-45"
          >
            {tr('projectImport.rescan')}
          </button>
        </div>
        <div className="grid shrink-0 grid-cols-4 gap-2 px-5 @max-[640px]:grid-cols-2">
          {SESSION_TOOLS.map(tool => {
            const got = sessions?.[tool.id]
            if (!got)
              return (
                <ToolCard key={tool.id} id={tool.id} name={tool.name} reading>
                  {tr('projectImport.reading')}
                </ToolCard>
              )
            const { total, fresh } = sessionCounts(got.rows ?? [])
            if (!total)
              return (
                <ToolCard key={tool.id} id={tool.id} name={tool.name}>
                  <span title={got.error ? translateMessage(got.error) : undefined}>
                    {tr(got.error ? 'sessionImport.unreadable' : 'sessionImport.none')}
                  </span>
                </ToolCard>
              )
            return (
              <ToolCard
                key={tool.id}
                id={tool.id}
                name={tool.name}
                on={tool.id === engine}
                disabled={busy}
                onPress={() => switchTool(tool.id)}
              >
                {tr('sessionImport.total', { n: total })} ·{' '}
                {fresh ? (
                  <span className="text-accent-fg">{tr('sessionImport.fresh', { n: fresh })}</span>
                ) : (
                  tr('sessionImport.allDone')
                )}
              </ToolCard>
            )
          })}
          {showUnsupported &&
            UNSUPPORTED_TOOLS.map(tool => (
              <ToolCard key={tool.id} id={tool.id} name={tool.name}>
                {tr('sessionImport.unsupported')}
              </ToolCard>
            ))}
        </div>
        {!showUnsupported && (
          <button
            type="button"
            onClick={() => setShowUnsupported(true)}
            className="mx-5 mt-1.5 self-start text-label text-fg-faint hover:text-fg-muted hover:underline"
          >
            {tr('sessionImport.showUnsupported', { n: UNSUPPORTED_TOOLS.length })}
          </button>
        )}

        <div className="flex shrink-0 items-center gap-2 px-5 pt-3 pb-2">
          <label className="flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-md border border-line px-2.5 focus-within:border-accent-line">
            <Search size={14} className="shrink-0 text-fg-faint" />
            <input
              autoFocus
              value={query}
              maxLength={200}
              aria-label={tr('resume.searchLabel')}
              placeholder={tr('resume.search')}
              onChange={e => setQuery(e.target.value)}
              className="min-w-0 flex-1 bg-transparent text-ui text-fg outline-none placeholder:text-fg-faint"
            />
          </label>
          <Segmented
            label={tr('projectImport.filter')}
            value={filter}
            onChange={setFilter}
            options={[
              { value: 'new', label: tr('sessionImport.filterNew') },
              { value: 'all', label: tr('sessionImport.filterAll') },
            ]}
          />
        </div>

        <div className="mx-5 min-h-44 flex-1 overflow-y-auto rounded-lg border border-line-subtle [scrollbar-width:thin]">
          <div className="sticky top-0 z-[1] grid h-8 grid-cols-[28px_1fr_96px_104px] items-center gap-2 border-b border-line-subtle bg-popover px-3 text-label text-fg-faint">
            <button
              type="button"
              aria-label={tr('sessionImport.selectAll')}
              aria-pressed={all === 'all'}
              disabled={busy || !rows.some(r => !isImported(r))}
              onClick={() => setPicked(toggleAll(rows, picked))}
              className="disabled:opacity-45"
            >
              {checkbox(all === 'all' ? 'on' : all === 'some' ? 'some' : 'off')}
            </button>
            <span>{tr('sessionImport.col.session')}</span>
            <span>{tr('sessionImport.col.latest')}</span>
            <span>{tr('sessionImport.col.status')}</span>
          </div>
          {!current ? (
            <div role="status" className="flex items-center justify-center gap-2 px-4 py-10 text-ui text-fg-muted">
              <Spinner size={14} />
              {tr('resume.loading')}
            </div>
          ) : current.error && !current.rows?.length ? (
            <div role="alert" className="px-4 py-10 text-center text-ui text-fg-muted">
              {unreadableText(engine, current.error)}
            </div>
          ) : !rows.length ? (
            <div role="status" className="px-4 py-10 text-center text-ui text-fg-faint">
              {query.trim()
                ? tr('resume.noMatch')
                : current.rows?.length
                  ? tr('sessionImport.noneLeft')
                  : tr('sessionImport.empty')}
            </div>
          ) : (
            rows.map(row => {
              const done = isImported(row),
                on = picked.has(row.id)
              const title = row.title || row.firstPrompt || tr('sessionImport.untitled')
              const last = row.lastPrompt ?? (row.firstPrompt !== title ? row.firstPrompt : '')
              return (
                <button
                  key={row.id}
                  type="button"
                  role="checkbox"
                  aria-checked={on}
                  disabled={busy || done}
                  data-session-import-row={row.id}
                  onClick={() => toggle(row)}
                  className={cn(
                    'grid min-h-12 w-full grid-cols-[28px_1fr_96px_104px] items-center gap-2 border-b border-line-subtle px-3 py-1.5 text-left last:border-b-0',
                    done ? 'cursor-default' : 'hover:bg-hover',
                  )}
                >
                  {checkbox(on ? 'on' : 'off', done)}
                  <span className="min-w-0">
                    <span className={cn('block truncate text-ui font-medium', done && 'text-fg-muted')}>{title}</span>
                    {(last || row.subdir) && (
                      <span className="block truncate text-label text-fg-muted">
                        {row.subdir && <span className="mr-1.5 font-mono">{row.subdir}</span>}
                        {last && tr('resume.last', { text: last })}
                      </span>
                    )}
                  </span>
                  <span className="text-label text-fg-muted tabular-nums">{relativeTime(row.updatedAt)}</span>
                  <span className="min-w-0">
                    {done ? (
                      <span className="rounded-full border border-accent-line px-1.5 text-[11px] leading-[18px] text-accent-fg">
                        {tr('sessionImport.imported')}
                      </span>
                    ) : row.live ? (
                      <span className="block truncate rounded-full border border-warn/40 px-1.5 text-[11px] leading-[18px] text-warn-fg">
                        {tr(
                          row.live === 'terminal'
                            ? 'resume.live.terminal'
                            : row.live === 'other'
                              ? 'resume.live.other'
                              : 'resume.live.maybe',
                        )}
                      </span>
                    ) : null}
                  </span>
                </button>
              )
            })
          )}
        </div>

        {error && (
          <p role="alert" className="mx-5 mt-2 shrink-0 break-words text-meta text-danger">
            {error}
          </p>
        )}
        <div className="flex shrink-0 items-center gap-2 px-5 pt-3 pb-4">
          <span className="min-w-0 flex-1 truncate text-meta text-fg-muted">
            {busy
              ? tr('sessionImport.progress', { i: Math.min(progress + 1, pickedRows.length), n: pickedRows.length })
              : pickedRows.length
                ? tr(anyLive ? 'sessionImport.pickedLive' : 'sessionImport.picked', { n: pickedRows.length })
                : tr('sessionImport.hint')}
          </span>
          <Button disabled={busy} onClick={onClose}>
            {tr('projectImport.cancel')}
          </Button>
          <Button variant="primary" disabled={busy || !pickedRows.length} onClick={() => void submit()}>
            {busy && <Spinner size={12} />}
            {pickedRows.length
              ? tr('sessionImport.confirm', { n: pickedRows.length })
              : tr('sessionImport.confirmNone')}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
