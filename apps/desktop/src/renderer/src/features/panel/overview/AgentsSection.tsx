// 概况 › 智能体（docs/ui/overview-agents.md，样稿 overview-agents-mockup.html 方案 A）：在跑的编排 / 子智能体一块一块列，
// 点开看阶段和每个智能体，历史折成一行；宽表格、浮动窗口、清空历史还在智能体追踪里（「大窗口」打开）
import { useMemo, useState } from 'react'
import { Bot, ChevronRight, History, Maximize2, Workflow } from 'lucide-react'
import type { AgentRun, WorkflowRun } from '@pixelsky/protocol'
import { cn } from '@/ui'
import { useI18n } from '@/i18n/I18nProvider'
import { tr } from '@/i18n/core'
import { useEngineState } from '@/features/engine'
import { StateIcon } from '@/features/session/live/AgentTracePanel'
import {
  anyRunning,
  elapsed,
  formatDuration,
  phaseOpenByDefault,
  phaseViews,
  runState,
  shortModel,
  type PhaseView,
} from '@/features/session/live/agentTrace'
import { runActivity } from '@/features/session/live/agentActivity'
import { useNow } from '@/features/session/live/stepClock'
import { requestTrace } from '@/features/session/live/trace'
import { partitionRuns, turnToolUseIds, type TraceEntry } from '@/features/session/live/traceHistory'
import { useTraceHistoryState } from '@/features/session/live/traceHistoryStore'
import { agentCost, costText, sumCost } from '@/features/session/live/traceUsage'
import { useSubagentUsage, type UsageMap } from '@/features/session/live/useSubagentUsage'
import { formatTokens } from '@/features/usage/format'
import { agentsView, currentPhase, entryAgentIds, workflowProgress } from './agentsModel'
import type { SectionProps } from './OverviewPanel'
import { Meter, Section, SECTION_LINKS, SectionLink, Tag } from './Section'

const NO_IDS: ReadonlySet<string> = new Set()
const ROW = 'press -mx-1.5 flex w-[calc(100%+12px)] items-center gap-2 rounded-lg px-1.5 text-left hover:bg-hover'
const NUM = 'shrink-0 text-right text-meta text-fg-muted tabular-nums'

const Chevron = ({ open }: { open: boolean }) => (
  <ChevronRight
    size={13}
    strokeWidth={1.6}
    className={cn('shrink-0 text-fg-faint transition-transform duration-(--dur-fast)', open && 'rotate-90')}
  />
)

const tokensText = (n: number): string => tr('overview.agents.tokens', { n: formatTokens(n) })

export function AgentsSection({ sessionId, active }: SectionProps) {
  useI18n()
  const runs = useEngineState(s => (active ? s.snapshots[sessionId]?.runs : undefined))
  const hist = useTraceHistoryState(sessionId)
  // 只看这一轮时才要对话条目（它每来一个字都变）
  const items = useEngineState(s => (active && hist.onlyTurn ? s.snapshots[sessionId]?.items : undefined))
  const turnIds = useMemo(() => (items ? turnToolUseIds(items) : NO_IDS), [items])
  const running = !!runs && anyRunning(runs.workflows, runs.agents)
  const now = useNow(running)
  // 分组看得见、有智能体时才去读用量（每次读都要走一趟主进程）
  const hasRuns = !!runs && runs.workflows.length + runs.agents.length > 0
  const usage = useSubagentUsage(
    sessionId,
    active && running,
    runs ? `${runs.agents.length}:${runs.workflows.length}` : '',
    active && hasRuns,
  )
  const view = useMemo(
    () =>
      runs
        ? agentsView(
            partitionRuns(runs, {
              now,
              seen: hist.seen,
              clearedAt: hist.clearedAt,
              onlyTurn: hist.onlyTurn,
              turnToolUseIds: turnIds,
            }),
          )
        : null,
    [runs, now, hist, turnIds],
  )
  if (!active || !runs || !view || (view.current.length === 0 && view.history.length === 0)) return null
  const summary = view.running
    ? tr('sidebar.tree.running', { count: view.running })
    : view.attention
      ? tr('overview.tasks.failed', { n: view.attention })
      : tr('overview.agents.allDone')
  return (
    <Section
      id="agents"
      icon={Bot}
      title={tr('overview.agents')}
      count={view.current.length || undefined}
      tone={view.attention && !view.running ? 'bad' : undefined}
      summary={summary}
      right={
        <span className={view.running ? 'text-status-working' : view.attention ? 'text-danger' : undefined}>
          {summary}
        </span>
      }
    >
      <div className="flex flex-col gap-1.5 px-1">
        {view.current.map(entry =>
          entry.kind === 'workflow' ? (
            <WorkflowBlock key={entry.run.id} sessionId={sessionId} run={entry.run} now={now} usage={usage} />
          ) : (
            <AgentLine
              key={entry.run.id || entry.run.label}
              sessionId={sessionId}
              a={entry.run}
              now={now}
              usage={usage}
            />
          ),
        )}
        <HistoryLine list={view.history} tokens={view.historyTokens} usage={usage} />
      </div>
      <div className={cn(SECTION_LINKS, 'px-1')}>
        <SectionLink title={tr('overview.agents.openHint')} onClick={() => requestTrace(sessionId)}>
          <Maximize2 size={12} strokeWidth={1.8} />
          {tr('overview.agents.open')}
        </SectionLink>
      </div>
    </Section>
  )
}

