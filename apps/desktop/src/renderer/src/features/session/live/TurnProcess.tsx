import { useI18n } from '@/i18n/I18nProvider'
import { tr, type TranslationKey } from '../../../i18n/core'
// 每轮的过程收成一行「执行」（docs/ui/conversation-concise.md §3）：点开看全部；运行中露出最近 2 条
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Check, ChevronRight, Circle, Layers } from 'lucide-react'
import type { Item } from '@pixelsky/protocol'
import { cn } from '@/ui'
import { ConnectorActivitySummary } from './ConnectorActivitySummary'
import { connectorCall, connectorCallCount, connectorUsage } from './connectorActivity'
import { REQUEST_MS, useExpandAny } from '@/features/search/expand'
import { useExpandMotion } from '@/ui/useExpandMotion'
import { planResult } from './progressData'
import { finishedStagedTodo, planSections, type PlanSection } from './planStages'
import { summarize, type ProcessSummary } from './turnFold'
import { currentStep } from './currentStep'
import { useLiveOwned } from './liveOwner'
import { useMinimal } from '@/features/appearance/ThemeProvider'
import { ImageThumbs } from '../attachments/ImageAttachments'
import { useRowMode, useProcessStyle, type ViewMode } from '../viewMode'
import { PlanStepsCard, StepsRing } from './InlinePlan'
import { useProgressOpen } from './progressOpen'
import { attentionItems, isProcessFailure, processTail } from '../viewModeModel'

/** 看得见的步骤不超过这么多时不套「执行」这一行，直接排出来（docs/ui/conversation-polish.md ④） */
export const FLAT_MAX = 3

const PARTS: readonly (keyof Omit<ProcessSummary, 'failed' | 'blocked'>)[] = [
  'commands',
  'edits',
  'reads',
  'searches',
  'web',
  'mcp',
  'agents',
  'other',
]

export function summaryText(s: ProcessSummary, steps: number, opts?: { coveredMcp?: number }): string {
  const coveredMcp = opts?.coveredMcp ?? 0
  const parts = PARTS.flatMap(k => {
    const count = k === 'mcp' ? Math.max(0, s.mcp - coveredMcp) : s[k]
    return count > 0 ? [tr(`session.process.${k}${count === 1 ? 'One' : ''}` as TranslationKey, { n: count })] : []
  })
  if (parts.length) return parts.join(tr('session.process.joiner'))
  return coveredMcp > 0 ? '' : tr('session.process.steps', { n: steps })
}

/**
 * 「执行」没点过时展开不展开：详细模式展开（docs/ui/view-mode.md §3；聊天模式穿插显示，用的是 ProcessGroup）。
 * 收起时待决定的操作仍然单列，普通失败跟随「折叠失败项」。极简模式也跟查看模式走。
 */
export const processOpenByDefault = (mode: ViewMode = 'normal'): boolean => mode === 'detailed'

/** 收起时单独列出的「需要你看」：失败、被拦下、审查超时的那几条（docs/ui/chat-transcript-polish.md D） */
export function AttentionBlock({ items, render }: { items: Item[]; render: (items: Item[]) => ReactNode }) {
  useI18n()
  if (!items.length) return null
  return (
    <div data-attention className="mt-1 ml-[15px] rounded-lg border border-danger/25 bg-danger/5 px-1 py-1.5">
      <div className="px-2 pb-1 text-meta text-danger">{tr('session.process.attention', { n: items.length })}</div>
      <div data-process-rows className="flex flex-col gap-3">
        {render(items)}
      </div>
    </div>
  )
}

/** 点过的展开只在这次模式里算（§4 第 4 条）：gen 变了回到模式默认 */
function useModeToggle(): [boolean | null, (open: boolean) => void] {
  const { gen } = useRowMode()
  const [t, setT] = useState<{ gen: number; open: boolean } | null>(null)
  return [t && t.gen === gen ? t.open : null, open => setT({ gen, open })]
}

