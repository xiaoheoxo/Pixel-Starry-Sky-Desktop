// 右栏「PR」页（docs/ui/feature-gaps-batch2.md §5 第一期）：按当前项目的 origin 列 GitHub 上开着的 PR（我的 / 等我审 / 全部），
// 一行一个 PR，点开看检查（GitHub Actions 没过的能再展开看步骤，点步骤在浏览器打开那一步的日志）和操作：
// 检出为副本开会话（已经有就「打开会话」）、合并（沿用概况的合并确认框）、在 GitHub 打开。
// 打开页时读一次，之后看得见时每 5 分钟、或手动刷新。gh 在本机跑；不是 GitHub、没装 / 没登录 gh 时写原因
import { isChatProject } from '@pixelsky/protocol'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Check,
  ChevronDown,
  CircleDashed,
  ExternalLink,
  GitBranch,
  GitMerge,
  GitPullRequest,
  MessageSquare,
  RefreshCw,
  X,
  type LucideIcon,
} from 'lucide-react'
import { cn, Segmented, Spinner, useToast } from '@/ui'
import { useI18n } from '@/i18n/I18nProvider'
import { tr, translateMessage, type TranslationKey } from '@/i18n/core'
import { OPEN_SESSION_EVENT, useEngineState } from '@/features/engine'
import { appendComposerDraft } from '@/features/engine/drafts'
import { relativeTime } from '@/features/engine/labels'
import { cleanIpcError } from '@/features/account/useStore'
import { openUrl } from '@/features/sidebar/PrCard'
import { demo as demoData } from '@/data/demo'
import type { WorkspaceChoice } from '../../../../../shared/types/machines'
import type { PrCheck } from '../../../../../shared/types/session-status'
import {
  prCheckoutPrompt,
  PR_LIST_LIMIT,
  type PrListFilter,
  type PrListItem,
  type PrListResult,
  type PrRunJob,
  type PrRunState,
} from '../../../../../shared/types/prs'
import { useProjectContext } from '../projectContext'
import { EmptyState, PanelCard } from '../PanelSurface'
import { NoProject, ToolError, ToolsHeader, useRemember } from '../ToolsUi'
import { CHECK_ICON, MergeDialog } from '../overview/PrSection'
import { canMergePr } from '../overview/overviewModel'
import { Pill, Tag } from '../overview/Section'
import {
  blockedView,
  checkoutInputOf,
  existingSessions,
  hasSteps,
  isPrFilter,
  prBranch,
  PR_FILTERS,
  PR_REFRESH_MS,
  REVIEW_LABEL,
} from './prsModel'

/** 刚看过（30 秒内）又切回这一页时不重读 */
const REOPEN_QUIET_MS = 30_000
const GH_INSTALL_URL = 'https://cli.github.com/'

export function PrsPanel({ active }: { active: boolean }) {
  const ctx = useProjectContext()
  return ctx.projectId && !isChatProject(ctx.projectId) ? (
    <PrsBody key={ctx.projectId} projectId={ctx.projectId} name={ctx.name} demo={ctx.demo} active={active} />
  ) : (
    <NoProject chat={isChatProject(ctx.projectId)} />
  )
}