/** 一个编排：名字、用时，进度条，当前阶段 · tokens · 花费 · 工具；点开列阶段和智能体 */
function WorkflowBlock({
  sessionId,
  run,
  now,
  usage,
}: {
  sessionId: string
  run: WorkflowRun
  now: number
  usage: UsageMap
}) {
  const state = runState(run.status)
  // 跑着的默认展开，失败 / 停掉的先收着
  const [open, setOpen] = useState(state === 'running')
  const { done, total } = workflowProgress(run)
  const cost = sumCost(entryAgentIds({ kind: 'workflow', run }), usage)
  const phase = currentPhase(run)
  const meta = [
    `${phase ? `${phase} ` : ''}${done}/${total}`,
    tokensText(run.tokens),
    cost !== null && `≈ ${costText(cost)}`,
    tr('session.live.AgentTracePanel.toolCalls', { n: run.toolCalls }),
  ].filter(Boolean)
  return (
    <div data-overview-workflow={run.id}>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={cn(ROW, 'min-h-7')}>
        <Chevron open={open} />
        <Workflow size={14} strokeWidth={1.6} className="shrink-0 text-warn-fg" />
        <span className="min-w-0 truncate font-medium text-fg" title={run.description || run.name}>
          {run.name}
        </span>
        <Tag>{tr('overview.agents.workflow')}</Tag>
        <span className="flex-1" />
        <span className={NUM}>{formatDuration(elapsed(run, state, now))}</span>
      </button>
      <div className="pl-5">
        <Meter percent={total ? (done / total) * 100 : 0} className="my-1" />
        <div className="truncate text-meta text-fg-muted tabular-nums">{meta.join(' · ')}</div>
        {open && (
          <>
            {run.description && <div className="truncate text-label text-fg-faint">{run.description}</div>}
            {phaseViews(run).map((p, i) => (
              <PhaseBlock key={`${i}:${p.title}`} sessionId={sessionId} phase={p} now={now} usage={usage} />
            ))}
          </>
        )}
      </div>
    </div>
  )
}

function PhaseBlock({
  sessionId,
  phase,
  now,
  usage,
}: {
  sessionId: string
  phase: PhaseView
  now: number
  usage: UsageMap
}) {
  const [open, setOpen] = useState(() => phaseOpenByDefault(phase.state))
  return (
    <div className="mt-1">
      {phase.title && (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className={cn(ROW, 'min-h-6 text-meta font-medium text-fg-secondary')}
        >
          <Chevron open={open} />
          <span className="min-w-0 truncate">{phase.title}</span>
          <span className="flex gap-[3px]" aria-hidden>
            {phase.dots.slice(0, 24).map((d, i) => (
              <i
                key={i}
                className={cn(
                  'size-1.5 rounded-full',
                  d === 'done'
                    ? 'bg-success'
                    : d === 'running'
                      ? 'bg-status-working'
                      : d === 'failed'
                        ? 'bg-danger'
                        : 'bg-ov-track',
                )}
              />
            ))}
          </span>
          <span className="flex-1" />
          <span className={NUM}>
            {phase.done}/{phase.agents.length}
          </span>
        </button>
      )}
      {(open || !phase.title) &&
        phase.agents.map((a, i) => (
          <AgentLine key={a.id || `${a.label}:${i}`} sessionId={sessionId} a={a} now={now} usage={usage} />
        ))}
    </div>
  )
}

