// 设置 › 项目：从其他工具、文件夹或路径清单批量导入项目（原侧栏「批量导入项目…」弹窗）。
// 打开即读取本机工具清单；来源卡片决定列表里显示谁，表格按「可添加 / 已添加 / 失效」分开，底部操作栏添加并可放进分区。
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  AlertCircle,
  Download,
  ListChecks,
  Check,
  ClipboardList,
  Folder,
  FolderInput,
  FolderPlus,
  FolderX,
  Inbox,
  Minus,
  Search,
  X,
} from 'lucide-react'
import type {
  ProjectImportBatch,
  ProjectImportCandidate,
  ProjectImportPicker,
} from '../../../../../shared/types/project-import'
import { useI18n } from '@/i18n/I18nProvider'
import { tr, translateMessage } from '@/i18n/core'
import { Button, Segmented, Select, Spinner, cn, useToast } from '@/ui'
import { machineOf, useMachines } from '@/features/machines/store'
import {
  useEngineState,
  addProjectPaths,
  pickProjectImports,
  previewProjectPaths,
  scanProjectImports,
} from '@/features/engine/store'
import { GROUP_NAME_LIMIT, getSidebarPrefs, setProjectGroups, useSidebarPrefs } from '@/features/appearance/sidebar'
import { addToGroup, createGroup, newGroupId } from '@/features/sidebar/projectGroups'
import { addedSummary, mergeImportCandidates } from '@/features/sidebar/projectImportModel'
import { scrollPaneOf } from '@/ui/scrollInPane'
import { SettingsTabs } from '../SettingsTabs'
import { ProjectManagement } from './ProjectManagement'
import { SectionTitle } from '../SettingRow'
import { prefetchResumeCounts } from '@/features/resume/hint'
import { ResumeHintLink } from '@/features/resume/ResumeHintLink'
import { useSettings } from '../SettingsProvider'
import { ResumeScanCard } from './ResumeScanCard'
import { CodexImportCard } from './CodexImportCard'
import { ProjectChecksCard } from './ProjectChecksCard'
import { PrAutofixSettings } from './PrAutofixSettings'
import { ToolCard, ToolMark } from './ToolCard'
import { ImportSessionsDialog } from '@/features/sidebar/ImportSessionsDialog'
import {
  IMPORT_TOOLS,
  bucketOf,
  countBuckets,
  filterCandidates,
  isSelectable,
  isToolSource,
  isVisible,
  mergePicked,
  selectAllState,
  toolCounts,
  type ImportBucket,
} from './importModel'

const PAGE = 200
const NEW_GROUP = '__new'

const folderName = (path: string): string =>
  path
    .replace(/[\\/]+$/, '')
    .split(/[\\/]/)
    .pop() || path
const sourceLabel = (source: string): string =>
  source === 'Folders'
    ? tr('projectImport.foldersSource')
    : source === 'Paths'
      ? tr('projectImport.pathsSource')
      : isToolSource(source)
        ? source
        : folderName(source)

type Tab = 'manage' | 'checks' | 'import'

export function ProjectsSection({ jump }: { jump?: { title: string } | null }) {
  const { text } = useI18n()
  const [tab, setTab] = useState<Tab>('import')
  const [importVersion, setImportVersion] = useState(0)
  const importPanel = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!jump) return
    const title = text(jump.title)
    if (title === tr('projectImport.fromTools') || title === tr('projectImport.migration')) setTab('import')
    else if (title === tr('checks.settings.title') || title === tr('prAutofix.setting')) setTab('checks')
    else setTab('manage')
  }, [jump, text])

  return (
    <section>
      <SectionTitle>{tr('projects.title')}</SectionTitle>
      <SettingsTabs
        active={tab}
        select={setTab}
        items={[
          { id: 'import', label: tr('projects.import'), icon: Download },
          { id: 'manage', label: tr('projects.manage'), icon: Folder },
          { id: 'checks', label: tr('checks.settings.title'), icon: ListChecks },
        ]}
      />
      <div hidden={tab !== 'manage'} data-setting-title={tr('projects.manage')}>
        <ProjectManagement key={importVersion} />
      </div>
      <div hidden={tab !== 'checks'} data-setting-title={tr('checks.settings.title')}>
        <ProjectChecksCard />
        <PrAutofixSettings />
      </div>
      <div ref={importPanel} hidden={tab !== 'import'}>
        <ProjectImports
          onImported={() => {
            if (!importPanel.current || importPanel.current.hidden) return
            setImportVersion(n => n + 1)
            setTab('manage')
            scrollPaneOf(importPanel.current)?.scrollTo({ top: 0 })
          }}
        />
      </div>
    </section>
  )
}

