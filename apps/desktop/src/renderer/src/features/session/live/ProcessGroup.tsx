import { useI18n } from '@/i18n/I18nProvider'
import { tr } from '../../../i18n/core'
// 穿插显示时两段回复之间的一组过程（docs/ui/codex-flow-slash-feedback.md A，D276）：收成一行动作摘要，点开看明细。
// 正在做的那一组标题写这一步在做什么（Codex 思考摘要的标题，没有时用状态行的说法），露出最近 2 条；失败的那条收起时也露出
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { ChevronRight, FilePen, FileText, Globe, Layers, Search, SquareTerminal, type LucideIcon } from 'lucide-react'
import type { Item } from '@pixelsky/protocol'
import { cn } from '@/ui'
import { ConnectorActivitySummary } from './ConnectorActivitySummary'
import { connectorCall, connectorCallCount, connectorUsage } from './connectorActivity'
import { REQUEST_MS, useExpandAny } from '@/features/search/expand'
import { formatDuration } from './agentTrace'
import { currentStep, liveStatus, stepTitle } from './currentStep'
import { useLiveOwned } from './liveOwner'
import { StatusDot } from './StatusDot'
import { summarize, type ProcessSummary } from './turnFold'
import { summaryText } from './TurnProcess'
import { processTail } from '../viewModeModel'
import { useProcessStyle } from '../viewMode'
import { PlanStepsCard, StepsRing } from './InlinePlan'
import { useProgressOpen } from './progressOpen'

function claudeGroupSummary(s: ProcessSummary, steps: number): string {
  const parts: string[] = []
  if (s.reads) parts.push(`read ${s.reads} ${s.reads === 1 ? 'file' : 'files'}`)
  if (s.searches) parts.push('searched code')
  if (s.commands) parts.push(`ran ${s.commands} ${s.commands === 1 ? 'command' : 'commands'}`)
  if (s.edits) parts.push(`edited ${s.edits} ${s.edits === 1 ? 'file' : 'files'}`)
  if (s.web) parts.push(`searched web`)
  if (s.mcp) parts.push(`ran ${s.mcp} MCP ${s.mcp === 1 ? 'call' : 'calls'}`)
  if (!parts.length) parts.push(`ran ${steps} ${steps === 1 ? 'step' : 'steps'}`)
  const text = parts.join(', ')
  return text.charAt(0).toUpperCase() + text.slice(1)
}

const ROWS = 'mt-1 ml-[15px] flex flex-col gap-3 border-l border-line-subtle pl-3'

/** 行首图标按这一组主要做了什么：改了文件 > 命令 > 读 > 搜索 > 网页 */
function groupIcon(s: ProcessSummary): LucideIcon {
  if (s.edits) return FilePen
  if (s.commands) return SquareTerminal
  if (s.reads) return FileText
  if (s.searches) return Search
  if (s.web) return Globe
  return Layers
}

