import { tr, translateMessage, type TranslationKey } from '@/i18n/core'
import { useEffect, useRef, useState } from 'react'
import { useUnsavedCheck } from '../unsavedEdits'
import {
  ENGINES,
  MCP_ENGINES,
  supportsMcpTransport,
  type ExtensionEngine,
  type ExtensionEntry,
  type ExtensionKind,
  type ExtensionScope,
  type McpConfig,
} from '@pixelsky/protocol'
import { Button, Segmented, cn } from '@/ui'
import { Activity, Globe, Terminal } from 'lucide-react'
import { ConfirmDialog } from '@/ui/ConfirmDialog'
import { EngineIcon } from '@/ui/EngineIcon'
import { envLines } from '../engines/envLines'
import type { WorkspaceRef } from '../../../../../shared/types/workspace'
import { useI18n } from '@/i18n/I18nProvider'
export type FormMode = 'save' | 'local' | 'git' | 'json'
export interface FormTarget {
  kind: ExtensionKind
  mode: FormMode
  entry?: ExtensionEntry
  copy?: ExtensionEntry
  preset?: { name: string; description: string; mcp: McpConfig }
}
const ENGINES_NO_AGY = MCP_ENGINES.filter(e => e !== 'antigravity')
const INPUT =
  'w-full min-w-0 rounded-md border border-line bg-surface px-3 py-2 text-list text-fg outline-none focus:border-accent-line'
const pairs = (value: string): Record<string, string> =>
  Object.fromEntries(
    value
      .split(/\r?\n/)
      .filter(line => line.trim())
      .map(line => {
        const i = line.indexOf('=')
        if (i < 1) throw new Error(tr('plugins.invalidPair'))
        return [line.slice(0, i).trim(), line.slice(i + 1)]
      }),
  )