function ProjectImports({ onImported }: { onImported: () => void }) {
  useI18n()
  const local = useMachines().currentId === 'local'
  const toast = useToast()
  // 从「原来的 AI 会话」打开了新对话：关掉设置，看得到那个对话
  const { closeSettings } = useSettings()
  const groups = useSidebarPrefs().groups ?? []
  const [candidates, setCandidates] = useState<ProjectImportCandidate[]>([])
  const [picked, setPicked] = useState<Set<string>>(new Set())
  /** 这次新加的项目：路径 → 项目 ID，结果行据此显示「终端里有 N 个会话」 */
  const [addedIds, setAddedIds] = useState<Record<string, string>>({})
  /** 取消勾选的工具卡片（工具名） */
  const [hidden, setHidden] = useState(() => new Set(IMPORT_TOOLS.map(tool => tool.name)))
  const [warnings, setWarnings] = useState<string[]>([])
  const [failures, setFailures] = useState<Array<{ path: string; error: string }>>([])
  const [scanning, setScanning] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [bucket, setBucket] = useState<ImportBucket>('addable')
  const [query, setQuery] = useState('')
  const [visibleCount, setVisibleCount] = useState(PAGE)
  const [pasteOpen, setPasteOpen] = useState(false)
  const [paths, setPaths] = useState('')
  const [selectedGroup, setGroup] = useState('')
  const group = selectedGroup === NEW_GROUP || groups.some(g => g.id === selectedGroup) ? selectedGroup : ''
  const [groupName, setGroupName] = useState('')
  const registered = useEngineState(s => s.projects)
  const projects = registered.filter(p => machineOf(p.id) === 'local')
  // 只取消已移出项目的登记状态。主进程还按真实路径识别软链接，不能用字符串重算整个清单。
  const previousProjects = useRef(registered)
  useEffect(() => {
    const current = new Set(registered.map(p => p.id))
    const removed = new Set(
      previousProjects.current.filter(p => machineOf(p.id) === 'local' && !current.has(p.id)).map(p => p.path),
    )
    previousProjects.current = registered
    if (!local || !removed.size) return
    setCandidates(items => items.map(item => (removed.has(item.path) ? { ...item, added: false } : item)))
    setPicked(selected => new Set([...selected].filter(path => !removed.has(path))))
  }, [registered, local])
  const [projectId, setProjectId] = useState('')
  const [migration, setMigration] = useState<(typeof projects)[number] | null>(null)
  const project = projects.find(p => p.id === projectId) ?? projects[0]
  const known = useRef(new Set<string>())

  const load = useCallback(async (fn: () => Promise<ProjectImportBatch | null>): Promise<boolean> => {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const next = await fn()
      if (!next) return false
      setWarnings(previous => [...new Set([...previous, ...next.warnings])])
      if (!next.candidates.some(c => !known.current.has(c.path))) setNotice(tr('projectImport.noDetected'))
      const before = new Set(known.current)
      for (const c of next.candidates) known.current.add(c.path)
      setCandidates(previous => mergeImportCandidates(previous, next.candidates))
      setPicked(previous => mergePicked(previous, before, next.candidates))
      return true
    } catch (e) {
      setError(translateMessage(e instanceof Error ? e.message : String(e)))
      return false
    } finally {
      setBusy(false)
    }
  }, [])

  const scan = useCallback(async (): Promise<void> => {
    setScanning(true)
    await load(scanProjectImports)
    // 重新扫描时「没读到新的」不用提示：卡片上的数字已经说明了
    setNotice(null)
    setScanning(false)
  }, [load])

  useEffect(() => {
    if (local) void scan()
  }, [local, scan])

  if (!local)
    return (
      <section>
        <p className="mb-5 text-meta text-fg-muted">{tr('projectImport.localOnly')}</p>
        <CodexImportCard onOpened={closeSettings} />
      </section>
    )

  const counts = countBuckets(candidates, hidden)
  const rows = filterCandidates(candidates, bucket, query, hidden)
  const allState = selectAllState(rows, picked)
  // 来源卡片取消勾选后，那些项目即使勾着也不加
  const chosen = candidates.filter(c => isSelectable(c) && picked.has(c.path) && isVisible(c, hidden))
  const newGroup = group === NEW_GROUP
  const trimmedName = Array.from(groupName.trim()).slice(0, GROUP_NAME_LIMIT).join('')
  const failedPaths = new Set(failures.map(f => f.path))

  const toggle = (path: string): void =>
    setPicked(previous => {
      const next = new Set(previous)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  const toggleAll = (): void =>
    setPicked(previous => {
      const next = new Set(previous)
      for (const c of rows.filter(isSelectable)) {
        if (allState === 'all') next.delete(c.path)
        else next.add(c.path)
      }
      return next
    })
  const remove = (paths: readonly string[]): void => {
    const drop = new Set(paths)
    setCandidates(previous => previous.filter(c => !drop.has(c.path)))
    setPicked(previous => new Set([...previous].filter(p => !drop.has(p))))
    for (const p of drop) known.current.delete(p)
  }

  const confirm = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const result = await addProjectPaths(
        chosen.map(c => c.path),
        { quiet: true },
      )
      if (!result) return
      const ids = [...result.added, ...result.existing].map(p => p.id)
      if (ids.length && (newGroup ? trimmedName : group)) {
        const current = getSidebarPrefs().groups ?? []
        if (newGroup) {
          const id = newGroupId()
          setProjectGroups(createGroup(current, { id, name: trimmedName }, ids))
          // 之后的批次（包括重试）接着放进这个新分区
          setGroup(id)
          setGroupName('')
        } else setProjectGroups(addToGroup(current, group, ids))
      }
      const fresh = Object.fromEntries(result.added.map(p => [p.path, p.id]))
      setAddedIds(previous => ({ ...previous, ...fresh }))
      // 后台查，限制并发；失败当没有，不影响导入
      void prefetchResumeCounts(result.added.map(p => p.id)).catch(() => undefined)
      const done = new Set([...result.added, ...result.existing].map(p => p.path))
      setCandidates(previous => previous.map(c => (done.has(c.path) ? { ...c, added: true } : c)))
      setPicked(new Set(result.failed.map(f => f.path)))
      setFailures(result.failed)
      const summary = addedSummary(result) ?? (result.added.length ? tr('projectImport.added', { n: 1 }) : null)
      if (summary && !result.failed.length) toast(summary)
      if (result.added.length && !result.failed.length) onImported()
    } catch (e) {
      setError(translateMessage(e instanceof Error ? e.message : String(e)))
    } finally {
      setBusy(false)
    }
  }

  const disabled = busy || scanning
  const empty = !scanning && !candidates.length

  return (
    <section className="flex flex-col gap-5">
      <div className="rounded-xl border border-line-subtle bg-surface p-5 shadow-sm">
        <div
          data-setting-title={tr('projectImport.fromTools')}
          className="mb-2 flex items-center justify-between gap-3"
        >
          <h3 className="text-section font-semibold text-fg">{tr('projectImport.fromTools')}</h3>
          <Button disabled={disabled} onClick={() => void scan()}>
            {tr('projectImport.rescan')}
          </Button>
        </div>
        <p className="mb-4 text-meta text-fg-muted">{tr('projectImport.toolsHint')}</p>
        <div className="grid grid-cols-4 gap-2.5 @max-[780px]:grid-cols-2 @max-[460px]:grid-cols-1">
          {IMPORT_TOOLS.map(tool => {
            const { total, addable } = toolCounts(candidates, tool.name)
            // Antigravity 没有能选的清单（问 agy 本身）
            const chooseList = tool.id !== 'antigravity' && (
              <button
                type="button"
                disabled={disabled}
                title={tr('projectImport.chooseListHint', { tool: tool.name })}
                onClick={async () => {
                  if (await load(() => pickProjectImports(tool.id as ProjectImportPicker))) {
                    setHidden(prev => {
                      const next = new Set(prev)
                      next.delete(tool.name)
                      return next
                    })
                  }
                }}
                className="text-accent-fg hover:underline disabled:opacity-45"
              >
                {tr('projectImport.chooseList')}
              </button>
            )
            if (scanning || !total)
              return (
                <ToolCard key={tool.id} id={tool.id} name={tool.name} reading={scanning}>
                  {scanning ? (
                    tr('projectImport.reading')
                  ) : (
                    <>
                      {tr('projectImport.toolNone')}
                      {chooseList && <> · {chooseList}</>}
                    </>
                  )}
                </ToolCard>
              )
            const on = !hidden.has(tool.name)
            return (
              <ToolCard
                key={tool.id}
                id={tool.id}
                name={tool.name}
                on={on}
                label={tr('projectImport.toggleTool', { tool: tool.name })}
                disabled={disabled}
                onPress={() =>
                  setHidden(previous => {
                    const next = new Set(previous)
                    if (on) next.add(tool.name)
                    else next.delete(tool.name)
                    return next
                  })
                }
              >
                {tr('projectImport.toolFound', { n: total })} ·{' '}
                {addable ? (
                  <span className="text-accent-fg">{tr('projectImport.toolAddable', { n: addable })}</span>
                ) : (
                  tr('projectImport.toolAllAdded')
                )}
              </ToolCard>
            )
          })}
        </div>

        <div className="mt-2.5 flex flex-wrap items-center gap-1">
          <span className="mr-1 text-label text-fg-faint">{tr('projectImport.manual')}</span>
          <Button
            variant="ghost"
            icon={FolderPlus}
            disabled={disabled}
            className="h-7 px-2 text-meta font-normal"
            onClick={() => void load(() => pickProjectImports('folders'))}
          >
            {tr('projectImport.chooseFolders')}
          </Button>
          <Button
            variant="ghost"
            icon={FolderInput}
            disabled={disabled}
            className="h-7 px-2 text-meta font-normal"
            onClick={() => void load(() => pickProjectImports('parent'))}
          >
            {tr('projectImport.scanParent')}
          </Button>
          <Button
            variant="ghost"
            icon={ClipboardList}
            disabled={disabled}
            aria-expanded={pasteOpen}
            className={cn('h-7 px-2 text-meta font-normal', pasteOpen && 'bg-selected text-fg')}
            onClick={() => setPasteOpen(open => !open)}
          >
            {tr('projectImport.pastePaths')}
          </Button>
        </div>
        {pasteOpen && (
          <div className="mt-2 rounded-lg border border-line bg-subtle p-2.5">
            <textarea
              autoFocus
              aria-label={tr('projectImport.pastePaths')}
              value={paths}
              disabled={disabled}
              rows={3}
              spellCheck={false}
              onChange={e => setPaths(e.target.value)}
              placeholder={tr('projectImport.pathHint')}
              className="w-full resize-y rounded-md border border-line bg-surface p-2 font-mono text-meta text-fg outline-none focus:border-accent-line"
            />
            <div className="mt-2 flex items-center gap-2">
              <span className="mr-auto text-label text-fg-faint">{tr('projectImport.pathFileHint')}</span>
              <Button
                disabled={disabled}
                className="h-7 px-2.5 text-meta"
                onClick={() => void load(() => pickProjectImports('paths'))}
              >
                {tr('projectImport.pathFile')}
              </Button>
              <Button
                disabled={disabled || !paths.trim()}
                className="h-7 px-2.5 text-meta"
                onClick={() =>
                  void load(() => previewProjectPaths(paths)).then(ok => {
                    if (ok) setPaths('')
                  })
                }
              >
                {tr('projectImport.addToList')}
              </Button>
            </div>
          </div>
        )}

        {(error || notice || !!warnings.length) && (
          <div className="mt-3 space-y-1 text-meta">
            {error && (
              <p role="alert" className="text-danger">
                {error}
              </p>
            )}
            {notice && (
              <p role="status" className="text-fg-muted">
                {notice}
              </p>
            )}
            {warnings.map(w => (
              <p key={w} className="text-warn-fg">
                {translateMessage(w)}
              </p>
            ))}
          </div>
        )}

        {!!failures.length && (
          <div
            role="alert"
            className="mt-4 flex items-start gap-2.5 rounded-lg border border-danger/25 bg-danger/[0.08] px-3 py-2.5 text-meta"
          >
            <AlertCircle size={16} className="mt-0.5 shrink-0 text-danger" />
            <div className="min-w-0 flex-1">
              <div className="font-medium text-fg">{tr('projectImport.failedTitle', { n: failures.length })}</div>
              <ul className="mt-0.5 max-h-20 overflow-auto text-fg-muted">
                {failures.map(f => (
                  <li key={f.path} className="break-all">
                    <span className="font-mono">{folderName(f.path)}</span>：{translateMessage(f.error)}
                  </li>
                ))}
              </ul>
            </div>
            <Button disabled={disabled} className="h-7 px-2.5 text-meta" onClick={() => void confirm()}>
              {tr('projectImport.retry')}
            </Button>
          </div>
        )}

        {empty ? (
          <div className="mt-5 rounded-lg border border-dashed border-line-strong px-5 py-9 text-center text-meta text-fg-muted">
            <div className="mx-auto mb-3 grid size-11 place-items-center rounded-xl bg-subtle text-fg-faint">
              <Inbox size={22} strokeWidth={1.5} />
            </div>
            <div className="mb-1 text-ui font-medium text-fg">{tr('projectImport.emptyTitle')}</div>
            <div>{tr('projectImport.emptyHint')}</div>
            <div className="mt-3.5 flex justify-center gap-2">
              <Button
                icon={FolderPlus}
                disabled={disabled}
                onClick={() => void load(() => pickProjectImports('folders'))}
              >
                {tr('projectImport.chooseFolders')}
              </Button>
              <Button
                icon={FolderInput}
                disabled={disabled}
                onClick={() => void load(() => pickProjectImports('parent'))}
              >
                {tr('projectImport.scanParent')}
              </Button>
            </div>
          </div>
        ) : (
          counts.addable + counts.added + counts.invalid > 0 && (
            <>
              <div className="mt-5 mb-2 flex flex-wrap items-center gap-2">
                <label className="flex h-8 min-w-48 flex-1 items-center gap-2 rounded-lg border border-transparent bg-surface px-2.5 shadow-sm transition-colors focus-within:border-accent-line">
                  <Search size={14} className="shrink-0 text-fg-faint" />
                  <input
                    aria-label={tr('projectImport.search')}
                    value={query}
                    disabled={scanning}
                    onChange={e => {
                      setQuery(e.target.value)
                      setVisibleCount(PAGE)
                    }}
                    placeholder={tr('projectImport.search')}
                    spellCheck={false}
                    className="min-w-0 flex-1 bg-transparent text-ui text-fg outline-none placeholder:text-fg-faint"
                  />
                </label>
                <Segmented
                  label={tr('projectImport.filter')}
                  value={bucket}
                  disabled={scanning}
                  onChange={value => {
                    setBucket(value)
                    setVisibleCount(PAGE)
                  }}
                  options={(['addable', 'added', 'invalid'] as const).map(value => ({
                    value,
                    label: `${tr(`projectImport.bucket.${value}`)} ${counts[value]}`,
                  }))}
                />
              </div>

              <div className="overflow-hidden rounded-xl bg-surface shadow-sm">
                <div className="grid h-8 grid-cols-[36px_minmax(0,1fr)_176px_96px_32px] items-center border-b border-line-subtle/55 bg-subtle/75 text-label text-fg-muted @max-[720px]:grid-cols-[36px_minmax(0,1fr)_96px_32px]">
                  <span className="grid place-items-center">
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={allState === 'all' ? true : allState === 'some' ? 'mixed' : false}
                      aria-label={tr('projectImport.selectAllRows')}
                      disabled={disabled || !rows.some(isSelectable)}
                      onClick={toggleAll}
                      className={cn(
                        'grid size-4 place-items-center rounded border-[1.5px] disabled:opacity-40',
                        allState === 'none'
                          ? 'border-line-strong bg-surface'
                          : 'border-accent bg-accent text-accent-on',
                      )}
                    >
                      {allState === 'all' ? (
                        <Check size={11} strokeWidth={3.2} />
                      ) : allState === 'some' ? (
                        <Minus size={11} strokeWidth={3.2} />
                      ) : null}
                    </button>
                  </span>
                  <span>{tr('projectImport.column.project')}</span>
                  <span className="@max-[720px]:hidden">{tr('projectImport.column.source')}</span>
                  <span>{tr('projectImport.column.status')}</span>
                  <span />
                </div>
                {scanning ? (
                  Array.from({ length: 5 }, (_, i) => (
                    <div
                      key={i}
                      className="grid h-12 grid-cols-[36px_minmax(0,1fr)_176px] items-center border-t border-line-subtle first:border-t-0"
                    >
                      <span />
                      <span className="space-y-1.5 pr-4">
                        <span
                          className="block h-2.5 animate-pulse rounded bg-selected"
                          style={{ width: `${40 + ((i * 13) % 30)}%` }}
                        />
                        <span
                          className="block h-2 animate-pulse rounded bg-subtle"
                          style={{ width: `${55 + ((i * 7) % 25)}%` }}
                        />
                      </span>
                      <span className="block h-2.5 w-16 animate-pulse rounded bg-subtle" />
                    </div>
                  ))
                ) : rows.length ? (
                  <ul>
                    {rows.slice(0, visibleCount).map(c => {
                      const can = isSelectable(c)
                      const on = can && picked.has(c.path)
                      const status = bucketOf(c)
                      return (
                        <li
                          key={c.path}
                          className={cn(
                            'group grid min-h-12 grid-cols-[36px_minmax(0,1fr)_176px_96px_32px] items-center border-t border-line-subtle first:border-t-0 @max-[720px]:grid-cols-[36px_minmax(0,1fr)_96px_32px]',
                            on ? 'bg-accent-soft/40 hover:bg-accent-soft/65' : can && 'hover:bg-hover',
                          )}
                        >
                          <label className="contents">
                            <span className="grid place-items-center">
                              {can && (
                                <input
                                  type="checkbox"
                                  checked={on}
                                  disabled={disabled}
                                  onChange={() => toggle(c.path)}
                                  className="size-4 accent-[var(--color-accent)]"
                                />
                              )}
                            </span>
                            <span
                              className={cn('flex min-w-0 items-center gap-2.5 py-1.5 pr-2', can && 'cursor-pointer')}
                              title={c.path}
                            >
                              {status === 'invalid' ? (
                                <FolderX size={16} strokeWidth={1.5} className="shrink-0 text-fg-faint" />
                              ) : (
                                <Folder size={16} strokeWidth={1.5} className="shrink-0 text-fg-faint" />
                              )}
                              <span className="min-w-0">
                                <span className={cn('block truncate text-ui font-medium', !can && 'text-fg-muted')}>
                                  {c.name}
                                </span>
                                {/* 路径太长时保留末尾（文件夹名比盘符更有用） */}
                                <span dir="rtl" className="block truncate text-left font-mono text-label text-fg-faint">
                                  <bdi>{c.path}</bdi>
                                </span>
                                {addedIds[c.path] && (
                                  <ResumeHintLink projectId={addedIds[c.path]} fetch={false} className="block" />
                                )}
                              </span>
                            </span>
                          </label>
                          <span className="flex min-w-0 flex-wrap gap-1 pr-2 @max-[720px]:hidden">
                            {c.sources.map(s => (
                              <span
                                key={s}
                                title={s}
                                className="max-w-full truncate rounded border border-line-subtle bg-subtle px-1.5 text-[11px] leading-[18px] text-fg-secondary"
                              >
                                {sourceLabel(s)}
                              </span>
                            ))}
                          </span>
                          <span>
                            {failedPaths.has(c.path) ? (
                              <span className="rounded-full bg-danger/10 px-2 text-label leading-5 text-danger">
                                {tr('projectImport.failedStatus')}
                              </span>
                            ) : status === 'added' ? (
                              <span className="rounded-full bg-subtle px-2 text-label leading-5 text-fg-muted">
                                {tr('projectImport.alreadyAdded')}
                              </span>
                            ) : status === 'invalid' ? (
                              <span className="rounded-full bg-warn/15 px-2 text-label leading-5 text-warn-fg">
                                {c.issue && tr(`projectImport.issue.${c.issue}`)}
                              </span>
                            ) : null}
                          </span>
                          <button
                            type="button"
                            disabled={disabled}
                            aria-label={tr('projectImport.removeCandidate', { name: c.name })}
                            title={tr('projectImport.removeCandidate', { name: c.name })}
                            onClick={() => remove([c.path])}
                            className="grid size-6 place-items-center rounded text-fg-faint opacity-0 group-hover:opacity-100 hover:bg-hover hover:text-fg focus-visible:opacity-100"
                          >
                            <X size={14} />
                          </button>
                        </li>
                      )
                    })}
                  </ul>
                ) : (
                  <p className="px-4 py-7 text-center text-meta text-fg-faint">
                    {query.trim()
                      ? tr('projectImport.noMatch')
                      : tr(
                          bucket === 'addable'
                            ? 'projectImport.allDone'
                            : bucket === 'added'
                              ? 'projectImport.noneAdded'
                              : 'projectImport.noneInvalid',
                        )}
                  </p>
                )}
              </div>
              {rows.length > visibleCount && (
                <Button
                  variant="ghost"
                  className="mt-2 h-7 self-start px-2 text-meta"
                  onClick={() => setVisibleCount(count => count + PAGE)}
                >
                  {tr('projectImport.showMore', { n: Math.min(visibleCount, rows.length), total: rows.length })}
                </Button>
              )}
              {!scanning && (
                <div className="mt-2 flex items-center justify-between gap-3 text-label text-fg-faint">
                  <span>
                    {bucket === 'invalid'
                      ? tr('projectImport.footInvalid')
                      : bucket === 'added'
                        ? tr('projectImport.footAdded')
                        : tr('projectImport.footAddable', { n: counts.addable + counts.added + counts.invalid })}
                  </span>
                  {bucket === 'invalid' && !!counts.invalid && (
                    <button
                      type="button"
                      disabled={disabled}
                      onClick={() => {
                        remove(rows.map(c => c.path))
                        setBucket('addable')
                      }}
                      className="shrink-0 text-accent-fg hover:underline"
                    >
                      {tr('projectImport.clearInvalid')}
                    </button>
                  )}
                </div>
              )}
            </>
          )
        )}

        {/* 底部操作栏：贴在设置内容区底部，长列表滚动时也看得到 */}
        <div className="sticky bottom-0 z-10 -mx-5 mt-4 -mb-5 flex flex-wrap items-center gap-3 rounded-b-xl border-t border-line bg-surface/95 px-5 py-4 backdrop-blur">
          <span className="text-ui tabular-nums">
            {scanning ? (
              <span className="flex items-center gap-2 text-fg-muted">
                <Spinner />
                {tr('projectImport.reading')}
              </span>
            ) : (
              tr('projectImport.selectedCount', { n: chosen.length })
            )}
          </span>
          <span className="ml-auto flex flex-wrap items-center gap-1.5 text-meta text-fg-muted">
            {tr('projectImport.groupLabel')}
            <Select
              label={tr('projectImport.groupLabel')}
              value={group}
              disabled={disabled}
              onChange={setGroup}
              options={[
                { value: '', label: tr('projectImport.noGroup') },
                ...groups.map(g => ({ value: g.id, label: g.name })),
                { value: NEW_GROUP, label: tr('projectImport.newGroup') },
              ]}
              fitContent
            />
            {newGroup && (
              <input
                autoFocus
                aria-label={tr('projectImport.groupName')}
                placeholder={tr('projectImport.groupName')}
                value={groupName}
                disabled={disabled}
                maxLength={GROUP_NAME_LIMIT * 2}
                onChange={e => setGroupName(e.target.value)}
                className="h-8 w-36 rounded-md border border-accent-line bg-surface px-2 text-ui text-fg outline-none"
              />
            )}
          </span>
          <Button
            variant="primary"
            disabled={disabled || !chosen.length || (newGroup && !trimmedName)}
            onClick={() => void confirm()}
          >
            {busy ? tr('projectImport.working') : tr('projectImport.importSelected')}
          </Button>
        </div>
      </div>

      <section
        className="rounded-xl border border-line-subtle bg-surface p-5 shadow-sm"
        data-setting-title={tr('projectImport.migration')}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h3 className="flex items-center gap-2 text-section font-semibold text-fg">
              <ToolMark id="codex" /> {tr('projectImport.migration')}
            </h3>
            <p className="mt-1 text-meta text-fg-muted">
              {project ? tr('projectImport.migrationHint') : tr('checks.settings.noProjects')}
            </p>
          </div>
          {project && (
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <select
                aria-label={tr('project.name')}
                title={project.path}
                value={project.id}
                onChange={e => setProjectId(e.target.value)}
                className="h-8 max-w-60 truncate rounded-lg border border-line bg-surface px-2 text-meta text-fg"
              >
                {projects.map(item => (
                  <option key={item.id} value={item.id} title={item.path}>
                    {item.name}
                  </option>
                ))}
              </select>
              <Button onClick={() => setMigration(project)}>{tr('projectImport.records')}</Button>
            </div>
          )}
        </div>
        <details className="mt-3 text-meta text-fg-muted" open={!project || undefined}>
          <summary className="mb-2 cursor-pointer font-medium">{tr('projectImport.otherRecords')}</summary>
          <CodexImportCard onOpened={closeSettings} />
          <details>
            <summary className="mb-2 cursor-pointer font-medium">{tr('codexImport.legacy')}</summary>
            <ResumeScanCard onOpened={closeSettings} />
          </details>
        </details>
      </section>
      {migration && (
        <ImportSessionsDialog project={migration} engine="codex" sessions={null} onClose={() => setMigration(null)} />
      )}
    </section>
  )
}