const ROWS = 'mt-1 ml-[15px] flex flex-col gap-3 border-l border-line-subtle pl-3'

/** 计划的一步，或计划前后含失败项的操作。手动展开优先于自动折叠。 */
function PlanStage({ stage, render }: { stage: PlanSection; render: (items: Item[]) => ReactNode }) {
  const [toggled, setToggled] = useModeToggle()
  const { mode, foldFailures } = useRowMode()
  const planned = stage.type === 'stage' ? stage : null
  const title = planned?.step ?? tr('session.process.title')
  const ids = useMemo(() => stage.items.map(i => i.id), [stage.items])
  const requested = useExpandAny(ids)
  useEffect(() => {
    if (requested && Date.now() - requested < REQUEST_MS) setToggled(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只跟请求走
  }, [requested])
  const summary = useMemo(() => summarize(stage.items), [stage.items])
  const connectors = useMemo(() => connectorUsage(stage.items), [stage.items])
  const coveredMcp = useMemo(() => connectorCallCount(connectors), [connectors])
  const attention = useMemo(() => attentionItems(stage.items, foldFailures), [stage.items, foldFailures])
  const summaryLine = summaryText(summary, stage.items.length, { coveredMcp })
  const autoOpen = planned?.active && !(foldFailures && summary.failed > 0)
  const open = toggled ?? (processOpenByDefault(mode) || !!autoOpen)
  const expand = useExpandMotion<HTMLDivElement>(open)
  const folded = open ? [] : ids.filter(id => !attention.some(i => i.id === id))
  return (
    <div data-fold={open ? 'open' : 'closed'} data-fold-items={folded.join(' ') || undefined} data-plan-stage>
      <button
        type="button"
        aria-expanded={open}
        title={title}
        onClick={() => {
          if (!open) expand.capture()
          setToggled(!open)
        }}
        className="flex h-[30px] max-w-full min-w-0 items-center gap-1.5 rounded-md px-2 text-list text-fg-muted hover:bg-hover hover:text-fg-secondary"
      >
        {!planned ? (
          <Layers size={15} strokeWidth={1.5} className="mr-0.5 shrink-0" />
        ) : planned.done ? (
          <Check size={15} strokeWidth={1.5} className="mr-0.5 shrink-0 text-success" />
        ) : (
          <Circle size={13} strokeWidth={1.5} className={cn('mr-1 ml-px shrink-0', planned.active && 'text-warn')} />
        )}
        <span className="min-w-0 truncate text-fg-secondary">
          {planned?.n == null ? title : `${planned.n}. ${title}`}
        </span>
        {(connectors.length > 0 || summaryLine) && (
          <span aria-hidden className="shrink-0 text-fg-faint">
            ·
          </span>
        )}
        <ConnectorActivitySummary items={stage.items} usage={connectors} />
        {connectors.length > 0 && summaryLine && (
          <span aria-hidden className="shrink-0 text-fg-faint">
            ·
          </span>
        )}
        {summaryLine && <span className="min-w-0 truncate">{summaryLine}</span>}
        {!foldFailures && summary.failed > 0 && (
          <span className="shrink-0 text-danger">
            <span aria-hidden className="mr-1.5 text-fg-faint">
              ·
            </span>
            {tr('session.process.failed', { n: summary.failed })}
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
        <ChevronRight
          size={15}
          strokeWidth={1.5}
          className={cn('shrink-0 transition-transform duration-(--dur-fast)', open && 'rotate-90')}
        />
      </button>
      {!open && <AttentionBlock items={attention} render={render} />}
      {open && (
        <div ref={expand.ref} data-process-rows className={ROWS}>
          {render(stage.items)}
        </div>
      )}
    </div>
  )
}

function PlanSections({ sections, render }: { sections: PlanSection[]; render: (items: Item[]) => ReactNode }) {
  const { foldFailures } = useRowMode()
  return (
    <div className="flex flex-col gap-1">
      {sections.map(s =>
        s.type === 'stage' || (foldFailures && s.items.some(isProcessFailure)) ? (
          <PlanStage key={s.key} stage={s} render={render} />
        ) : (
          <div key={s.key} data-process-rows className={ROWS}>
            {render(s.items)}
          </div>
        ),
      )}
    </div>
  )
}

export function TurnProcess({
  items: allItems,
  running,
  latest,
  toggled,
  onToggle,
  render,
}: {
  items: Item[]
  running: boolean
  /** 在最后一轮里：按计划分步时不要「执行」这一行，直接列出每一步；下一轮开始后才收成一行 */
  latest: boolean
  /** 点开 / 收起的状态由外面管（运行中底部的状态行也能展开它）：null 是还没点过，按查看模式的默认 */
  toggled: boolean | null
  onToggle: (open: boolean) => void
  /** 显示一组过程条目（LiveTranscript 的工具行分组、思考、待办、过渡话） */
  render: (items: Item[]) => ReactNode
}) {
  useI18n()
  const minimal = useMinimal()
  const { mode, foldFailures } = useRowMode()
  const processStyle = useProcessStyle()
  // 极简模式不分阶段（docs/ui/auto-fold.md §6）：计划写在对话末尾
  const sections = useMemo(() => (minimal ? null : planSections(allItems, running)), [minimal, allItems, running])
  // 分过步、全部做完的待办不再单独一行（docs/ui/chat-transcript-polish.md E）；分步显示时清单本来就不画
  const items = useMemo(
    () => (sections || minimal ? allItems : allItems.filter(i => !finishedStagedTodo(i))),
    [sections, minimal, allItems],
  )
  const isAgy = processStyle === 'antigravity'
  const isClaude = processStyle === 'claude'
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
  const attention = useMemo(() => attentionItems(bodyItems, foldFailures), [bodyItems, foldFailures])
  const open = toggled ?? processOpenByDefault(mode)
  const expand = useExpandMotion<HTMLDivElement>(open)
  // 对话内搜索的「展开」、全局搜索跳到里面的条目：执行块先展开，里面的条目自己再展开
  const ids = useMemo(() => items.map(i => i.id), [items])
  const requested = useExpandAny(ids)
  useEffect(() => {
    if (requested && Date.now() - requested < REQUEST_MS) onToggle(true)
  }, [requested, onToggle])
  const plan = useMemo(() => (running ? null : planResult(items)), [items, running])
  // 隐藏了内容的思考（只剩「思考了 N 秒」或什么都不显示）不算步数，也不占运行中露出的那几条
  const shown = useMemo(
    () => items.filter(i => !(i.kind === 'reasoning' && i.status !== 'running' && !i.text.trim())),
    [items],
  )
  // 收起时只露出运行中最近 2 条，跳过普通失败和单列的待决定操作。
  // 状态行显示着时，它正在写的那一步不在这里再露一遍
  const owned = useLiveOwned()
  const live = useMemo(() => (owned && running ? (currentStep(items)?.item ?? null) : null), [owned, running, items])
  // 精简风格里不画的条目（过滤掉的思考、收尾调用）不算步数，也不露出
  const visible = useMemo(() => shown.filter(i => bodyItems.includes(i)), [shown, bodyItems])
  const tail = useMemo(
    () => (open ? [] : processTail(bodyItems, visible, running, live)),
    [open, bodyItems, visible, running, live],
  )
  if (!items.length) return null
  if (sections && toggled === null && (running || latest))
    return (
      <div data-fold="open" data-turn-process>
        <PlanSections sections={sections} render={render} />
      </div>
    )
  // 短过程通常平铺。含需要折叠的失败项时保留「执行」入口，展开后仍能看到原始记录。
  if (toggled !== true && !sections && shown.length <= FLAT_MAX && !(foldFailures && items.some(isProcessFailure)))
    return (
      <div data-fold={live ? 'closed' : 'open'} data-fold-items={live?.id} data-turn-process data-process-flat>
        <div data-process-rows className="flex flex-col gap-3">
          {render(live ? items.filter(i => i !== live) : items)}
        </div>
      </div>
    )
  // 收起时不在页面上的条目：对话内搜索算进「折叠中还有 N 处」
  const hidden = open ? [] : ids.filter(id => !tail.some(i => i.id === id) && !attention.some(i => i.id === id))
  // 收起时，藏起来的那几行里模型看过的图直接排在「执行」下面（露出来的行自己带缩略图）
  const viewed = open
    ? []
    : items.flatMap(i =>
        i.kind === 'tool' && !isProcessFailure(i) && !tail.includes(i) && !attention.includes(i)
          ? (i.images ?? []).map(image => ({ image, itemId: i.id }))
          : [],
      )
  const connectors = connectorUsage(items)
  const summaryLine = summaryText(summary, visible.length, { coveredMcp: connectorCallCount(connectors) })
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
  // 条目在精简风格下都不画（不分步时）：不留一行点开是空的「执行」，有计划时只留计划
  const empty = !sections && bodyItems.length === 0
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
          onClick={() => {
            if (!open) expand.capture()
            onToggle(!open)
          }}
          className={cn(
            'h-[30px] max-w-full min-w-0 items-center gap-1.5 rounded-md px-2 text-list text-fg-muted hover:bg-hover hover:text-fg-secondary',
            !empty && 'flex',
          )}
        >
          {/* 运行中也只是安静的标题：在做什么写在底部的状态行上（LiveStatusLine），这里不再重复、不再闪 */}
          <Layers size={15} strokeWidth={1.5} className="mr-0.5 shrink-0" />
          <span className="shrink-0 text-fg-secondary">{tr('session.process.title')}</span>
          {(connectors.length > 0 || summaryLine) && (
            <span aria-hidden className="shrink-0 text-fg-faint">
              ·
            </span>
          )}
          <ConnectorActivitySummary items={items} usage={connectors} />
          {connectors.length > 0 && summaryLine && (
            <span aria-hidden className="shrink-0 text-fg-faint">
              ·
            </span>
          )}
          {summaryLine && <span className="min-w-0 truncate">{summaryLine}</span>}
          {plan && (
            <span className={cn('min-w-0 truncate', plan.stoppedAt ? 'text-warn' : 'text-success')}>
              <span aria-hidden className="mr-1.5 text-fg-faint">
                ·
              </span>
              {plan.stoppedAt
                ? tr('session.process.planStopped', { total: plan.total, done: plan.done, step: plan.stoppedAt })
                : tr('session.process.planDone', { total: plan.total })}
            </span>
          )}
          {!foldFailures && summary.failed > 0 && (
            <span className="shrink-0 text-danger">
              <span aria-hidden className="mr-1.5 text-fg-faint">
                ·
              </span>
              {tr('session.process.failed', { n: summary.failed })}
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
      {viewed.length > 0 && (
        <div className="mt-1 mb-0.5 ml-[31px]">
          <ImageThumbs entries={viewed} />
        </div>
      )}
      {!open && <AttentionBlock items={attention} render={render} />}
      {open && sections ? (
        <div ref={expand.ref} className="mt-1">
          {/* 分步时不画清单；展开了就画出来，全局搜索跳到清单这一条才找得到 */}
          <div data-process-rows className={ROWS}>
            {render(items.filter(i => i.kind === 'todo'))}
          </div>
          <PlanSections sections={sections} render={render} />
        </div>
      ) : (
        (open || tail.length > 0) &&
        bodyItems.length > 0 && (
          <div ref={expand.ref} data-process-rows className={ROWS}>
            {render(open ? bodyItems : tail)}
          </div>
        )
      )}
      {isClaude && showExternalTodo && latestTodo && <PlanStepsCard steps={latestTodo.steps} className="mt-2" />}
    </div>
  )
}
