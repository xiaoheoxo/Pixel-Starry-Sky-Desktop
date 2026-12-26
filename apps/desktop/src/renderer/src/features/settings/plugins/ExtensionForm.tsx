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
import { usePluginText } from './text'
import { tr } from '@/i18n/core'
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
        if (i < 1) throw new Error('每行使用 KEY=value')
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
  const t = usePluginText(),
    e = target.entry,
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
    [source, setSource] = useState(
      '---\nname: my-skill\ndescription: 描述技能的用途\n---\n\n# 执行步骤\n\n在这里填写技能说明。\n',
    )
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
  const field = (label: string, value: string, set: (v: string) => void, multiline = false) => (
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
          setTest(t('连接成功') + ' · ' + tr('connectors.toolCount', { count: result.tools?.length ?? 0 }))
        else setError(result.message)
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
          note = tr('plugins.hooks.imported')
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
      setError(error instanceof SyntaxError ? t('参数需要填写 JSON 字符串数组。') : t((error as Error).message))
    } finally {
      setBusy(false)
    }
  }
  const engineFields = (
    <fieldset className="flex flex-wrap items-center gap-2 text-meta text-fg-secondary">
      <legend className="mb-2 font-medium text-fg">{tr('codex.targets')}</legend>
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
            {engine === 'pixel' ? tr('engine.pixel.name') : ENGINES[engine].name}
          </label>
        )
      })}
      {mcp && type === 'sse' && <p className="w-full text-meta text-fg-muted">{t('Codex 只支持 stdio 和 HTTP。')}</p>}
    </fieldset>
  )
  if (mcp) {
    const importing = target.mode === 'json'
    const range = (
      <label className="flex min-w-0 flex-col gap-1.5 text-meta">
        <span className="font-medium text-fg">{t('作用范围')}</span>
        <select
          className={INPUT}
          value={toProject ? 'project' : 'global'}
          onChange={ev => setToProject(ev.target.value === 'project')}
        >
          <option value="global">{t('全局')}</option>
          <option value="project" disabled={!project?.path}>
            {t('当前项目')}
            {project?.name ? ' · ' + project.name : ''}
          </option>
        </select>
      </label>
    )
    return (
      <ConfirmDialog
        wide
        title={t(importing ? '导入 MCP JSON' : e ? '编辑服务器' : copy ? '复制为新配置' : '添加 MCP 服务器')}
        busy={busy}
        dirty={dirty}
        error={error}
        focusInput={!importing}
        onCancel={onCancel}
        confirmLabel={t(importing ? '导入' : e ? '保存更改' : '添加服务器')}
        cancelLabel={t('取消')}
        confirmDisabled={!importing && !selectedEngines.length}
        extra={importing ? undefined : { label: t('测试连接'), onClick: () => void submit(true) }}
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
                {field('JSON 配置', json, setJson, true)}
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
                  {t('填入示例')}
                </Button>
                <p className="text-meta text-fg-muted">
                  {t('导入后默认供 Claude Code 使用，可在编辑时选择其他引擎。')}
                </p>
              </>
            ) : (
              <>
                <div className="grid min-w-0 gap-3 sm:grid-cols-2">
                  {field('服务器名称', name, setName)}
                  {range}
                </div>
                {field('描述', description, setDescription)}
                <div className="flex flex-col gap-1.5 text-meta">
                  <span className="font-medium text-fg">{t('传输方式')}</span>
                  <Segmented
                    label={t('传输方式')}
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
                      {field('命令或程序路径', command, setCommand)}
                      <Button onClick={() => void choose('program')}>{t('选择程序')}</Button>
                    </div>
                    {field('参数（JSON 数组）', args, setArgs)}
                    {field('环境变量（每行 KEY=value）', env, setEnv, true)}
                  </>
                ) : (
                  <>
                    {field('服务地址', url, setUrl)}
                    {field('请求头（每行 KEY=value）', headers, setHeaders, true)}
                  </>
                )}
                {e && (
                  <p className="text-meta text-fg-muted">{t('保留遮掩值表示沿用已有凭据；清空某行会移除该项。')}</p>
                )}
                {copy && <p className="text-meta text-warn">{t('副本不会沿用原凭据，请重新填写或移除遮掩值。')}</p>}
                {engineFields}
              </>
            )}
            {(importing || type === 'stdio') && (
              <p className="text-meta text-warn">{t('本地命令会在测试或连接时运行，请确认来源可信。')}</p>
            )}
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
              ? '详情'
              : target.kind === 'plugin'
                ? '插件目录'
                : target.kind === 'skill'
                  ? '创建或导入技能'
                  : '添加命令行工具',
          )}
        </h4>
        <span className="text-meta text-fg-muted">
          {t((e?.scope ?? scope).kind === 'global' ? '全局' : '当前项目')}
        </span>
      </div>
      {field(target.mode === 'save' ? '名称' : '副本名称（可选，冲突时改名）', name, setName)}
      {target.mode === 'local' || target.mode === 'git' ? (
        <>
          {field('来源目录或 Git 仓库', location, setLocation)}
          {target.mode === 'local' && <Button onClick={() => void choose('directory')}>{t('选择目录')}</Button>}
          {field('仓库内子目录（可选）', subdir, setSubdir)}
        </>
      ) : (
        <>
          {field('描述', description, setDescription)}
          {target.kind === 'skill' ? (
            field('技能正文', source, setSource, true)
          ) : (
            <>
              {field('命令或程序路径', command, setCommand)}
              <Button onClick={() => void choose('program')}>{t('选择程序')}</Button>
              {field('参数（JSON 数组）', args, setArgs)}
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
          {t(busy ? '操作中…' : target.mode === 'save' ? '保存' : '导入')}
        </Button>
        <Button disabled={busy} onClick={onCancel}>
          {t('取消')}
        </Button>
      </div>
    </section>
  )
}
