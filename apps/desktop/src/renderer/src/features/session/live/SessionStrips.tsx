import { translateMessage } from '../../../i18n/core'
import { useI18n } from '@/i18n/I18nProvider'
import { tr } from '../../../i18n/core'
// 对话流上方的后台任务条（docs/engines.md §15.3，参考 JuCode TaskStrip）；子智能体在进度卡片里（docs/ui/progress-card.md）
import { useEffect, useState, type ReactNode } from 'react'
import { ChevronDown, ChevronRight, ChevronUp, ExternalLink, Globe, List, Square, SquareTerminal } from 'lucide-react'
import type { AgentRun, AgentRuns, BackgroundTask, TaskOutput } from '@pixelsky/protocol'
import { IconButton, Spinner, cn } from '@/ui'
import { AnsiText } from '@/ui/code/AnsiText'
import { findPorts } from '@/features/coding/bottom/portsModel'
import { bridge, taskKindLabel } from '@/features/engine'
import { isDemo } from '@/data'
import { demo } from '@/data/demo'
import { useOpenTrace } from './trace'
import { coarseDuration, taskSeenAt } from './taskSeen'
import { agoText } from './agentActivity'
import { elapsed, formatDuration, runState } from './agentTrace'
import { formatTokens } from '../../usage/format'
import { LastActivity, isQuiet, sinceLast } from './lastActivity'
import { useNow } from './stepClock'

const LINK = 'shrink-0 rounded px-1.5 py-0.5 text-meta text-fg-muted hover:bg-hover hover:text-fg'

/** 任务条收起 / 展开：本机记住，所有会话共用（docs/ui/subagent-list-nav.md §2.1），默认收起 */
const COLLAPSED_KEY = 'pixelsky.taskStrip.collapsed'
function useCollapsed(): [boolean, (next: boolean) => void] {
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem(COLLAPSED_KEY) !== '0'
    } catch {
      return true
    }
  })
  const set = (next: boolean): void => {
    setCollapsed(next)
    try {
      localStorage.setItem(COLLAPSED_KEY, next ? '1' : '0')
    } catch {
      // 存不下就只管这一次
    }
  }
  return [collapsed, set]
}

/** 收起时那一行的种类计数：「子智能体 3 · 后台命令 1」 */
function kindCounts(tasks: readonly BackgroundTask[]): string {
  const counts = new Map<string, number>()
  for (const t of tasks) counts.set(taskKindLabel(t.kind), (counts.get(taskKindLabel(t.kind)) ?? 0) + 1)
  return [...counts].map(([label, n]) => `${label} ${n}`).join(' · ')
}

/** 行右边：跑了多久 · 最后动作 · tokens（只有追踪里对得上的子智能体才有） */
function RunMeta({ run, now }: { run: AgentRun; now: number }) {
  const s = runState(run.state)
  const time = elapsed(run, s, now)
  return (
    <span data-task-meta className="flex shrink-0 items-center gap-1 text-fg-muted tabular-nums">
      {time > 0 && <span>{formatDuration(time)}</span>}
      {sinceLast(run, now) !== null && (
        <>
          <span className="text-fg-faint">·</span>
          <LastActivity run={run} now={now} bare />
        </>
      )}
      {run.tokens > 0 && (
        <>
          <span className="text-fg-faint">·</span>
          <span>{formatTokens(run.tokens)}</span>
        </>
      )}
    </span>
  )
}

/** 后台命令、监视任务的输出能读回来 */
const hasOutput = (kind: string) => kind.startsWith('local_bash') || kind.startsWith('monitor')

/** 任务行里「停止」等按钮以外的部分：能看追踪的是一个按钮，其余只是一行字 */
function RowMain({
  view,
  className,
  children,
}: {
  view: { onClick: () => void; title: string } | null
  className?: string
  children: ReactNode
}) {
  const box = cn('flex min-w-0 flex-1 items-center', className)
  if (!view) return <span className={box}>{children}</span>
  return (
    <button
      type="button"
      title={view.title}
      onClick={view.onClick}
      className={cn(box, 'group/main press -mx-1 rounded-md px-1 text-left hover:bg-hover')}
    >
      {children}
    </button>
  )
}