export function ProcessGroup({
  items,
  running,
  durationMs,
  toggled,
  onToggle,
  render,
}: {
  items: Item[]
  running: boolean
  durationMs: number | null
  /** null：没点过，默认收起（有被拦下的展开，同 processOpenByDefault 的普通模式） */
  toggled: boolean | null
  onToggle: (open: boolean) => void
  render: (items: Item[]) => ReactNode
}) {
  useI18n()
  const processStyle = useProcessStyle()
  const isClaude = processStyle === 'claude'
  const isAgy = processStyle === 'antigravity'
  const [stepsOpen, setStepsOpen] = useState(false)
  const latestTodo = useMemo(() => {
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i]
      if (it?.kind === 'todo' && it.steps.length > 0) return it
    }
    return null
  }, [items])
  const todoHiddenByCard = useProgressOpen(latestTodo?.id ?? '')
  const showExternalTodo = processStyle !== 'default' && !!latestTodo && !todoHiddenByCard
  const bodyItems = useMemo(() => {
    if (processStyle === 'default') return items
    return items.filter(i => {
      if (showExternalTodo && i.kind === 'todo') return false
      if (connectorCall(i)?.provider === 'pixelsky_turn') return false
      if (i.kind === 'reasoning' && i.status !== 'running') return false
      return true
    })
  }, [processStyle, showExternalTodo, items])
  const summary = useMemo(() => summarize(bodyItems), [bodyItems])
  const open = toggled ?? summary.blocked > 0
  const ids = useMemo(() => items.map(i => i.id), [items])
  const requested = useExpandAny(ids)
  useEffect(() => {
    if (requested && Date.now() - requested < REQUEST_MS) onToggle(true)
  }, [requested, onToggle])
  // 隐藏了内容的思考不算步数，也不占露出的那几条（同 TurnProcess）
  const shown = useMemo(
    () => items.filter(i => !(i.kind === 'reasoning' && i.status !== 'running' && !i.text.trim())),
    [items],
  )
  // 状态行显示着时，它正在写的那一步不在这里再露一遍（docs/ui/conversation-polish.md ①）
  const owned = useLiveOwned()
  const live = useMemo(() => (owned && running ? (currentStep(items)?.item ?? null) : null), [owned, running, items])
  // 精简风格里不画的条目（过滤掉的思考、收尾调用）不算步数，也不露出
  const visible = useMemo(() => shown.filter(i => bodyItems.includes(i)), [shown, bodyItems])
  const tail = useMemo(
    () => (open ? [] : processTail(bodyItems, visible, running, live)),
    [open, bodyItems, visible, running, live],
  )
  const connectors = useMemo(() => connectorUsage(items), [items])
  const coveredMcp = useMemo(() => connectorCallCount(connectors), [connectors])
  const summaryLine = isClaude
    ? claudeGroupSummary(summary, visible.length)
    : summaryText(summary, visible.length, { coveredMcp })
  const title = useMemo(() => (running ? (stepTitle(items) ?? liveStatus(items).verb) : null), [running, items])
  const Icon = groupIcon(summary)
  const hidden = open ? [] : ids.filter(id => !tail.some(i => i.id === id))
  const agyStepsBtn =
    isAgy && showExternalTodo && latestTodo ? (
      <button
        type="button"
        aria-expanded={stepsOpen}
        onClick={() => setStepsOpen(v => !v)}
        className={cn(
          'inline-flex h-[28px] items-center gap-1.5 rounded-full border px-2.5 text-list transition-colors',
          stepsOpen
            ? 'border-line-card bg-subtle text-fg'
            : 'border-transparent text-fg-muted hover:border-line-card hover:bg-subtle hover:text-fg-secondary',
        )}
      >
        <StepsRing
          done={latestTodo.steps.filter(s => s.status === 'completed').length}
          total={latestTodo.steps.length}
        />
        <span className="tabular-nums">
          {latestTodo.steps.filter(s => s.status === 'completed').length}/{latestTodo.steps.length} steps
        </span>
      </button>
    ) : null
  // 这一组里的条目在精简风格下都不画：不留一行点开是空的标题，有计划时只留计划
  const empty = bodyItems.length === 0
  if (empty && !showExternalTodo) return null

  return (
    <div data-fold={open ? 'open' : 'closed'} data-fold-items={hidden.join(' ') || undefined} data-turn-process>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          data-process-toggle
          hidden={empty}
          aria-expanded={open}
          title={tr(open ? 'session.process.collapse' : 'session.process.expand')}
          onClick={() => onToggle(!open)}
          className={cn(
            'h-[30px] max-w-full min-w-0 items-center gap-1.5 rounded-md px-2 text-list text-fg-muted hover:bg-hover hover:text-fg-secondary',
            !empty && 'flex',
          )}
        >
          {running ? (
            <StatusDot status="running" still className="mr-0.5" />
          ) : (
            !isClaude && <Icon size={15} strokeWidth={1.5} className="mr-0.5 shrink-0" />
          )}
          {title && (
            <>
              <span className="min-w-0 shrink truncate text-fg">{title}</span>
              {((!isClaude && connectors.length > 0) || summaryLine) && (
                <span aria-hidden className="shrink-0 text-fg-faint">
                  ·
                </span>
              )}
            </>
          )}
          {!isClaude && <ConnectorActivitySummary items={items} usage={connectors} />}
          {!isClaude && connectors.length > 0 && summaryLine && (
            <span aria-hidden className="shrink-0 text-fg-faint">
              ·
            </span>
          )}
          {summaryLine && <span className="min-w-0 truncate">{summaryLine}</span>}
          {summary.failed > 0 && (
            <span className="shrink-0 text-danger">
              {isClaude ? (
                <span aria-hidden className="mr-1 text-fg-muted">
                  ,
                </span>
              ) : (
                <span aria-hidden className="mr-1.5 text-fg-faint">
                  ·
                </span>
              )}
              {isClaude ? `${summary.failed} failed` : tr('session.process.failed', { n: summary.failed })}
            </span>
          )}
          {summary.blocked > 0 && (
            <span className="shrink-0 text-danger">
              <span aria-hidden className="mr-1.5 text-fg-faint">
                ·
              </span>
              {tr('codex.review.blockedCount', { n: summary.blocked })}
            </span>
          )}
          {!running && durationMs !== null && (
            <span className="shrink-0 text-fg-faint tabular-nums">
              <span aria-hidden className="mr-1.5">
                ·
              </span>
              {formatDuration(durationMs)}
            </span>
          )}
          <ChevronRight
            size={15}
            strokeWidth={1.5}
            className={cn('shrink-0 transition-transform duration-(--dur-fast)', open && 'rotate-90')}
          />
        </button>
        {agyStepsBtn}
      </div>
      {isAgy && showExternalTodo && stepsOpen && latestTodo && (
        <PlanStepsCard steps={latestTodo.steps} className="mt-2" />
      )}
      {(open || tail.length > 0) && bodyItems.length > 0 && (
        <div data-process-rows className={ROWS}>
          {render(open ? bodyItems : tail)}
        </div>
      )}
      {isClaude && showExternalTodo && latestTodo && <PlanStepsCard steps={latestTodo.steps} className="mt-2" />}
    </div>
  )
}
