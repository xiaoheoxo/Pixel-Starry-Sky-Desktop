import { useEffect, useState } from 'react'
import {
  AppWindow,
  ChevronDown,
  FileJson,
  ListFilter,
  Plus,
  Search,
  Server as ServerIcon,
  Upload,
  X,
} from 'lucide-react'
import { MCP_ENGINES, type ExtensionEngine } from '@pixelsky/protocol'
import { Button, cn, Popover, PopoverItem, Segmented, useToast } from '@/ui'
import { ConfirmDialog } from '@/ui/ConfirmDialog'
import { translateMessage } from '@/i18n/core'
import { useEngineState } from '@/features/engine'
import type { ActiveWorkspace } from '@/features/editor/target'
import { useMachines } from '@/features/machines/store'
import { usePackState } from '@/features/extpacks/store'
import { useConnectorActions } from '@/features/panel/connectors/useConnectors'
import { useSettingsWorkspace } from '../useSettingsWorkspace'
import { SettingsActions } from '../SettingRow'
import { useI18n } from '@/i18n/I18nProvider'
import { ExtensionForm, type FormTarget } from '../plugins/ExtensionForm'
import { ImportApps } from '../plugins/ImportApps'
import { SubmitDialog } from '../plugins/market/SubmitDialog'
import { useExtensionEntries } from '../plugins/useExtensionEntries'
import { engineName, managed, serverRows, statusKeys, type Range, type Server, type Status } from './servers'
import { ServerDetail, ServerRow, type RowAction } from './ServerRow'
import { Recommendations } from './Recommendations'
import './servers.css'

type Filter = { engine: ExtensionEngine | ''; status: Status | '' }
const emptyFilter: Filter = { engine: '', status: '' }
const ranges: Range[] = ['all', 'global', 'project']
const rangeKeys = {
  all: 'extensions.group.all',
  global: 'plugins.import.global',
  project: 'plugins.import.currentProject',
} as const
type Dialog =
  | { kind: 'form'; target: FormTarget }
  | { kind: 'apps' }
  | { kind: 'detail' | 'remove' | 'submit'; key: string }