function PrsBody({
  projectId,
  name,
  demo,
  active,
}: {
  projectId: string
  name: string
  demo: boolean
  active: boolean
}) {
  useI18n()
  const toast = useToast()
  const [stored, setFilter] = useRemember<PrListFilter>('pixelsky.prs.filter', 'all')
  const filter: PrListFilter = isPrFilter(stored) ? stored : 'all'
  const [result, setResult] = useState<PrListResult | null>(null)
  const [workspaces, setWorkspaces] = useState<WorkspaceChoice[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [expanded, setExpanded] = useState<string | null>(null)
  const [checkingOut, setCheckingOut] = useState<string | null>(null)
  const [merging, setMerging] = useState<PrListItem | null>(null)
  const seq = useRef(0)
  const last = useRef<{ filter: PrListFilter; at: number } | null>(null)

  const loadWorkspaces = useCallback(async (): Promise<WorkspaceChoice[]> => {
    if (demo || !window.pixelsky?.machines) return []
    return window.pixelsky.machines.workspaces(projectId).catch(() => [])
  }, [demo, projectId])

  const load = useCallback(async (): Promise<void> => {
    const id = ++seq.current
    last.current = { filter, at: Date.now() }
    setLoading(true)
    setError('')
    try {
      const [next, spaces] = await Promise.all([
        demo ? demoData().prs.list(filter) : window.pixelsky!.prs.list(projectId, filter),
        loadWorkspaces(),
      ])
      // 期间又换了筛选、又点了刷新：只留最后一次的结果
      if (id !== seq.current) return
      setResult(next)
      setWorkspaces(spaces)
    } catch (e) {
      if (id === seq.current) setError(cleanIpcError(e, String(e)))
    } finally {
      if (id === seq.current) setLoading(false)
    }
  }, [demo, filter, projectId, loadWorkspaces])

  useEffect(() => {
    if (!active) return
    const prev = last.current
    if (!prev || prev.filter !== filter || Date.now() - prev.at >= REOPEN_QUIET_MS) void load()
    // 窗口最小化、收进托盘时不查；回到前台时离上次超过 5 分钟就补一次
    const visible = (): boolean => document.visibilityState === 'visible'
    const timer = setInterval(() => {
      if (visible()) void load()
    }, PR_REFRESH_MS)
    const onVisible = (): void => {
      if (visible() && Date.now() - (last.current?.at ?? 0) >= PR_REFRESH_MS) void load()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [active, filter, load])

  const sessions = useEngineState(s => s.sessions)
  const prs = useMemo(() => (result?.status === 'ok' ? result.prs : []), [result])
  const existing = useMemo(() => {
    if (demo) return new Map(Object.entries(demoData().prs.sessions))
    const lite = sessions.map(s => ({
      id: s.record.id,
      cwd: s.record.cwd,
      archived: !!s.record.archivedAt,
      updatedAt: s.record.updatedAt,
    }))
    return existingSessions(prs, workspaces, lite)
  }, [demo, prs, workspaces, sessions])

  const openSession = (sessionId: string): void => {
    window.dispatchEvent(new CustomEvent(OPEN_SESSION_EVENT, { detail: { sessionId } }))
  }
  const checkout = async (pr: PrListItem): Promise<void> => {
    if (demo) return toast(tr('prs.demoOnly'))
    if (checkingOut) return
    setCheckingOut(pr.url)
    try {
      const r = await window.pixelsky!.prs.checkout(projectId, checkoutInputOf(pr))
      // 新开的会话：输入框里写好开场白，不自动发；已经有的会话只打开
      if (!r.existing) appendComposerDraft(r.sessionId, prCheckoutPrompt(pr))
      openSession(r.sessionId)
      if (r.mismatch) toast(tr('prs.checkoutMismatch', { branch: prBranch(pr) }), { duration: 6000 })
      const spaces = await loadWorkspaces()
      setWorkspaces(spaces)
    } catch (e) {
      toast(tr('prs.checkoutFailed', { error: translateMessage(cleanIpcError(e, String(e))) }))
    } finally {
      setCheckingOut(null)
    }
  }

  const blocked = result ? blockedView(result.status) : null
  const failure = error || (result?.status === 'error' ? (result.message ?? '') : '')
  const empty = PR_FILTERS.find(f => f.id === filter)!.empty
  return (
    // data-overview：Tag、Pill 的灰底（--ov-chip）只在这个属性下有值，借概况的胶囊配色
    <div data-tools-prs data-overview className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-3">
      <ToolsHeader
        title={tr('workspace.prs')}
        subtitle={result?.repo ?? name}
        busy={loading}
        refresh={() => void load()}
      />
      <Segmented
        label={tr('prs.filters')}
        size="sm"
        className="self-start"
        value={filter}
        options={PR_FILTERS.map(f => ({ value: f.id, label: tr(f.label) }))}
        onChange={next => {
          setExpanded(null)
          setFilter(next)
        }}
      />
      {failure && <ToolError error={tr('prs.loadFailed', { error: translateMessage(failure) })} />}
      {blocked ? (
        <PanelCard>
          <div data-prs-blocked={result!.status} className="flex flex-col items-center gap-3 py-8">
            <EmptyState icon={GitPullRequest} title={tr(blocked.title)} hint={tr(blocked.hint)} />
            {blocked.install && (
              <Pill onClick={() => void openUrl(GH_INSTALL_URL, toast)}>
                <ExternalLink size={13} strokeWidth={1.6} />
                {tr('prs.installGh')}
              </Pill>
            )}
          </div>
        </PanelCard>
      ) : !result && loading ? (
        <p className="flex items-center gap-2 py-6 text-list text-fg-muted">
          <Spinner size={14} />
          {tr('prs.loading')}
        </p>
      ) : result?.status === 'ok' && !prs.length ? (
        <p className="py-6 text-center text-list text-fg-muted">{tr(empty)}</p>
      ) : (
        prs.map(pr => (
          <PrRow
            key={pr.url}
            pr={pr}
            demo={demo}
            open={expanded === pr.url}
            onToggle={() => setExpanded(v => (v === pr.url ? null : pr.url))}
            session={existing.get(pr.url) ?? null}
            busy={checkingOut === pr.url}
            disabled={!!checkingOut}
            onCheckout={() => void checkout(pr)}
            onOpenSession={openSession}
            onMerge={() => setMerging(pr)}
          />
        ))
      )}
      {prs.length >= PR_LIST_LIMIT && (
        <p className="text-center text-meta text-fg-faint">{tr('prs.limitHint', { count: prs.length })}</p>
      )}
      {merging && (
        <MergeDialog
          pr={merging}
          merge={async (method, deleteBranch) => {
            if (!demo) await window.pixelsky!.prs.merge(merging.url, method, deleteBranch)
            void load()
          }}
          onClose={() => setMerging(null)}
        />
      )}
    </div>
  )
}

const ICON_TONE: Record<PrListItem['state'], string> = {
  open: 'bg-success/14 text-success',
  draft: 'bg-ov-chip text-fg-muted',
  merged: 'bg-accent-soft text-accent-fg',
  closed: 'bg-danger/15 text-danger',
}

const CI_LOOK: Record<NonNullable<PrListItem['ci']>, { icon: LucideIcon; tone: string; label: TranslationKey }> = {
  pass: { icon: Check, tone: 'text-success', label: 'sidebar.status.pr.ciPass' },
  pending: { icon: RefreshCw, tone: 'text-warn', label: 'sidebar.status.pr.ciPending' },
  fail: { icon: X, tone: 'text-danger', label: 'sidebar.status.pr.ciFailAny' },
}

function PrRow({
  pr,
  demo,
  open,
  onToggle,
  session,
  busy,
  disabled,
  onCheckout,
  onOpenSession,
  onMerge,
}: {
  pr: PrListItem
  demo: boolean
  open: boolean
  onToggle: () => void
  session: string | null
  busy: boolean
  disabled: boolean
  onCheckout: () => void
  onOpenSession: (sessionId: string) => void
  onMerge: () => void
}) {
  const toast = useToast()
  const updated = pr.updatedAt ? Date.parse(pr.updatedAt) : NaN
  const ci = pr.ci ? CI_LOOK[pr.ci] : null
  const CiIcon = ci?.icon
  return (
    <article
      data-pr-row={pr.number}
      className="shrink-0 overflow-hidden rounded-lg border border-line-card bg-surface shadow-sm"
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="flex w-full min-w-0 flex-col gap-1 p-3 text-left hover:bg-hover"
      >
        <span className="flex w-full min-w-0 items-center gap-2">
          <span className={cn('grid size-6 shrink-0 place-items-center rounded-full', ICON_TONE[pr.state])}>
            <GitPullRequest size={13} strokeWidth={1.6} />
          </span>
          <span title={pr.title} className="min-w-0 flex-1 truncate text-list text-fg">
            <b className="mr-1 font-semibold">#{pr.number}</b>
            {pr.title}
          </span>
          {ci && CiIcon && (
            <CiIcon
              size={13}
              strokeWidth={2}
              className={cn('shrink-0', ci.tone)}
              aria-label={tr(ci.label)}
              role="img"
            />
          )}
          {!Number.isNaN(updated) && (
            <span
              title={tr('prs.updatedAt', { time: new Date(updated).toLocaleString() })}
              className="shrink-0 text-meta text-fg-faint tabular-nums"
            >
              {relativeTime(updated)}
            </span>
          )}
        </span>
        <span
          title={`${pr.author} · ${pr.head} → ${pr.base}`}
          className="block w-full truncate pl-8 text-label text-fg-faint"
        >
          {pr.author ? `${tr('prs.by', { author: pr.author })} · ` : ''}
          <span className="font-mono">
            {pr.head} → {pr.base}
          </span>
        </span>
        <span className="flex flex-wrap items-center gap-[5px] pl-8">
          {pr.state === 'draft' && <Tag>{tr('sidebar.status.pr.draft')}</Tag>}
          {pr.ci === 'fail' && (
            <Tag tone="bad" icon={X}>
              {pr.ciFailed > 0
                ? tr('sidebar.status.pr.ciFail', { count: pr.ciFailed })
                : tr('sidebar.status.pr.ciFailAny')}
            </Tag>
          )}
          {pr.conflict && (
            <Tag tone="bad" icon={X}>
              {tr('sidebar.status.pr.conflict')}
            </Tag>
          )}
          {pr.reviewDecision && (
            <Tag tone={pr.reviewDecision === 'approved' ? 'ok' : pr.reviewDecision === 'changes' ? 'warn' : 'default'}>
              {tr(REVIEW_LABEL[pr.reviewDecision])}
            </Tag>
          )}
          {pr.fork && <Tag tone="warn">{tr('prs.fork')}</Tag>}
          <span className="ml-0.5 text-label tabular-nums">
            <span className="text-success">+{pr.additions}</span> <span className="text-danger">−{pr.deletions}</span>
          </span>
          <ChevronDown
            size={12}
            className={cn('ml-auto shrink-0 text-fg-muted transition-transform', open && 'rotate-180')}
          />
        </span>
      </button>
      {open && (
        <div data-pr-detail className="border-t border-line px-3 pt-2 pb-3 pl-11">
          {pr.checks?.length ? (
            <ul data-pr-checks className="space-y-0.5">
              {pr.checks.map((c, i) => (
                // 按检查地址认：CI 重跑换了运行，展开的步骤、读到的 job 不留到新的那次上
                <CheckRow key={c.url || c.name + i} check={c} demo={demo} />
              ))}
            </ul>
          ) : (
            <p className="text-meta text-fg-muted">{tr('overview.prNoChecks')}</p>
          )}
          <div className="flex flex-wrap items-center gap-1.5 pt-2.5">
            {session ? (
              <Pill tone="primary" title={tr('prs.openSessionHint')} onClick={() => onOpenSession(session)}>
                <MessageSquare size={13} strokeWidth={1.6} />
                {tr('prs.openSession')}
              </Pill>
            ) : (
              <Pill tone="primary" title={tr('prs.checkoutHint')} disabled={disabled} onClick={onCheckout}>
                {busy ? <Spinner size={12} mono /> : <GitBranch size={13} strokeWidth={1.6} />}
                {tr(busy ? 'prs.checkingOut' : 'prs.checkout')}
              </Pill>
            )}
            {canMergePr(pr, 'ready') && (
              <Pill onClick={onMerge}>
                <GitMerge size={13} strokeWidth={1.6} />
                {tr('overview.prMerge')}
              </Pill>
            )}
            <Pill onClick={() => void openUrl(pr.url, toast)}>
              <ExternalLink size={13} strokeWidth={1.6} />
              {tr('prs.openGithub')}
            </Pill>
          </div>
        </div>
      )}
    </article>
  )
}

/** 一项检查：图标、名字（点了在浏览器打开）；GitHub Actions 没过的能展开看步骤 */
function CheckRow({ check, demo }: { check: PrCheck; demo: boolean }) {
  const toast = useToast()
  const [open, setOpen] = useState(false)
  const [jobs, setJobs] = useState<PrRunJob[] | null>(null)
  const [error, setError] = useState('')
  const look = CHECK_ICON[check.state]
  const Icon = look.icon
  const steps = check.state === 'fail' && hasSteps(check.url)
  const toggle = async (): Promise<void> => {
    const next = !open
    setOpen(next)
    if (!next || jobs) return
    setError('')
    try {
      setJobs(demo ? demoData().prs.runSteps(check.url) : await window.pixelsky!.prs.runSteps(check.url))
    } catch (e) {
      setError(translateMessage(cleanIpcError(e, String(e))))
    }
  }
  return (
    <li>
      <div className="flex min-w-0 items-center gap-1.5 text-meta">
        <Icon size={12} strokeWidth={2} className={cn('shrink-0', look.tone)} aria-label={tr(look.label)} />
        {check.url ? (
          <button
            type="button"
            title={check.url}
            onClick={() => void openUrl(check.url, toast)}
            className="min-w-0 truncate text-left text-fg-secondary hover:text-fg hover:underline"
          >
            {check.name}
          </button>
        ) : (
          <span className="min-w-0 truncate text-fg-secondary">{check.name}</span>
        )}
        {steps && (
          <button
            type="button"
            data-pr-steps-toggle
            aria-expanded={open}
            onClick={() => void toggle()}
            className="ml-auto inline-flex shrink-0 items-center gap-0.5 rounded px-1 text-label text-fg-muted hover:bg-hover hover:text-fg"
          >
            {tr('prs.stepsShow')}
            <ChevronDown size={12} className={cn('transition-transform', open && 'rotate-180')} />
          </button>
        )}
      </div>
      {steps && open && <RunSteps jobs={jobs} error={error} />}
    </li>
  )
}

const STEP_LOOK: Record<PrRunState, { icon: LucideIcon; tone: string; label: TranslationKey }> = {
  fail: { icon: X, tone: 'text-danger', label: 'overview.prCheckFailed' },
  pending: { icon: RefreshCw, tone: 'text-warn', label: 'overview.prCheckPending' },
  pass: { icon: Check, tone: 'text-success', label: 'overview.prCheckPassed' },
  skipped: { icon: CircleDashed, tone: 'text-fg-faint', label: 'prs.stepSkipped' },
}

/** 失败的 job 的步骤：失败那步标红，点了在浏览器打开那一步的日志（不在应用里显示日志正文） */
function RunSteps({ jobs, error }: { jobs: PrRunJob[] | null; error: string }) {
  const toast = useToast()
  if (error) return <p className="mt-0.5 ml-[18px] text-meta text-danger">{tr('prs.stepsFailed', { error })}</p>
  if (!jobs)
    return (
      <p className="mt-0.5 ml-[18px] flex items-center gap-1.5 text-meta text-fg-muted">
        <Spinner size={12} />
        {tr('prs.stepsLoading')}
      </p>
    )
  if (!jobs.some(j => j.steps.length))
    return <p className="mt-0.5 ml-[18px] text-meta text-fg-muted">{tr('prs.stepsEmpty')}</p>
  return (
    <div data-pr-steps className="mt-0.5 mb-1 ml-[18px] space-y-1">
      {jobs.map(job => (
        <ol key={job.url} className="space-y-px">
          {jobs.length > 1 && <li className="text-label text-fg-muted">{job.name}</li>}
          {job.steps.map(step => {
            const look = STEP_LOOK[step.state]
            const StepIcon = look.icon
            return (
              <li key={step.number}>
                <button
                  type="button"
                  title={tr('prs.stepOpen')}
                  onClick={() => void openUrl(step.url, toast)}
                  className={cn(
                    'flex w-full min-w-0 items-center gap-1.5 rounded px-1 text-left text-meta hover:bg-hover',
                    step.state === 'fail' ? 'font-medium text-danger' : 'text-fg-secondary',
                  )}
                >
                  <StepIcon
                    size={11}
                    strokeWidth={2}
                    className={cn('shrink-0', look.tone)}
                    aria-label={tr(look.label)}
                  />
                  <span className="shrink-0 text-fg-faint tabular-nums">{step.number}</span>
                  <span className="min-w-0 truncate">{step.name}</span>
                </button>
              </li>
            )
          })}
        </ol>
      ))}
    </div>
  )
}
