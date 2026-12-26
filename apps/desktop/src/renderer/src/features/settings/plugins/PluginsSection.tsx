import { translateMessage, type TranslationKey } from '@/i18n/core'
import { useLayoutEffect, useRef, useState } from 'react'
import {
  ExternalLink,
  FolderOpen,
  Plug,
  Plus,
  Puzzle,
  RefreshCw,
  Search,
  Star,
  Terminal,
  Upload,
  X,
  type LucideIcon,
} from 'lucide-react'
import { ENGINES, type ExtensionEntry, type ExtensionKind, type ExtensionScope } from '@pixelsky/protocol'
import { Button, cn, IconButton, Popover, Switch } from '@/ui'
import { scrollPaneOf } from '@/ui/scrollInPane'
import { useMachines } from '@/features/machines/store'
import { SettingsActions } from '../SettingRow'
import { useSettingsWorkspace } from '../useSettingsWorkspace'
import { useI18n } from '@/i18n/I18nProvider'
import { HookList, HookWarning, needsHookAsk } from './hooks'
import { ExtensionForm, type FormTarget } from './ExtensionForm'
import { ImportApps } from './ImportApps'
import { useSettings } from '../SettingsProvider'
import { leaveSettings } from '../unsavedEdits'
import { useExtensionEntries, extensionRows, type Row } from './useExtensionEntries'
import { SubmitDialog } from './market/SubmitDialog'
const ICONS: Record<ExtensionKind, LucideIcon> = { plugin: Puzzle, mcp: Plug, cli: Terminal, skill: Star }
const NAMES: Record<ExtensionKind, TranslationKey> = {
  plugin: 'extstore.category.plugins',
  mcp: 'connectors.title',
  cli: 'plugins.cli',
  skill: 'plugins.import.skills',
}
const tabs = ['plugin', 'cli'] as const
type PluginTab = (typeof tabs)[number]

export function PluginsSection({ section }: { section: 'plugins' | 'skills' }) {
  const { t } = useI18n()
  const machines = useMachines()
  if (machines.currentId !== 'local') return <p className="text-ui text-fg-muted">{t('machines.remoteExtensions')}</p>
  return <PluginSettings key={section} skills={section === 'skills'} />
}