/** 后台任务条：每个任务可以停止；后台命令能看输出；多智能体编排能打开追踪 */
export function TaskStrip({
  sessionId,
  tasks,
  bare,
  onOpenPort,
  runs,
  onOpenList,
}: {
  sessionId: string
  tasks: BackgroundTask[]
  /** 放在概况的分组里：不要自己的卡片框 */
  bare?: boolean
  /** 给了就在进度里写着本机地址的任务上带打开按钮 */
  onOpenPort?: (port: number) => void
  /** 追踪数据：子智能体行按任务 id 对上，显示用时、最后动作、tokens（docs/ui/subagent-list-nav.md §2.1） */
  runs?: AgentRuns
  /** 「☰ 列表」：打开追踪面板的总览 */
  onOpenList?: () => void
}) {
  useI18n()
  const openTrace = useOpenTrace()
  const [collapsed, setCollapsed] = useCollapsed()
  const runOf = (t: BackgroundTask): AgentRun | undefined =>
    t.kind.startsWith('local_agent') ? runs?.agents.find(a => a.id === t.id) : undefined
  const tracked = bare ? [] : tasks.flatMap(t => runOf(t) ?? [])
  // 有在跑的子智能体就每秒走（用时、「几秒前」）
  const tick = useNow(tracked.some(a => runState(a.state) === 'running'))
  const [open, setOpen] = useState<string | null>(null)
  const [outputs, setOutputs] = useState<Record<string, TaskOutput | { error: string } | undefined>>({})
  const [stopping, setStopping] = useState<Record<string, true>>({})
  // 概况里显示跑了多久（只到分钟）：半分钟刷新一次
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!bare) return
    const timer = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => window.clearInterval(timer)
  }, [bare])
  if (tasks.length === 0) return null

  const loadOutput = (taskId: string): void => {
    setOutputs(o => ({ ...o, [taskId]: undefined }))
    // 演示模式从演示数据取（docs/ui/demo-conversation.md）
    const request = isDemo
      ? Promise.resolve().then(() => demo().conversations.taskOutput(sessionId, taskId))
      : bridge?.taskOutput(sessionId, taskId)
    request
      ?.then(out => setOutputs(o => ({ ...o, [taskId]: out })))
      .catch((err: Error) => setOutputs(o => ({ ...o, [taskId]: { error: err.message } })))
  }
  const toggleOutput = (taskId: string): void => {
    const next = open === taskId ? null : taskId
    setOpen(next)
    if (next) loadOutput(next)
  }
  const stop = (taskId: string): void => {
    setStopping(s => ({ ...s, [taskId]: true }))
    bridge?.stopTask(sessionId, taskId).catch(() =>
      setStopping(s => {
        const rest = { ...s }
        delete rest[taskId]
        return rest
      }),
    )
  }

  // 2 个及以上能收成一行（docs/ui/subagent-list-nav.md §2.1）；只有 1 个时收不收一样高，不给收
  const foldable = !bare && tasks.length > 1
  const folded = foldable && collapsed
  const listButton = !bare && onOpenList && (
    <button type="button" className={cn(LINK, 'inline-flex items-center gap-1')} onClick={onOpenList}>
      <List size={12} strokeWidth={1.6} />
      {tr('subagentNav.list')}
    </button>
  )
  const latest = tracked.reduce<number | null>((min, a) => {
    const ms = sinceLast(a, tick)
    return ms === null ? min : min === null ? ms : Math.min(min, ms)
  }, null)
  const quiet = tracked.filter(a => isQuiet(sinceLast(a, tick))).length
  const header = foldable && (
    <div data-task-summary className="flex min-w-0 items-center gap-1 text-meta">
      <button
        type="button"
        aria-expanded={!collapsed}
        onClick={() => setCollapsed(!collapsed)}
        className="press -mx-1 flex min-w-0 flex-1 items-center gap-2 rounded-md px-1 py-0.5 text-left hover:bg-hover"
      >
        <Spinner size={12} />
        <span className="min-w-0 truncate text-fg">{kindCounts(tasks)}</span>
        {latest !== null && (
          <span className="shrink-0 text-fg-muted tabular-nums">
            · {tr('subagentNav.stripLatest', { ago: agoText(latest) })}
          </span>
        )}
        {quiet > 0 && <span className="shrink-0 text-warn">· {tr('subagentNav.stripQuiet', { n: quiet })}</span>}
        <span className="flex-1" />
      </button>
      {listButton}
      <button
        type="button"
        className={cn(LINK, 'hover:text-danger')}
        onClick={() => tasks.forEach(t => !stopping[t.id] && stop(t.id))}
      >
        {tr('subagentStop.stopAll')}
      </button>
      <IconButton
        icon={collapsed ? ChevronDown : ChevronUp}
        label={tr(collapsed ? 'subagentNav.expand' : 'subagentNav.collapse')}
        aria-expanded={!collapsed}
        size={22}
        iconSize={13}
        onClick={() => setCollapsed(!collapsed)}
      />
    </div>
  )

  return (
    <div
      data-task-strip
      className={
        bare
          ? 'flex flex-col gap-1'
          : 'flex flex-col gap-1 rounded-xl border border-line bg-surface px-3 py-2 shadow-sm'
      }
    >
      {header}
      {!folded && (
        <div
          className={cn(
            'flex flex-col gap-1',
            // 展开时最多露 5 行，多了在条里滚；看着某个任务的输出时放宽
            !bare && 'overflow-y-auto',
            !bare && (open ? 'max-h-[30vh]' : 'max-h-[8.5rem]'),
            foldable && 'border-t border-line-subtle pt-1',
          )}
        >
          {tasks.map(t => {
            const out = outputs[t.id]
            // 子智能体行点了直接看它自己的对话（任务 id 就是追踪里的智能体 id），编排行打开总览（docs/ui/progress-card.md）
            const agentRow = t.kind.startsWith('local_agent')
            const view =
              openTrace && (agentRow || t.kind.startsWith('local_workflow'))
                ? {
                    onClick: () => openTrace(agentRow ? { agentId: t.id } : undefined),
                    title: tr(
                      agentRow
                        ? 'session.live.SessionStrips.viewSubagentConversation'
                        : 'session.live.ItemRows.viewActivity',
                    ),
                  }
                : null
            const port = onOpenPort && findPorts(t.message ?? '')[0]
            const ops = (
              <>
                {port && (
                  <button
                    type="button"
                    className={cn(
                      LINK,
                      'inline-flex items-center gap-1 bg-accent-soft/65 font-mono text-accent-fg hover:bg-accent-soft hover:text-accent-fg',
                    )}
                    title={tr('portTip.open')}
                    onClick={() => onOpenPort?.(port)}
                  >
                    <Globe size={12} strokeWidth={1.6} />:{port}
                  </button>
                )}
                {hasOutput(t.kind) && (
                  <button type="button" className={LINK} onClick={() => toggleOutput(t.id)}>
                    {open === t.id
                      ? tr('session.live.SessionStrips.collapseOutput')
                      : tr('session.live.SessionStrips.output')}
                  </button>
                )}
                <button
                  type="button"
                  className={cn(LINK, 'hover:text-danger')}
                  disabled={!!stopping[t.id]}
                  onClick={() => stop(t.id)}
                >
                  {stopping[t.id] ? tr('session.CacheMissAlerts.stopping') : tr('session.Composer.stop')}
                </button>
              </>
            )
            const message = t.message && (
              <span className="min-w-0 truncate text-fg-faint" title={t.message}>
                {t.message}
              </span>
            )
            const kind = <span className="shrink-0 text-fg-muted">{taskKindLabel(t.kind)}</span>
            const description = (
              <span className="min-w-0 truncate text-fg" title={t.description}>
                {t.description}
              </span>
            )
            return (
              <div key={t.id} className="min-w-0">
                {/* 概况里（docs/ui/overview-tasks.md）：和项目服务同一种画法。第一行任务名、类型、端口、用时，操作悬停或键盘聚焦才出现；第二行最新一句 */}
                {bare ? (
                  <div
                    data-overview-task={t.id}
                    className="group/task -mx-1 rounded-xl px-1.5 pt-1.5 pb-[7px] text-meta focus-within:bg-hover hover:bg-hover"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <RowMain view={view} className="gap-2">
                        <Spinner size={13} className="mx-px shrink-0" />
                        <b title={view ? undefined : t.description} className="min-w-0 truncate font-medium text-fg">
                          {t.description}
                        </b>
                        <span className="shrink-0 font-mono text-label text-fg-faint">{taskKindLabel(t.kind)}</span>
                        <span className="flex-1" />
                      </RowMain>
                      <span className="flex shrink-0 items-center opacity-0 group-focus-within/task:opacity-100 group-hover/task:opacity-100">
                        {hasOutput(t.kind) && (
                          <IconButton
                            icon={SquareTerminal}
                            label={tr(
                              open === t.id
                                ? 'session.live.SessionStrips.collapseOutput'
                                : 'session.live.SessionStrips.output',
                            )}
                            aria-expanded={open === t.id}
                            size={22}
                            iconSize={13}
                            onClick={() => toggleOutput(t.id)}
                          />
                        )}
                        <IconButton
                          icon={Square}
                          label={tr(stopping[t.id] ? 'session.CacheMissAlerts.stopping' : 'session.Composer.stop')}
                          size={22}
                          iconSize={13}
                          disabled={!!stopping[t.id]}
                          onClick={() => stop(t.id)}
                        />
                      </span>
                      {port && (
                        <button
                          type="button"
                          title={tr('portTip.open')}
                          onClick={() => onOpenPort?.(port)}
                          className="press inline-flex h-5 shrink-0 items-center gap-[3px] rounded-full bg-accent-soft px-2 font-mono text-label font-medium text-accent-fg hover:bg-accent/22"
                        >
                          :{port}
                          <ExternalLink size={11} strokeWidth={1.8} />
                        </button>
                      )}
                      {taskSeenAt(sessionId, t.id) !== null && (
                        <span
                          title={tr('overview.tasks.sinceSeen')}
                          className="shrink-0 text-label text-fg-faint tabular-nums"
                        >
                          {coarseDuration(now - taskSeenAt(sessionId, t.id)!)}
                        </span>
                      )}
                    </div>
                    {t.message && (
                      <p title={t.message} className="mt-1 ml-[23px] truncate font-mono text-label text-fg-muted">
                        {t.message}
                      </p>
                    )}
                  </div>
                ) : (
                  <div className="flex min-w-0 items-center gap-1 text-meta">
                    <RowMain view={view} className="gap-2 py-0.5">
                      <Spinner size={12} />
                      {kind}
                      {description}
                      {message}
                      <span className="flex-1" />
                      {runOf(t) && <RunMeta run={runOf(t)!} now={tick} />}
                      {view && (
                        <ChevronRight
                          size={13}
                          strokeWidth={1.5}
                          className="shrink-0 text-fg-faint opacity-0 group-hover/main:opacity-100 group-focus-visible/main:opacity-100"
                        />
                      )}
                    </RowMain>
                    {!foldable && listButton}
                    {ops}
                  </div>
                )}
                {open === t.id && (
                  <div
                    className={cn(
                      'mt-1 mb-1 rounded-lg bg-subtle px-3 py-2 text-meta',
                      bare ? 'ml-[19px]' : 'ml-5 border border-line',
                    )}
                  >
                    {!out ? (
                      <span className="text-fg-faint">{tr('session.live.SessionStrips.loading')}</span>
                    ) : 'error' in out ? (
                      <span className="text-fg-faint">{translateMessage(out.error)}</span>
                    ) : (
                      <>
                        {out.truncated && (
                          <div className="mb-1 text-fg-faint">
                            {tr('session.live.SessionStrips.showingLastPortionOnly')}
                          </div>
                        )}
                        <pre className="max-h-48 overflow-auto font-mono leading-[1.6] whitespace-pre-wrap text-fg-secondary">
                          {out.output ? <AnsiText text={out.output} /> : tr('session.live.SessionStrips.noOutputYet')}
                        </pre>
                        <button type="button" className={cn(LINK, 'mt-1 -ml-1.5')} onClick={() => loadOutput(t.id)}>
                          {tr('account.AccountMenu.refresh')}{' '}
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

/** 保留模式：主智能体停了，还有后台子智能体在跑（docs/ui/subagent-stop.md §S4） */
export function KeptAgentsStrip({
  count,
  onView,
  onStopAll,
}: {
  count: number
  onView: () => void
  onStopAll: () => void
}) {
  useI18n()
  return (
    <div className="mb-2 flex items-center gap-2 rounded-xl border border-active/40 bg-accent-soft px-3 py-1.5 text-meta text-fg">
      <Spinner size={12} />
      <span className="min-w-0 truncate">{tr('subagentStop.keptStrip', { n: count })}</span>
      <span className="flex-1" />
      <button type="button" className={LINK} onClick={onView}>
        {tr('subagentStop.view')}
      </button>
      <button type="button" className={cn(LINK, 'text-danger hover:text-danger')} onClick={onStopAll}>
        ■ {tr('subagentStop.stopAll')}
      </button>
    </div>
  )
}
