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
import { tr, translateMessage } from '@/i18n/core'
import { useEngineState } from '@/features/engine'
import type { ActiveWorkspace } from '@/features/editor/target'
import { useMachines } from '@/features/machines/store'
import { usePackState } from '@/features/extpacks/store'
import { useConnectorActions } from '@/features/panel/connectors/useConnectors'
import { useSettingsWorkspace } from '../useSettingsWorkspace'
import { usePluginText } from '../plugins/text'
import { ExtensionForm, type FormTarget } from '../plugins/ExtensionForm'
import { ImportApps } from '../plugins/ImportApps'
import { SubmitDialog } from '../plugins/market/SubmitDialog'
import { useExtensionEntries } from '../plugins/useExtensionEntries'
import { engineName, managed, serverRows, statusLabels, type Range, type Server, type Status } from './servers'
import { ServerDetail, ServerRow, type RowAction } from './ServerRow'
import { Recommendations } from './Recommendations'
import './servers.css'

type Filter = { engine: ExtensionEngine | ''; status: Status | '' }
const emptyFilter: Filter = { engine: '', status: '' }
const ranges: Range[] = ['all', 'global', 'project']
const rangeNames = { all: '全部', global: '全局', project: '当前项目' }
type Dialog =
  | { kind: 'form'; target: FormTarget }
  | { kind: 'apps' }
  | { kind: 'detail' | 'remove' | 'submit'; key: string }

