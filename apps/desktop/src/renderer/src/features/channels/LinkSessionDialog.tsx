// 频道右侧「关联对话 → 添加」弹窗：按最近对话、按项目、搜索挑选已有对话（只保留标题和简要信息）
import { useMemo, useState } from 'react'
import { Check, Search } from 'lucide-react'
import { useI18n } from '@/i18n/I18nProvider'
import { tr, translateMessage } from '../../i18n/core'
import { cn, EngineIcon, Select } from '@/ui'
import { ConfirmDialog } from '@/ui/ConfirmDialog'
import { useEngineState } from '@/features/engine'
import { relativeTime } from '@/features/engine/labels'
import { machineOf } from '@/features/machines/store'
import type { Channel } from '@/data/types'
import { linkableSessions } from './sessionPick'
import { channelActions } from './store'

export function LinkSessionDialog({ channel, onClose }: { channel: Channel; onClose: () => void }) {
  useI18n()
  const sessions = useEngineState(s => s.sessions)
  const projects = useEngineState(s => s.projects)
  const engines = useEngineState(s => s.engines)
  const currentProject = useEngineState(s => s.currentProjectId)

  const localProjects = useMemo(() => projects.filter(p => machineOf(p.id) === 'local'), [projects])
  const defaultProject =
    localProjects.find(p => p.id === channel.projectId)?.id ??
    localProjects.find(p => p.id === currentProject)?.id ??
    localProjects[0]?.id ??
    ''

  const [mode, setMode] = useState<'recent' | 'project'>('recent')
  const [projectId, setProjectId] = useState(defaultProject)
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const list = useMemo(
    () =>
      linkableSessions({
        sessions,
        projects,
        linkedIds: channel.linkedSessions ?? [],
        projectId: mode === 'project' ? projectId || null : null,
        query,
        machineOf,
      }),
    [sessions, projects, channel.linkedSessions, mode, projectId, query],
  )

  const engineName = (id: string) => engines.find(e => e.id === id)?.name ?? id
  const toggle = (id: string) => {
    setSelected(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const submit = () => {
    if (busy || !selected.size) return
    setBusy(true)
    setError(null)
    channelActions
      .linkSessions(channel.id, [...selected])
      .then(onClose)
      .catch(e => {
        setError(translateMessage((e as Error)?.message ?? String(e)))
        setBusy(false)
      })
  }

  return (
    <ConfirmDialog
      title={tr('channels.linkDialog.title', { name: channel.name })}
      confirmLabel={tr('channels.linkDialog.confirm')}
      cancelLabel={tr('channels.dialog.cancel')}
      busy={busy}
      error={error}
      confirmDisabled={!selected.size}
      dirty={selected.size > 0}
      onConfirm={submit}
      onCancel={onClose}
      description={
        <div data-link-session-dialog className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-md border border-line-subtle bg-subtle p-0.5">
              {(['recent', 'project'] as const).map(m => (
                <button
                  key={m}
                  type="button"
                  aria-pressed={mode === m}
                  onClick={() => setMode(m)}
                  className={cn(
                    'rounded px-2.5 py-1 text-meta transition-colors',
                    mode === m ? 'bg-surface font-medium text-fg shadow-xs' : 'text-fg-muted hover:text-fg',
                  )}
                >
                  {tr(m === 'recent' ? 'channels.linkDialog.recent' : 'channels.linkDialog.byProject')}
                </button>
              ))}
            </div>
            {mode === 'project' && localProjects.length > 0 && (
              <Select
                label={tr('channels.linkDialog.byProject')}
                value={projectId}
                options={localProjects.map(p => ({ value: p.id, label: p.name }))}
                onChange={setProjectId}
                className="h-7 min-w-0 flex-1"
              />
            )}
          </div>
          <label className="flex h-8 min-w-0 items-center gap-2 rounded-md border border-line bg-surface px-2.5 text-fg-muted focus-within:border-accent-line">
            <Search size={14} strokeWidth={1.5} className="shrink-0" />
            <input
              type="search"
              value={query}
              maxLength={200}
              onChange={e => setQuery(e.target.value)}
              aria-label={tr('channels.linkDialog.search')}
              placeholder={tr('channels.linkDialog.search')}
              className="min-w-0 flex-1 bg-transparent text-list text-fg outline-none placeholder:text-fg-faint"
            />
          </label>
          {list.length === 0 ? (
            <p className="px-1 py-3 text-meta text-fg-faint">{tr('channels.linkDialog.empty')}</p>
          ) : (
            <div
              role="listbox"
              aria-multiselectable="true"
              className="-mx-1 flex max-h-[260px] flex-col gap-0.5 overflow-y-auto px-1 [scrollbar-width:thin]"
            >
              {list.map(item => {
                const checked = item.linked || selected.has(item.id)
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="option"
                    aria-selected={checked}
                    aria-disabled={item.linked || undefined}
                    disabled={item.linked}
                    onClick={() => toggle(item.id)}
                    className={cn(
                      'flex min-h-9 w-full items-center gap-2 rounded-md border px-2 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-composer-ring',
                      selected.has(item.id) ? 'border-accent-line bg-accent-soft' : 'border-transparent',
                      item.linked ? 'cursor-default opacity-55' : !selected.has(item.id) && 'hover:bg-hover',
                    )}
                  >
                    <span
                      className={cn(
                        'flex size-4 shrink-0 items-center justify-center rounded border',
                        checked ? 'border-accent bg-accent text-accent-on' : 'border-line bg-surface',
                      )}
                    >
                      {checked && <Check size={11} strokeWidth={2.5} />}
                    </span>
                    <EngineIcon engine={item.engine} size={14} />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-list text-fg">{item.title}</span>
                      <span className="truncate text-meta text-fg-faint">
                        {[engineName(item.engine), item.project, relativeTime(item.updatedAt)]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                    </span>
                    {item.linked && (
                      <span className="shrink-0 rounded-md bg-subtle px-1.5 text-meta text-fg-muted">
                        {tr('channels.linkDialog.added')}
                      </span>
                    )}
                  </button>
                )
              })}
            </div>
          )}
          <p className="px-1 text-meta text-fg-faint">
            {selected.size > 0
              ? tr('channels.linkDialog.selected', { count: selected.size })
              : tr('channels.linkDialog.hint')}
          </p>
        </div>
      }
    />
  )
}