export function ExtensionForm({
  target,
  scope,
  refTarget,
  project,
  onDone,
  onCancel,
}: {
  target: FormTarget
  scope: ExtensionScope
  refTarget: WorkspaceRef | null
  project?: { name: string; path: string }
  /** note：要替换默认提示（「下一轮生效…」）时的文字 */
  onDone: (note?: string) => void
  onCancel: () => void
}) {
  const { t } = useI18n()
  const e = target.entry,
    copy = target.copy,
    bridge = window.pixelsky?.extensions
  const mcp = target.kind === 'mcp'
  const copyMcp = mcp && copy?.mcp ? copy : undefined
  const config = e?.mcp ?? copyMcp?.mcp ?? target.preset?.mcp
  const [toProject, setToProject] = useState((e?.scope ?? scope).kind === 'project')
  const selectedScope: ExtensionScope =
    mcp && project ? (toProject ? { kind: 'project', path: project.path } : { kind: 'global' }) : (e?.scope ?? scope)
  const [test, setTest] = useState('')
  const resultRef = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    if (test) resultRef.current?.scrollIntoView({ block: 'nearest' })
  }, [test])
  const [name, setName] = useState(e?.name ?? (copyMcp ? copyMcp.name + '-copy' : (target.preset?.name ?? ''))),
    [description, setDescription] = useState(
      e?.description ?? (copyMcp ? copyMcp.description : (target.preset?.description ?? '')),
    ),
    [type, setType] = useState<McpConfig['type']>(config?.type ?? 'stdio')
  const [command, setCommand] = useState(e?.command ?? config?.command ?? ''),
    [args, setArgs] = useState(JSON.stringify(e?.args ?? config?.args ?? (target.kind === 'cli' ? ['--version'] : [])))
  const [env, setEnv] = useState(envLines(config?.env ?? {})),
    [headers, setHeaders] = useState(envLines(config?.headers ?? {})),
    [url, setUrl] = useState(config?.url ?? '')
  const [location, setLocation] = useState(copy?.path ?? ''),
    [subdir, setSubdir] = useState(''),
    [json, setJson] = useState(''),
    [source, setSource] = useState(() => t('plugins.skillTemplate'))
  const [version, setVersion] = useState<string>(),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<string | null>(null)
  const [engines, setEngines] = useState<ExtensionEngine[]>(
    e?.engines ?? copyMcp?.engines ?? (mcp ? ['codex', 'claude'] : ['claude']),
  )
  const selectedEngines = engines.filter(engine => !mcp || supportsMcpTransport(engine, type))
  // 关设置、切分区前比较打开时的样子，有改动先问（unsavedEdits.tsx）；技能正文读进来后以读到的为准
  const snapshot = JSON.stringify({
    name,
    description,
    type,
    command,
    args,
    env,
    headers,
    url,
    location,
    subdir,
    json,
    toProject,
  })
  const origin = useRef({ snapshot, source, engines: engines.join() })
  const dirty =
    snapshot !== origin.current.snapshot ||
    source !== origin.current.source ||
    engines.join() !== origin.current.engines
  useUnsavedCheck(() => !busy && dirty)
  const openedAt = useRef(refTarget)
  useEffect(() => {
    if (e?.kind === 'skill' && bridge) {
      setBusy(true)
      bridge
        .skillText(e.id, openedAt.current)
        .then(value => {
          origin.current.source = value.text
          setSource(value.text)
          setVersion(value.version)
        })
        .catch(error => setError(error.message))
        .finally(() => setBusy(false))
    }
  }, [bridge, e?.id, e?.kind])
  const field = (label: TranslationKey, value: string, set: (v: string) => void, multiline = false) => (
    <label className="flex min-w-0 flex-col gap-1.5 text-meta text-fg-secondary">
      <span className={mcp ? 'font-medium text-fg' : undefined}>{t(label)}</span>
      {multiline ? (
        <textarea
          data-private="secret"
          rows={mcp ? (target.mode === 'json' ? 10 : 2) : undefined}
          className={cn(INPUT, 'resize-y font-mono', !mcp && 'min-h-24')}
          value={value}
          onChange={event => set(event.target.value)}
        />
      ) : (
        <input
          data-private={mcp ? 'secret' : undefined}
          className={INPUT}
          value={value}
          onChange={event => set(event.target.value)}
        />
      )}
    </label>
  )
  const choose = async (kind: 'directory' | 'program'): Promise<void> => {
    try {
      const path = await bridge?.choose(kind)
      if (path) {
        setTest('')
        if (kind === 'directory') setLocation(path)
        else setCommand(path)
      }
    } catch (error) {
      setError((error as Error).message)
    }
  }
  const readConfig = (): McpConfig =>
    type === 'stdio'
      ? { type, command: command.trim(), args: JSON.parse(args.trim() || '[]'), env: pairs(env) }
      : { type, url: url.trim(), headers: pairs(headers) }
  const submit = async (testing = false): Promise<void> => {
    if (!bridge || busy) return
    setError(null)
    setBusy(true)
    try {
      setTest('')
      if (testing) {
        const result = await bridge.checkMcpDraft(readConfig(), refTarget, e?.id)
        if (result.status === 'connected')
          setTest(t('mcp.success') + ' · ' + t('connectors.toolCount', { count: result.tools?.length ?? 0 }))
        else setError(translateMessage(result.message))
        return
      }
      let note: string | undefined
      if (target.mode === 'json') await bridge.importMcp(json, selectedScope)
      else if (target.mode === 'local' || target.mode === 'git') {
        const imported = await bridge.import({
          kind: target.kind as 'plugin' | 'skill',
          source: target.mode === 'git' ? 'git' : 'local',
          location,
          subdir,
          scope,
          name: name || undefined,
          engines,
        })
        // 带命令钩子的插件主进程导入后不启用，告诉用户去列表里开
        if (imported.kind === 'plugin' && !imported.enabled && imported.hooks?.length)
          note = t('plugins.hooks.imported')
      } else {
        await bridge.save({
          id: e?.id,
          kind: target.kind,
          name: mcp ? name.trim() : name,
          description,
          scope: selectedScope,
          // 编辑已有项不传开关：表单开着时列表里的开关可能已单独改过，由主进程沿用已存的值
          ...(e ? {} : { enabled: true }),
          engines: selectedEngines,
          ...(mcp ? { mcp: readConfig() } : {}),
          ...(target.kind === 'cli' ? { command, args: JSON.parse(args) } : {}),
          ...(target.kind === 'skill' ? { text: source, expectedVersion: version } : {}),
        })
      }
      onDone(note)
    } catch (error) {
      setError(error instanceof SyntaxError ? t('plugins.invalidArgs') : translateMessage((error as Error).message))
    } finally {
      setBusy(false)
    }
  }
  const engineFields = (
    <fieldset className="flex flex-wrap items-center gap-2 text-meta text-fg-secondary">
      <legend className="mb-2 font-medium text-fg">{t('codex.targets')}</legend>
      {(mcp ? MCP_ENGINES : ENGINES_NO_AGY).map(engine => {
        const excluded = mcp && !supportsMcpTransport(engine, type)
        return (
          <label
            key={engine}
            className={cn(
              'flex items-center gap-1.5',
              mcp &&
                'rounded-lg border border-line px-2 py-1.5 has-checked:border-accent-line has-checked:bg-accent-soft',
              excluded && 'opacity-45',
            )}
          >
            <input
              type="checkbox"
              disabled={excluded}
              checked={selectedEngines.includes(engine)}
              onChange={event =>
                setEngines(current =>
                  event.target.checked
                    ? [...current, engine]
                    : selectedEngines.length > 1
                      ? current.filter(x => x !== engine)
                      : current,
                )
              }
            />
            {mcp && <EngineIcon engine={engine} size={14} />}
            {engine === 'pixel' ? t('engine.pixel.name') : ENGINES[engine].name}
          </label>
        )
      })}
      {mcp && type === 'sse' && <p className="w-full text-meta text-fg-muted">{t('mcp.codexTransport')}</p>}
    </fieldset>
  )
  if (mcp) {
    const importing = target.mode === 'json'
    const range = (
      <label className="flex min-w-0 flex-col gap-1.5 text-meta">
        <span className="font-medium text-fg">{t('connectors.configScope')}</span>
        <select
          className={INPUT}
          value={toProject ? 'project' : 'global'}
          onChange={ev => setToProject(ev.target.value === 'project')}
        >
          <option value="global">{t('plugins.import.global')}</option>
          <option value="project" disabled={!project?.path}>
            {t('plugins.import.currentProject')}
            {project?.name ? ' · ' + project.name : ''}
          </option>
        </select>
      </label>
    )
    return (
      <ConfirmDialog
        wide
        title={t(importing ? 'mcp.importJson' : e ? 'mcp.edit' : copy ? 'mcp.duplicate' : 'mcp.addTitle')}
        busy={busy}
        dirty={dirty}
        error={error}
        focusInput={!importing}
        onCancel={onCancel}
        confirmLabel={t(importing ? 'plugins.importAction' : e ? 'mcp.saveChanges' : 'mcp.add')}
        cancelLabel={t('plugins.import.cancel')}
        confirmDisabled={!importing && !selectedEngines.length}
        extra={importing ? undefined : { label: t('customApi.test'), onClick: () => void submit(true) }}
        onConfirm={() => void submit()}
        description={
          <fieldset
            data-extension-form
            disabled={busy}
            className="flex min-w-0 flex-col gap-3.5"
            onChange={() => {
              setTest('')
              setError(null)
            }}
          >
            {importing ? (
              <>
                {range}
                {field('mcp.json', json, setJson, true)}
                <Button
                  className="self-start"
                  disabled={!!json.trim()}
                  onClick={() =>
                    setJson(
                      JSON.stringify(
                        { mcpServers: { 'my-server': { type: 'http', url: 'https://example.com/mcp' } } },
                        null,
                        2,
                      ),
                    )
                  }
                >
                  {t('mcp.insertExample')}
                </Button>
                <p className="text-meta text-fg-muted">{t('mcp.importEngines')}</p>
              </>
            ) : (
              <>
                <div className="grid min-w-0 gap-3 sm:grid-cols-2">
                  {field('mcp.name', name, setName)}
                  {range}
                </div>
                {field('plugins.description', description, setDescription)}
                <div className="flex flex-col gap-1.5 text-meta">
                  <span className="font-medium text-fg">{t('mcp.transport')}</span>
                  <Segmented
                    label={t('mcp.transport')}
                    value={type}
                    onChange={v => {
                      setType(v)
                      setTest('')
                      setError(null)
                    }}
                    className="flex-wrap [&>button]:flex-1 [&>button]:justify-center"
                    options={[
                      { value: 'stdio', label: 'stdio', icon: Terminal },
                      { value: 'http', label: 'HTTP', icon: Globe },
                      { value: 'sse', label: 'SSE', icon: Activity },
                    ]}
                  />
                </div>
                {type === 'stdio' ? (
                  <>
                    <div className="flex flex-wrap items-end gap-2 [&>label]:min-w-28 [&>label]:flex-1">
                      {field('plugins.command', command, setCommand)}
                      <Button onClick={() => void choose('program')}>{t('plugins.chooseProgram')}</Button>
                    </div>
                    {field('terminal.profileArgs', args, setArgs)}
                    {field('mcp.environment', env, setEnv, true)}
                  </>
                ) : (
                  <>
                    {field('mcp.url', url, setUrl)}
                    {field('mcp.headers', headers, setHeaders, true)}
                  </>
                )}
                {e && <p className="text-meta text-fg-muted">{t('mcp.keepSecrets')}</p>}
                {copy && <p className="text-meta text-warn">{t('mcp.copySecrets')}</p>}
                {engineFields}
              </>
            )}
            {(importing || type === 'stdio') && <p className="text-meta text-warn">{t('mcp.localCommand')}</p>}
            {test && (
              <p ref={resultRef} role="status" className="rounded-lg bg-accent-soft px-3 py-2 text-ui text-accent-fg">
                {test}
              </p>
            )}
          </fieldset>
        }
      />
    )
  }
  return (
    <section
      data-extension-form
      className="mt-4 flex min-w-0 flex-col gap-4 rounded-xl border border-line-card bg-surface p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-section font-semibold">
          {t(
            e
              ? 'plugins.details'
              : target.kind === 'plugin'
                ? 'plugins.directory'
                : target.kind === 'skill'
                  ? 'plugins.createSkill'
                  : 'plugins.addCli',
          )}
        </h4>
        <span className="text-meta text-fg-muted">
          {t((e?.scope ?? scope).kind === 'global' ? 'plugins.import.global' : 'plugins.import.currentProject')}
        </span>
      </div>
      {field(target.mode === 'save' ? 'plugins.name' : 'plugins.copyName', name, setName)}
      {target.mode === 'local' || target.mode === 'git' ? (
        <>
          {field('plugins.location', location, setLocation)}
          {target.mode === 'local' && (
            <Button onClick={() => void choose('directory')}>{t('plugins.chooseDirectory')}</Button>
          )}
          {field('plugins.subdirectory', subdir, setSubdir)}
        </>
      ) : (
        <>
          {field('plugins.description', description, setDescription)}
          {target.kind === 'skill' ? (
            field('plugins.skillContent', source, setSource, true)
          ) : (
            <>
              {field('plugins.command', command, setCommand)}
              <Button onClick={() => void choose('program')}>{t('plugins.chooseProgram')}</Button>
              {field('terminal.profileArgs', args, setArgs)}
            </>
          )}
        </>
      )}
      {target.kind !== 'plugin' && engineFields}
      {error && (
        <p role="alert" className="text-meta whitespace-pre-wrap text-danger">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" disabled={busy} onClick={() => void submit()}>
          {t(busy ? 'plugins.working' : target.mode === 'save' ? 'extensions.mcp.save' : 'plugins.importAction')}
        </Button>
        <Button disabled={busy} onClick={onCancel}>
          {t('plugins.import.cancel')}
        </Button>
      </div>
    </section>
  )
}