function FilterMenu({ value, onApply }: { value: Filter; onApply: (f: Filter) => void }) {
  const [draft, setDraft] = useState(value)
  const { t } = useI18n()
  return (
    <div className="flex w-52 flex-col gap-3 p-2 text-list">
      <label className="flex flex-col gap-1">
        {t('mcp.status')}
        <select
          className="rounded-md border border-line bg-surface p-2"
          value={draft.status}
          onChange={ev => setDraft({ ...draft, status: ev.target.value as Status | '' })}
        >
          <option value="">{t('extensions.group.all')}</option>
          {Object.entries(statusKeys).map(([key, name]) => (
            <option key={key} value={key}>
              {t(name)}
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1">
        {t('codex.targets')}
        <select
          className="rounded-md border border-line bg-surface p-2"
          value={draft.engine}
          onChange={ev => setDraft({ ...draft, engine: ev.target.value as ExtensionEngine | '' })}
        >
          <option value="">{t('extensions.group.all')}</option>
          {MCP_ENGINES.map(id => (
            <option key={id} value={id}>
              {engineName(id)}
            </option>
          ))}
        </select>
      </label>
      <div className="flex gap-2">
        <Button className="flex-1" onClick={() => onApply(emptyFilter)}>
          {t('usage.range.reset')}
        </Button>
        <Button className="flex-1" variant="primary" onClick={() => onApply(draft)}>
          {t('usage.range.apply')}
        </Button>
      </div>
    </div>
  )
}
export function McpSection() {
  const { t } = useI18n()
  const machines = useMachines()
  const current = useSettingsWorkspace()
  // 独立设置窗口打开表单后，主窗口换项目不能把草稿写进另一个目录。
  const [pinned, setPinned] = useState<ActiveWorkspace | null>(null)
  useEffect(() => {
    if (machines.currentId !== 'local') setPinned(null)
  }, [machines.currentId])
  const workspace = pinned ?? current
  if (machines.currentId !== 'local') return <p className="text-ui text-fg-muted">{t('mcp.localOnly')}</p>
  return <ServerSettings key={JSON.stringify([workspace.key, workspace.path])} workspace={workspace} pin={setPinned} />
}

function ServerSettings({
  workspace,
  pin,
}: {
  workspace: ActiveWorkspace
  pin: (value: ActiveWorkspace | null) => void
}) {
  const { t } = useI18n()
  const toast = useToast()
  const { state, error, setError, refresh } = useExtensionEntries(workspace)
  const { packs } = usePackState()
  const id = workspace.ref?.sessionId
  const report = useEngineState(s => (id ? s.snapshots[id]?.mcp : null))
  const engine = useEngineState(s => (id ? s.snapshots[id]?.record.engine : undefined))
  const session = useConnectorActions(id, report)
  const [range, setRange] = useState<Range>('all')
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<Filter>(emptyFilter)
  const [menu, setMenu] = useState<'import' | 'filter' | null>(null)
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [failure, setFailure] = useState('')
  const [checking, setChecking] = useState('')
  const bridge = window.pixelsky?.extensions
  const project = workspace.ref && workspace.path ? { name: workspace.name, path: workspace.path } : undefined
  const servers = serverRows(state?.entries ?? [], packs, engine, report)
  const keyword = query.trim().toLowerCase()
  const matches = servers.filter(
    row =>
      (range === 'all' || row.scope === range) &&
      (!filter.engine || row.engines.includes(filter.engine)) &&
      (!filter.status || filter.status === row.status) &&
      (!keyword ||
        [row.name, row.description, row.config?.type, ...row.engines.map(engineName)]
          .join(' ')
          .toLowerCase()
          .includes(keyword)),
  )
  const selected = dialog && 'key' in dialog ? servers.find(row => row.key === dialog.key) : undefined
  // 已从其他窗口移除的条目不能继续编辑，也不要把工作区固定在旧项目上。
  const missing = dialog && 'key' in dialog && !selected
  useEffect(() => {
    if (missing) {
      setDialog(null)
      pin(null)
    }
  }, [missing, pin])
  const filtered = !!(filter.engine || filter.status)
  const reset = () => {
    setRange('all')
    setQuery('')
    setFilter(emptyFilter)
  }
  const show = (d: Dialog | null) => {
    setFailure('')
    setMenu(null)
    pin(d ? workspace : null)
    setDialog(d)
  }
  const close = () => show(null)
  const add = (target: FormTarget = { kind: 'mcp', mode: 'save' }) => show({ kind: 'form', target })
  const done = (note?: string) => {
    close()
    reset()
    toast(note ?? t('plugins.nextTurn'))
  }
  const perform = async (row: Server, action: RowAction) => {
    if (busy || !bridge) return
    const entry = managed(row)
    if (action === 'detail' || action === 'submit' || action === 'remove') return show({ kind: action, key: row.key })
    if (action === 'reveal' && row.entry) {
      try {
        await bridge.reveal(row.entry.id, workspace.ref)
      } catch (e) {
        setError(translateMessage((e as Error).message))
      }
      return
    }
    if (!entry) return
    if (action === 'edit' || action === 'duplicate')
      return add({ kind: 'mcp', mode: 'save', ...(action === 'edit' ? { entry } : { copy: entry }) })
    setBusy(row.key)
    setFailure('')
    try {
      if (action === 'toggle') {
        await bridge.toggle(entry.id, !entry.enabled)
        toast(t('plugins.nextTurn'))
      } else if (action === 'check') {
        setChecking(row.key)
        const check = await bridge.check(entry.id, workspace.ref)
        if (check.status !== 'connected') setFailure(translateMessage(check.message))
        else toast(t('mcp.success') + ' · ' + t('connectors.toolCount', { count: check.tools?.length ?? 0 }))
      }
    } catch (e) {
      setFailure(translateMessage((e as Error).message))
    } finally {
      setBusy(null)
      setChecking('')
    }
  }
  const remove = async (row: Server) => {
    const entry = managed(row)
    if (!bridge || !entry || busy) return
    setBusy(row.key)
    try {
      await bridge.remove(entry.id)
      close()
      toast(t('plugins.nextTurn'))
    } catch (e) {
      setFailure(translateMessage((e as Error).message))
    } finally {
      setBusy(null)
    }
  }
  const alert = error || failure || session.error
  return (
    <section data-mcp-settings data-setting-title={t('connectors.settingsTitle')}>
      <SettingsActions>
        <div>
          <Button
            icon={Upload}
            aria-haspopup="menu"
            aria-expanded={menu === 'import'}
            onClick={() => setMenu(menu === 'import' ? null : 'import')}
          >
            {t('plugins.importAction')}
            <ChevronDown size={13} />
          </Button>
          <Popover open={menu === 'import'} onClose={() => setMenu(null)} align="end" role="menu">
            <PopoverItem icon={<FileJson size={15} />} onClick={() => add({ kind: 'mcp', mode: 'json' })}>
              {t('mcp.importJson')}
            </PopoverItem>
            <PopoverItem icon={<AppWindow size={15} />} onClick={() => show({ kind: 'apps' })}>
              {t('plugins.import.open')}
            </PopoverItem>
          </Popover>
        </div>
        <Button icon={Plus} variant="primary" onClick={() => add()}>
          {t('mcp.add')}
        </Button>
      </SettingsActions>
      <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2.5">
        <Segmented
          label={t('connectors.configScope')}
          value={range}
          onChange={setRange}
          className="max-w-full flex-wrap"
          options={ranges
            .filter(x => x !== 'project' || project)
            .map(x => ({
              value: x,
              label: t(rangeKeys[x]) + '  ' + servers.filter(r => x === 'all' || r.scope === x).length,
            }))}
        />
        <div className="flex min-w-0 items-center gap-2 @max-[610px]:w-full">
          <label className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg border border-line bg-surface px-2.5 text-fg-muted focus-within:border-accent-line">
            <Search size={15} className="shrink-0" />
            <input
              type="search"
              className="min-w-0 flex-1 bg-transparent text-list text-fg outline-none placeholder:text-fg-faint"
              value={query}
              onChange={e => setQuery(e.target.value)}
              aria-label={t('mcp.search')}
              placeholder={t('mcp.search')}
            />
          </label>
          <div>
            <Button
              icon={ListFilter}
              className={cn(filtered && 'border-accent-line bg-accent-soft text-accent-fg')}
              aria-expanded={menu === 'filter'}
              onClick={() => setMenu(menu === 'filter' ? null : 'filter')}
            >
              {t('extstore.installed.filter')}
            </Button>
            <Popover open={menu === 'filter'} onClose={() => setMenu(null)} align="end">
              <FilterMenu
                value={filter}
                onApply={v => {
                  setFilter(v)
                  setMenu(null)
                }}
              />
            </Popover>
          </div>
        </div>
      </div>
      {filtered && (
        <div className="mb-3 flex flex-wrap gap-2">
          {(['status', 'engine'] as const).map(
            f =>
              filter[f] && (
                <button
                  type="button"
                  className="inline-flex items-center gap-1.5 rounded-md bg-accent-soft px-2 py-1 text-meta text-accent-fg"
                  key={f}
                  onClick={() => setFilter({ ...filter, [f]: '' })}
                >
                  {f === 'engine'
                    ? engineName(filter.engine as ExtensionEngine)
                    : t(statusKeys[filter.status as Status])}
                  <X size={13} />
                </button>
              ),
          )}
        </div>
      )}
      {!dialog && alert && (
        <div role="alert" className="mb-3 flex items-center gap-3 text-meta break-words text-danger">
          <span className="min-w-0">{alert}</span>
          {error && <Button onClick={() => void refresh()}>{t('plugins.refresh')}</Button>}
        </div>
      )}
      {state && !state.secretsPersistent && <p className="mb-3 text-meta text-warn">{t('plugins.noEncryption')}</p>}
      {!!state?.warnings.length && (
        <details className="mb-3 text-meta text-warn">
          <summary>
            {t('plugins.warnings')} · {state.warnings.length}
          </summary>
          {state.warnings.map((w, i) => (
            <p key={i}>{w}</p>
          ))}
        </details>
      )}
      <div className="overflow-hidden rounded-xl border border-line-card bg-surface shadow-sm">
        {matches.length ? (
          <ul>
            {matches.map(row => (
              <ServerRow
                key={row.key}
                row={checking === row.key ? { ...row, status: 'pending' } : row}
                busy={!!busy}
                session={session.actions}
                act={action => void perform(row, action)}
              />
            ))}
          </ul>
        ) : (
          <div className="flex flex-col items-center gap-3 px-3 py-10 text-ui text-fg-muted">
            <ServerIcon size={26} strokeWidth={1.5} />
            {!state ? (
              error ? (
                t('plugins.warnings')
              ) : (
                t('plugins.import.loading')
              )
            ) : servers.length ? (
              <>
                {t('mcp.noServers')}
                <Button onClick={reset}>{t('settings.usage.UsageSection.clearFilters')}</Button>
              </>
            ) : (
              <>
                {t('mcp.empty')}
                <p className="text-meta">{t('mcp.importHint')}</p>
                <Button icon={Plus} onClick={() => add()}>
                  {t('mcp.add')}
                </Button>
              </>
            )}
          </div>
        )}
      </div>
      {!keyword && !filtered && (
        <Recommendations servers={servers} onAdd={add} onDetail={row => show({ kind: 'detail', key: row.key })} />
      )}
      {dialog?.kind === 'form' && (
        <ExtensionForm
          target={dialog.target}
          scope={
            dialog.target.copy?.scope ??
            (range === 'project' && project ? { kind: 'project', path: project.path } : { kind: 'global' })
          }
          project={project}
          refTarget={workspace.ref}
          onDone={done}
          onCancel={close}
        />
      )}
      {dialog?.kind === 'apps' && (
        <ImportApps
          kind="mcp"
          projectDefault={range === 'all' ? undefined : range === 'project'}
          refTarget={workspace.ref}
          projectName={project?.name || project?.path || null}
          projectPath={project?.path ?? null}
          onCancel={close}
          onDone={done}
        />
      )}
      {dialog?.kind === 'detail' && selected && (
        <ServerDetail
          row={selected}
          busy={!!busy}
          error={failure}
          act={action => void perform(selected, action)}
          onClose={close}
        />
      )}
      {dialog?.kind === 'submit' && selected?.entry && (
        <SubmitDialog entry={selected.entry} workspace={workspace.ref} onClose={close} />
      )}
      {dialog?.kind === 'remove' && selected && (
        <ConfirmDialog
          danger
          title={t('mcp.remove')}
          description={
            <span className="break-all">
              {selected.name} · {t(rangeKeys[selected.scope])}
            </span>
          }
          cancelLabel={t('plugins.import.cancel')}
          confirmLabel={t('plugins.confirmRemove')}
          busy={!!busy}
          error={failure}
          onConfirm={() => void remove(selected)}
          onCancel={close}
        />
      )}
    </section>
  )
}