/** 一个智能体：状态、名字、tokens、花费；点开看模型、用时、工具次数、最后一句，和「查看对话」 */
function AgentLine({ sessionId, a, now, usage }: { sessionId: string; a: AgentRun; now: number; usage: UsageMap }) {
  const [open, setOpen] = useState(false)
  const s = runState(a.state)
  const u = a.id ? usage[a.id] : undefined
  const act = runActivity(a)
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        title={act?.full || a.prompt || a.label}
        className={cn(ROW, 'min-h-6 text-meta')}
      >
        <StateIcon state={a.state} />
        <span className="min-w-0 flex-1 truncate text-fg">
          {a.label || a.id || tr('session.live.agentTrace.queued')}
        </span>
        <span className={NUM}>{formatTokens(a.tokens)}</span>
        {u && <span className={cn(NUM, 'min-w-10 text-fg')}>{costText(agentCost(u).usd)}</span>}
      </button>
      {open && (
        <div className="mb-1 ml-2 flex flex-col gap-0.5 border-l border-line-subtle pl-3 text-label text-fg-muted">
          <span className="tabular-nums">
            {[
              a.model && shortModel(a.model),
              formatDuration(elapsed(a, s, now)),
              tr('session.live.AgentTracePanel.toolCalls', { n: a.toolCalls }),
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
          {act && (
            <span className={cn('truncate', act.kind === 'failed' ? 'text-danger' : 'text-fg-secondary')}>
              {act.text}
            </span>
          )}
          {a.id && (
            <button
              type="button"
              onClick={() => requestTrace(sessionId, { agentId: a.id })}
              className="press w-fit rounded text-accent-text hover:underline"
            >
              {tr('session.live.SessionStrips.viewSubagentConversation')}
            </button>
          )}
        </div>
      )}
    </div>
  )
}

/** 已经跑完的折成一行：几个、共多少 tokens；点开列名字和用量 */
function HistoryLine({ list, tokens, usage }: { list: TraceEntry[]; tokens: number; usage: UsageMap }) {
  const [open, setOpen] = useState(false)
  if (!list.length) return null
  return (
    <div
      data-overview-agents-history
      className="[&:not(:first-child)]:mt-0.5 [&:not(:first-child)]:border-t [&:not(:first-child)]:border-line-subtle [&:not(:first-child)]:pt-1"
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className={cn(ROW, 'min-h-7 text-meta')}
      >
        <History size={14} strokeWidth={1.6} className="shrink-0 text-fg-muted" />
        <span className="min-w-0 flex-1 truncate text-fg-secondary">
          {tr('overview.agents.history', { n: list.length, tokens: formatTokens(tokens) })}
        </span>
        <Chevron open={open} />
      </button>
      {open && (
        <ul className="flex max-h-48 flex-col overflow-y-auto">
          {list.map(e => {
            const cost = sumCost(entryAgentIds(e), usage)
            const state = e.kind === 'workflow' ? e.run.status : e.run.state
            const name = e.kind === 'workflow' ? e.run.name : e.run.label || e.run.id
            return (
              <li key={`${e.kind}:${e.run.id}`} className="flex min-h-6 items-center gap-2 text-meta">
                <StateIcon state={state} />
                <span className="min-w-0 flex-1 truncate text-fg-secondary">{name}</span>
                <span className={NUM}>{formatTokens(e.run.tokens)}</span>
                {cost !== null && <span className={cn(NUM, 'min-w-10')}>{costText(cost)}</span>}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