function FilterMenu({ value, onApply }: { value: Filter; onApply: (f: Filter) => void }) {
  const [draft, setDraft] = useState(value)
  const t = usePluginText()
  return (
    <div className="flex w-52 flex-col gap-3 p-2 text-list">
      <label className="flex flex-col gap-1">
        {t('连接状态')}
        <select
          className="rounded-md border border-line bg-surface p-2"
          value={draft.status}
          onChange={ev => setDraft({ ...draft, status: ev.target.value as Status | '' })}
        >
          <option value="">{t('全部')}</option>
          {Object.entries(statusLabels).map(([key, name]) => (
            <option key={key} value={key}>
              {t(name)}
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1">
        {t('适用引擎')}
        <select
          className="rounded-md border border-line bg-surface p-2"
          value={draft.engine}
          onChange={ev => setDraft({ ...draft, engine: ev.target.value as ExtensionEngine | '' })}
        >
          <option value="">{t('全部')}</option>
          {MCP_ENGINES.map(id => (
            <option key={id} value={id}>
              {engineName(id)}
            </option>
          ))}
        </select>
      </label>
      <div className="flex gap-2">
        <Button className="flex-1" onClick={() => onApply(emptyFilter)}>
          {t('重置')}
        </Button>
        <Button className="flex-1" variant="primary" onClick={() => onApply(draft)}>
          {t('应用')}
        </Button>
      </div>
    </div>
  )
}
export function McpSection() {
  const t = usePluginText()
  const machines = useMachines()
  const current = useSettingsWorkspace()
  // 独立设置窗口打开表单后，主窗口换项目不能把草稿写进另一个目录。
  const [pinned, setPinned] = useState<ActiveWorkspace | null>(null)
  useEffect(() => {
    if (machines.currentId !== 'local') setPinned(null)
  }, [machines.currentId])
  const workspace = pinned ?? current
  if (machines.currentId !== 'local') return <p className="text-ui text-fg-muted">{t('只在本机管理 MCP 服务器。')}</p>
  return <ServerSettings key={JSON.stringify([workspace.key, workspace.path])} workspace={workspace} pin={setPinned} />
}

function ServerSettings({
  workspace,
  pin,
}: {
  workspace: ActiveWorkspace
  pin: (value: ActiveWorkspace | null) => void
}) {
  const t = usePluginText()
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
    toast(t(note ?? '下一轮生效，当前任务继续运行。'))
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
        toast(t('下一轮生效，当前任务继续运行。'))
      } else if (action === 'check') {
        setChecking(row.key)
        const check = await bridge.check(entry.id, workspace.ref)
        if (check.status !== 'connected') setFailure(check.message)
        else toast(t('连接成功') + ' · ' + tr('connectors.toolCount', { count: check.tools?.length ?? 0 }))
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
      toast(t('下一轮生效，当前任务继续运行。'))
    } catch (e) {
      setFailure(translateMessage((e as Error).message))
    } finally {
      setBusy(null)
    }
  }
  const alert = error || failure || session.error
  return (
    <section data-mcp-settings data-setting-title={tr('connectors.settingsTitle')}>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <p className="text-ui text-fg-muted">{t('让 AI 引擎通过 MCP 访问外部工具和数据源。')}</p>
        <div className="flex items-center gap-2.5">
          <div>
            <Button
              icon={Upload}
              aria-haspopup="menu"
              aria-expanded={menu === 'import'}
              onClick={() => setMenu(menu === 'import' ? null : 'import')}
            >
              {t('导入')}
              <ChevronDown size={13} />
            </Button>
            <Popover open={menu === 'import'} onClose={() => setMenu(null)} align="end" role="menu">
              <PopoverItem icon={<FileJson size={15} />} onClick={() => add({ kind: 'mcp', mode: 'json' })}>
                {t('导入 MCP JSON')}
              </PopoverItem>
              <PopoverItem icon={<AppWindow size={15} />} onClick={() => show({ kind: 'apps' })}>
                {tr('plugins.import.open')}
              </PopoverItem>
            </Popover>
          </div>
          <Button icon={Plus} variant="primary" onClick={() => add()}>
            {t('添加服务器')}
          </Button>
        </div>
      </div>
      <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2.5">
        <Segmented
          label={t('作用范围')}
          value={range}
          onChange={setRange}
          className="max-w-full flex-wrap"
          options={ranges
            .filter(x => x !== 'project' || project)
            .map(x => ({
              value: x,
              label: t(rangeNames[x]) + '  ' + servers.filter(r => x === 'all' || r.scope === x).length,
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
              aria-label={t('搜索服务器…')}
              placeholder={t('搜索服务器…')}
            />
          </label>
          <div>
            <Button
              icon={ListFilter}
              className={cn(filtered && 'border-accent-line bg-accent-soft text-accent-fg')}
              aria-expanded={menu === 'filter'}
              onClick={() => setMenu(menu === 'filter' ? null : 'filter')}
            >
              {t('筛选')}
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
                    : t(statusLabels[filter.status as Status])}
                  <X size={13} />
                </button>
              ),
          )}
        </div>
      )}
      {!dialog && alert && (
        <div role="alert" className="mb-3 flex items-center gap-3 text-meta break-words text-danger">
          <span className="min-w-0">{alert}</span>
          {error && <Button onClick={() => void refresh()}>{t('刷新')}</Button>}
        </div>
      )}
      {state && !state.secretsPersistent && (
        <p className="mb-3 text-meta text-warn">{t('无法加密保存，凭据仅本次运行有效。')}</p>
      )}
      {!!state?.warnings.length && (
        <details className="mb-3 text-meta text-warn">
          <summary>
            {t('配置提示')} · {state.warnings.length}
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
                t('配置提示')
              ) : (
                t('加载中…')
              )
            ) : servers.length ? (
              <>
                {t('没有匹配的服务器')}
                <Button onClick={reset}>{t('清除筛选')}</Button>
              </>
            ) : (
              <>
                {t('还没有添加服务器')}
                <p className="text-meta">{t('已有 Codex 或其他软件的配置？点上方「导入」即可添加副本。')}</p>
                <Button icon={Plus} onClick={() => add()}>
                  {t('添加服务器')}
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
          mcpOnly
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
          title={t('移除服务器？')}
          description={
            <span className="break-all">
              {selected.name} · {t(rangeNames[selected.scope])}
            </span>
          }
          cancelLabel={t('取消')}
          confirmLabel={t('确认移除')}
          busy={!!busy}
          error={failure}
          onConfirm={() => void remove(selected)}
          onCancel={close}
        />
      )}
    </section>
  )
}