function PluginSettings({ skills }: { skills: boolean }) {
  const { t } = useI18n()
  const workspace = useSettingsWorkspace(),
    bridge = window.pixelsky?.extensions
  const { state, error, setError, refresh } = useExtensionEntries(workspace)
  const settings = useSettings()
  const showMcp = () => leaveSettings(() => settings.openSettings('mcp'))
  const [pluginTab, setPluginTab] = useState<PluginTab>('plugin'),
    [query, setQuery] = useState(''),
    [group, setGroup] = useState('all'),
    [range, setRange] = useState('global')
  const [form, setForm] = useState<FormTarget | null>(null),
    [detail, setDetail] = useState<string | null>(null),
    [catalog, setCatalog] = useState(false),
    [adding, setAdding] = useState(false),
    [confirm, setConfirm] = useState<string | null>(null),
    [hookAsk, setHookAsk] = useState<string | null>(null),
    [importing, setImporting] = useState(false),
    [submitting, setSubmitting] = useState<ExtensionEntry | null>(null)
  const [busy, setBusy] = useState(false),
    [message, setMessage] = useState(''),
    [update, setUpdate] = useState<string | null>(null),
    [nativeSkill, setNativeSkill] = useState('')
  const scope: ExtensionScope =
    range === 'project' && workspace.path ? { kind: 'project', path: workspace.path } : { kind: 'global' }
  const entries = state?.entries ?? []
  const tab = skills ? 'skill' : pluginTab
  const rows = (kind: ExtensionKind) => extensionRows(entries, kind)
  const shown = rows(tab).filter(
    row =>
      (group === 'all' || row.entry.origin === group) &&
      `${row.name} ${row.description}`.toLowerCase().includes(query.toLowerCase()) &&
      (range === 'project' || row.entry.scope.kind === 'global'),
  )
  const selected = entries.find(e => e.id === detail)
  const sectionRef = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    // 列表下方的条目和吸顶栏的添加按钮都会在列表上方展开内容。
    if (sectionRef.current && (detail || form || importing || catalog))
      scrollPaneOf(sectionRef.current)?.scrollTo({ top: 0 })
  }, [detail, form, importing, catalog])
  const act = async (fn: () => Promise<unknown>, success = t('plugins.nextTurn')): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await fn()
      if (success) setMessage(success)
      await refresh()
    } catch (error) {
      setError((error as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const open = (target: FormTarget): void => {
    setImporting(false)
    setForm(target)
    setDetail(null)
    setAdding(false)
    setCatalog(false)
    setError(null)
  }
  // 技能正文请求序号：连点两个技能时，先点的晚到不覆盖后点的
  const skillRequest = useRef(0)
  const select = (row: Row): void => {
    setForm(null)
    setDetail(row.entry.id)
    setConfirm(null)
    setUpdate(null)
    setNativeSkill('')
    const n = ++skillRequest.current
    if (row.entry.kind === 'skill')
      void bridge
        ?.skillText(row.entry.id, workspace.ref)
        .then(v => n === skillRequest.current && setNativeSkill(v.text))
        .catch(error => n === skillRequest.current && setError(error.message))
  }
  const switchTab = (kind: PluginTab): void => {
    if (kind === pluginTab) return
    leaveSettings(() => {
      setPluginTab(kind)
      setDetail(null)
      setForm(null)
      setAdding(false)
    })
  }
  const keyTab = (event: React.KeyboardEvent, kind: PluginTab): void => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    const next = tabs[(tabs.indexOf(kind) + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length]
    switchTab(next)
    requestAnimationFrame(() => document.querySelector<HTMLButtonElement>(`[data-extension-tab="${next}"]`)?.focus())
  }
  const input =
    'min-w-0 max-w-full truncate rounded-md border border-line bg-surface px-2.5 py-2 text-list text-fg outline-none focus:border-accent-line @max-[540px]/pane:flex-1'
  const searchLabel = t(skills ? 'plugins.searchSkills' : tab === 'cli' ? 'plugins.searchCli' : 'plugins.search')
  return (
    <section
      ref={sectionRef}
      data-plugin-config
      data-setting-title={t(skills ? 'plugins.import.skills' : 'extensions.enginePlugins')}
      className="flex min-w-0 flex-col gap-4"
    >
      {!skills && (
        <>
          <p className="text-meta text-fg-muted">{t('plugins.intro')}</p>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div
              role="tablist"
              aria-label={t('plugins.title')}
              className="flex max-w-full flex-wrap rounded-lg bg-subtle p-0.5"
            >
              {tabs.map(kind => {
                const Icon = ICONS[kind]
                return (
                  <button
                    key={kind}
                    role="tab"
                    aria-selected={tab === kind}
                    tabIndex={tab === kind ? 0 : -1}
                    data-extension-tab={kind}
                    onKeyDown={e => keyTab(e, kind)}
                    onClick={() => switchTab(kind)}
                    className={cn(
                      'press flex h-9 items-center gap-1.5 rounded-md border px-2.5 text-list',
                      tab === kind
                        ? 'border-line bg-surface text-fg shadow-sm'
                        : 'border-transparent text-fg-muted hover:text-fg',
                    )}
                  >
                    <Icon size={15} />
                    {t(NAMES[kind])}
                    <span className="text-meta tabular-nums text-fg-faint">{rows(kind).length}</span>
                  </button>
                )
              })}
            </div>
            <Button
              variant="ghost"
              icon={ExternalLink}
              onClick={() => {
                setCatalog(!catalog)
                setForm(null)
              }}
            >
              {t('plugins.catalog')}
            </Button>
          </div>
        </>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <select
          aria-label={t('connectors.configScope')}
          className={input}
          value={range}
          onChange={e => {
            setRange(e.target.value)
            setForm(null)
            setDetail(null)
          }}
        >
          <option value="global">{t('plugins.import.global')}</option>
          <option value="project" disabled={!workspace.ref}>
            {t('plugins.import.currentProject')}
            {workspace.name ? ' · ' + workspace.name : ''}
          </option>
        </select>
        <select
          aria-label={t('extensions.mcp.source')}
          className={input}
          value={group}
          onChange={e => setGroup(e.target.value)}
        >
          <option value="all">{t('extensions.group.all')}</option>
          <option value="managed">{t('connectors.sourceManaged')}</option>
          <option value="native">{t('plugins.native')}</option>
        </select>
        <label className="flex min-w-36 flex-1 items-center gap-2 rounded-md border border-line bg-surface px-2.5 @max-[540px]/pane:basis-full">
          <Search size={14} className="shrink-0 text-fg-muted" />
          <input
            aria-label={searchLabel}
            placeholder={searchLabel}
            value={query}
            onChange={e => setQuery(e.target.value)}
            className="h-9 min-w-0 flex-1 bg-transparent text-list outline-none"
          />
        </label>
      </div>
      <SettingsActions>
        <Button icon={RefreshCw} disabled={busy} onClick={() => void refresh()}>
          {t('plugins.refresh')}
        </Button>
        <div className="relative">
          <Button
            variant="primary"
            icon={Plus}
            aria-haspopup="menu"
            aria-expanded={adding}
            onClick={() => setAdding(!adding)}
          >
            {t(skills ? 'plugins.createSkill' : 'plugins.add')}
          </Button>
          <Popover
            layer="dialog"
            open={adding}
            onClose={() => setAdding(false)}
            align="end"
            className="flex flex-col gap-1"
          >
            {(tab === 'cli' || tab === 'skill') && (
              <Button variant="ghost" onClick={() => open({ kind: tab, mode: 'save' })}>
                {t(tab === 'cli' ? 'plugins.addCli' : 'plugins.newSkill')}
              </Button>
            )}
            {tab === 'skill' && (
              <Button
                variant="ghost"
                data-open-import-apps
                onClick={() => {
                  setForm(null)
                  setDetail(null)
                  setAdding(false)
                  setCatalog(false)
                  setImporting(true)
                }}
              >
                {t('plugins.import.open')}
              </Button>
            )}
            {(tab === 'plugin' || tab === 'skill') && (
              <>
                <Button variant="ghost" onClick={() => open({ kind: tab, mode: 'local' })}>
                  {t('plugins.importDirectory')}
                </Button>
                <Button variant="ghost" onClick={() => open({ kind: tab, mode: 'git' })}>
                  {t('plugins.importGit')}
                </Button>
              </>
            )}
          </Popover>
        </div>
      </SettingsActions>
      {message && (
        <p role="status" className="text-meta text-accent-fg">
          {message}
        </p>
      )}
      {error && (
        <p role="alert" className="text-meta whitespace-pre-wrap text-danger">
          {error}
        </p>
      )}
      {state && !state.secretsPersistent && <p className="text-meta text-warn">{t('plugins.noEncryption')}</p>}
      {catalog && (
        <div className="flex flex-col gap-3 rounded-xl border border-line-card bg-surface p-4">
          <h4 className="text-section font-semibold">{t('plugins.catalog')}</h4>
          <p className="text-list text-fg-muted">{t('plugins.catalogHint')}</p>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => open({ kind: 'plugin', mode: 'local' })}>{t('plugins.importDirectory')}</Button>
            <Button onClick={() => open({ kind: 'plugin', mode: 'git' })}>{t('plugins.importGit')}</Button>
            <a
              className="text-list text-accent-fg underline"
              href="https://code.claude.com/docs/en/plugins/overview"
              target="_blank"
              rel="noreferrer"
            >
              Claude · {t('plugins.docs')}
            </a>
            <a
              className="text-list text-accent-fg underline"
              href="https://modelcontextprotocol.io"
              target="_blank"
              rel="noreferrer"
            >
              MCP · {t('plugins.docs')}
            </a>
          </div>
          <Button icon={Plug} onClick={showMcp}>
            {t('connectors.settingsTitle')}
          </Button>
        </div>
      )}
      {importing && (
        <ImportApps
          kind="skill"
          projectDefault={range === 'project'}
          refTarget={workspace.ref}
          projectName={workspace.path ? workspace.name || workspace.path : null}
          projectPath={workspace.path ?? null}
          onDone={note => {
            setImporting(false)
            setMessage(note)
            void refresh()
          }}
          onCancel={() => setImporting(false)}
        />
      )}
      {form && (
        <ExtensionForm
          key={form.entry?.id ?? form.kind + form.mode + (form.preset?.name ?? '')}
          target={form}
          scope={scope}
          refTarget={workspace.ref}
          onDone={note => {
            setForm(null)
            setMessage(note ?? t('plugins.nextTurn'))
            void refresh()
          }}
          onCancel={() => setForm(null)}
        />
      )}
      {submitting && <SubmitDialog entry={submitting} workspace={workspace.ref} onClose={() => setSubmitting(null)} />}
      {selected && (
        <div
          data-extension-detail
          className="flex min-w-0 flex-col gap-3 rounded-xl border border-line-card bg-surface p-4"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h4 className="break-words text-section font-semibold">{selected.name}</h4>
              <p className="mt-1 text-list text-fg-muted">{selected.description}</p>
            </div>
            <IconButton icon={X} label={t('plugins.closeDetails')} onClick={() => setDetail(null)} />
          </div>
          <p className="break-all text-meta text-fg-muted">
            {t('extensions.mcp.source')} · {selected.source.location || t('connectors.sourceManaged')}
          </p>
          {selected.origin === 'native' && <p className="text-meta text-fg-muted">{t('plugins.nativeHint')}</p>}
          {selected.components.length > 0 && (
            <ul className="flex flex-col gap-1 text-list">
              {selected.components.map((c, i) => (
                <li key={i} className="break-words">
                  {t(NAMES[c.kind])} · {c.name}
                  {c.description ? ' — ' + c.description : ''}
                </li>
              ))}
            </ul>
          )}
          {!!selected.hooks?.length && <HookList hooks={selected.hooks} />}
          {nativeSkill && (
            <pre className="max-h-80 overflow-auto whitespace-pre-wrap rounded-md bg-subtle p-3 text-meta">
              {nativeSkill}
            </pre>
          )}
          {selected.check && (
            <>
              <p className="text-meta text-fg-secondary">{selected.check.message}</p>
              {selected.check.tools && (
                <ul className="max-h-56 overflow-auto text-list">
                  {selected.check.tools.map(tool => (
                    <li className="mb-2 break-words" key={tool.name}>
                      <strong>{tool.name}</strong>
                      <p className="text-meta text-fg-muted">{tool.description}</p>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              icon={FolderOpen}
              disabled={busy}
              onClick={() => void act(() => bridge!.reveal(selected.id, workspace.ref), '')}
            >
              {t('plugins.reveal')}
            </Button>
            {(selected.kind === 'mcp' || selected.kind === 'skill') && (
              <Button icon={Upload} disabled={busy} onClick={() => setSubmitting(selected)}>
                {t('plugins.market.open')}
              </Button>
            )}
            {selected.origin === 'managed' ? (
              <>
                {selected.kind !== 'plugin' && (
                  <Button disabled={busy} onClick={() => open({ kind: selected.kind, mode: 'save', entry: selected })}>
                    {t('plugins.edit')}
                  </Button>
                )}
                {(selected.kind === 'mcp' || selected.kind === 'cli') && (
                  <Button disabled={busy} onClick={() => void act(() => bridge!.check(selected.id, workspace.ref), '')}>
                    {t(
                      busy
                        ? 'plugins.working'
                        : selected.kind === 'mcp'
                          ? 'plugins.checkConnection'
                          : 'plugins.checkProgram',
                    )}
                  </Button>
                )}
                {['local', 'git'].includes(selected.source.kind) && (
                  <>
                    <Button
                      disabled={busy}
                      onClick={() =>
                        void act(async () => {
                          const result = await bridge!.update(selected.id, false)
                          setMessage(translateMessage(result.message))
                          setUpdate(result.changed ? selected.id : null)
                        }, '')
                      }
                    >
                      {t('extstore.installed.checkUpdates')}
                    </Button>
                    {update === selected.id && (
                      <Button disabled={busy} onClick={() => void act(() => bridge!.update(selected.id, true))}>
                        {t('plugins.applyUpdate')}
                      </Button>
                    )}
                  </>
                )}
                <Button
                  disabled={busy}
                  className="text-danger"
                  onClick={() => {
                    if (confirm !== selected.id) setConfirm(selected.id)
                    else
                      void act(async () => {
                        await bridge!.remove(selected.id)
                        setDetail(null)
                      })
                  }}
                >
                  {t(confirm === selected.id ? 'plugins.confirmRemove' : 'extensions.detail.remove')}
                </Button>
              </>
            ) : (
              <>
                {(selected.kind === 'plugin' || selected.kind === 'skill') && (
                  <Button onClick={() => open({ kind: selected.kind, mode: 'local', copy: selected })}>
                    {t('plugins.importManaged')}
                  </Button>
                )}
              </>
            )}
          </div>
        </div>
      )}
      {!state ? (
        <p className="py-8 text-list text-fg-muted">{t('plugins.import.loading')}</p>
      ) : shown.length === 0 ? (
        <div className="rounded-xl border border-line-card p-6 text-center">
          <p className="text-list">{t('plugins.empty')}</p>
          <p className="mt-2 text-meta text-fg-muted">{t('plugins.emptyHint')}</p>
        </div>
      ) : (
        (['managed', 'native'] as const).map(origin => {
          const list = shown.filter(row => row.entry.origin === origin)
          if (!list.length) return null
          return (
            <div key={origin} className="flex flex-col gap-2">
              <h4 className="text-label text-fg-muted">
                {t(origin === 'managed' ? 'connectors.sourceManaged' : 'plugins.native')} · {list.length}
              </h4>
              {list.map(row => {
                const e = row.entry,
                  Icon = ICONS[tab]
                return (
                  <div
                    key={row.key}
                    data-extension-row={row.key}
                    className="flex min-w-0 flex-wrap items-center gap-3 rounded-xl border border-line-card bg-surface p-3"
                  >
                    <Icon size={20} strokeWidth={1.5} className="shrink-0 text-fg-muted" />
                    <button className="min-w-32 flex-1 text-left" onClick={() => select(row)}>
                      <span className="block break-words text-list font-medium">{row.name}</span>
                      <span className="mt-1 block break-words text-meta text-fg-muted">{row.description}</span>
                      <span className="mt-1 block text-meta text-fg-faint">
                        {(e.engines ?? ['claude'])
                          .map(engine => (engine === 'pixel' ? t('engine.pixel.name') : ENGINES[engine].name))
                          .join(' / ')}{' '}
                        · {t(e.scope.kind === 'global' ? 'plugins.import.global' : 'plugins.import.currentProject')}
                        {e.version ? ' · ' + e.version : ''}
                        {!row.component && e.kind === 'plugin'
                          ? ' · ' + e.components.length + ' ' + t('plugins.components')
                          : ''}
                        {!row.component && e.hooks?.length
                          ? ' · ' + e.hooks.length + ' ' + t('plugins.hooks.count')
                          : ''}
                      </span>
                    </button>
                    <span className="text-meta text-fg-muted">
                      {t(
                        !e.enabled
                          ? 'plugins.disabled'
                          : e.check?.status === 'connected'
                            ? 'connectors.statusConnected'
                            : e.check?.status === 'auth'
                              ? 'connectors.statusAuth'
                              : e.check?.status === 'error'
                                ? 'plugins.checkFailed'
                                : e.check?.status === 'ready'
                                  ? 'plugins.programReady'
                                  : 'plugins.configured',
                      )}
                    </span>
                    {origin === 'managed' && !row.component ? (
                      <Switch
                        checked={e.enabled}
                        disabled={busy}
                        label={`${e.name} · ${t('plugins.enabled')}`}
                        onChange={on => {
                          if (needsHookAsk(on, e.hooks)) setHookAsk(hookAsk === e.id ? null : e.id)
                          else void act(() => bridge!.toggle(e.id, on))
                        }}
                      />
                    ) : (
                      <span className="text-label text-fg-faint">
                        {t(row.component ? 'system.enabledWithPlugin' : 'overview.mcpReadOnly')}
                      </span>
                    )}
                    {hookAsk === e.id && !row.component && (
                      <HookWarning
                        hooks={e.hooks ?? []}
                        busy={busy}
                        onCancel={() => setHookAsk(null)}
                        onConfirm={() =>
                          void act(async () => {
                            await bridge!.toggle(e.id, true)
                            setHookAsk(null)
                          })
                        }
                      />
                    )}
                  </div>
                )
              })}
            </div>
          )
        })
      )}
      {!!state?.warnings.length && (
        <details className="text-meta text-warn">
          <summary>
            {t('plugins.warnings')} · {state.warnings.length}
          </summary>
          <ul>
            {state.warnings.map((warning, i) => (
              <li key={i} className="break-words">
                {warning}
              </li>
            ))}
          </ul>
        </details>
      )}
      <p className="text-meta text-fg-faint">{t('codex.extensionInfo')}</p>
    </section>
  )
}
