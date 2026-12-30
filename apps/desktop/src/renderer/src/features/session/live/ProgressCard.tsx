import { AgnesModelBadge } from './AgnesModelBadge'
import { useOverviewPrefs } from '@/features/panel/overview/overviewPrefs'
import { useI18n } from '@/i18n/I18nProvider'
import { tr } from '../../../i18n/core'
// 进度卡片：显示当前计划和子智能体，按对话区宽度浮着或收成顶部一条，概况开着时停靠进右栏（docs/ui/progress-card.md §4，参考 Claude 桌面版）
import { useNow } from './stepClock'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import {
  Bot,
  Check,
  ChevronDown,
  ChevronUp,
  CircleSlash,
  List,
  PanelRight,
  Plus,
  SlidersHorizontal,
  Square,
  X,
} from 'lucide-react'
import { settledResizeObserver } from '@/features/panes/motion'
import type { SessionSnapshot, TodoStep } from '@pixelsky/protocol'
import { Button, IconButton, cn } from '@/ui'
import { elapsed, formatDuration, RUN_STATE_LABEL, shortModel, type RunState } from './agentTrace'
import {
  activeStep,
  canFoldDone,
  cardPlacement,
  currentPlan,
  NARROW_PX,
  progressAgents,
  turnKey,
  type Plan,
  type ProgressAgent,
} from './progressData'
import { activityTooltip, agentActivity, agoText } from './agentActivity'
import { useFirstSeen } from './useFirstSeen'
import { useOpenTrace } from './trace'
import { markProgressOpen } from './progressOpen'
import { useSubagentView } from '@/features/settings/subagentView'
import { effortLabel } from '@/features/engine/labels'
import { FeatureTip } from '@/features/tips/FeatureTip'
import {
  addStep,
  editCount,
  emptyEdits,
  markSent,
  planEditKey,
  planEditMessage,
  removeAdded,
  setPlanEdits,
  toggleMark,
  usePlanEdits,
  type PlanEdits,
} from './planEdits'

const COLLAPSED_KEY = 'pixelsky.progress.collapsed'
/** 顶部那一条占的高度：上边距 12 + 条高 36 */
const STRIP_PX = 48
/** 全部勾完后停多久自动折叠（docs/ui/progress-card.md §11） */
const ALL_DONE_FOLD_MS = 2000

function readCollapsed(): boolean {
  try {
    return localStorage.getItem(COLLAPSED_KEY) === '1'
  } catch {
    return false
  }
}

function saveCollapsed(collapsed: boolean): void {
  try {
    localStorage.setItem(COLLAPSED_KEY, collapsed ? '1' : '0')
  } catch {
    // 存不了就只在这次打开里有效
  }
}

export interface Progress {
  plan: Plan | null
  agents: ProgressAgent[]
  /** 这一轮说完了，子智能体还在后台跑 */
  background: boolean
  visible: boolean
  /** 引擎正在干活（state 为 running）：计划里进行中的步骤才转圈；等你批准 / 回答、空闲时画静止的橙点 */
  working: boolean
  dismiss: () => void
  /** 关掉过的卡片再显示出来（保留模式的「查看」） */
  reveal: () => void
}

/** 当前计划、子智能体和是否显示；「关闭」只在这一轮里有效 */
export function useProgress(snapshot: SessionSnapshot | null, docked = false): Progress {
  const items = snapshot?.items
  const running = !!snapshot && snapshot.state !== 'idle'
  // 这一轮说完了但后台子智能体还在跑：卡片留着显示它们（docs/ui/notifications.md §7）
  const background =
    !!snapshot?.background ||
    (snapshot?.record.engine === 'codex' && snapshot.subagents.some(a => a.background && a.status === 'running'))
  const plan = useMemo(() => (items ? currentPlan(items, running) : null), [items, running])
  const agents = useMemo(
    () => progressAgents(snapshot?.subagents ?? [], snapshot?.runs, items),
    [snapshot?.subagents, snapshot?.runs, items],
  )
  const key = `${snapshot?.record.id ?? ''}:${items ? turnKey(items) : ''}`
  const [dismissed, setDismissed] = useState<string | null>(null)
  const dismiss = useCallback(() => setDismissed(key), [key])
  const reveal = useCallback(() => setDismissed(null), [])
  // 只在运行中显示：空闲时计划和子智能体都在这一轮收起的执行块里（docs/ui/conversation-concise.md §3 F）
  return {
    plan,
    agents,
    background: background && !running,
    working: snapshot?.state === 'running',
    // 停靠的卡片没有 ✕：这一轮关掉过的到概况里也看得到，离开概况还是关着
    visible:
      (docked || dismissed !== key) &&
      ((running && (!!plan || agents.length > 0)) || (background && agents.length > 0)),
    dismiss,
    reveal,
  }
}

/**
 * 步骤前的圆圈（docs/ui/progress-card.md §12，照 Claude 桌面版的任务清单）：未开始是虚线圈，进行中是一段转着的橙色弧，
 * 完成是绿底打勾。同一个圈靠虚线长度过渡（globals.css 的 .step-mark），状态变了不是换图标。
 * live 为假（历史里的待办快照、等你批准时）进行中画不动的橙圈加一个点，不然已经结束的一轮里会有个圈一直转
 */
export function StepMark({ status, live = true }: { status: TodoStep['status']; live?: boolean }) {
  const idle = status === 'in_progress' && !live
  return (
    <svg
      viewBox="0 0 16 16"
      aria-hidden
      data-status={status}
      data-idle={idle ? '' : undefined}
      className="step-mark mt-[3px] size-[14px] shrink-0"
    >
      {/* 转圈用 Tailwind 的 animate-spin：关闭动画、各处转圈同节奏的规则都认它 */}
      <circle className={cn('ring', status === 'in_progress' && live && 'animate-spin')} cx="8" cy="8" r="6.25" />
      <path className="tick" d="M5.2 8.3l1.9 1.9 3.7-4" />
      {idle && <circle className="dot" cx="8" cy="8" r="2.2" />}
    </svg>
  )
}

function StateIcon({ state }: { state: RunState }) {
  if (state === 'running') return <span className="mt-[6px] size-[7px] shrink-0 animate-pulse rounded-full bg-active" />
  if (state === 'done') return <Check size={12} strokeWidth={2} className="mt-[3px] shrink-0 text-success" />
  if (state === 'failed') return <X size={12} strokeWidth={2} className="mt-[3px] shrink-0 text-danger" />
  if (state === 'stopped') return <span className="mt-[3px] size-3 shrink-0 rounded-[3px] bg-fg-faint" />
  return <CircleSlash size={12} strokeWidth={1.75} className="mt-[3px] shrink-0 text-fg-muted" />
}

function summary(plan: Plan | null, agents: ProgressAgent[], finished: boolean, limit?: number | null): string {
  const parts: string[] = []
  if (plan)
    parts.push(
      finished
        ? tr('session.progress.allDone', { total: plan.steps.length })
        : tr('session.progress.steps', { done: plan.done, total: plan.steps.length }),
    )
  const running = agents.filter(a => a.state === 'running').length
  if (running > 0)
    parts.push(
      limit
        ? tr('subagentRoute.codex.running', { n: running, limit })
        : tr('session.progress.agentsRunning', { n: running }),
    )
  else if (agents.length > 0) parts.push(tr('session.progress.agents', { n: agents.length }))
  const stopped = agents.filter(a => a.state === 'stopped').length
  if (running > 0 && stopped > 0) parts.push(tr('subagentStop.stoppedCount', { n: stopped }))
  return parts.join(' · ')
}

/** 能改计划时给出：会话 id 和发消息（docs/ui/feature-gaps-batch1.md §2） */
export interface PlanEditing {
  sessionId: string
  send: (text: string) => Promise<void>
}

/** 一行后面的小标：你勾的 / 你跳过 / 你加的 */
function EditTag({ label }: { label: string }) {
  return (
    <span className="ml-1.5 rounded-sm bg-accent-soft px-1 text-meta whitespace-nowrap text-accent-fg">{label}</span>
  )
}

function Steps({ plan, working, editing }: { plan: Plan; working: boolean; editing?: PlanEditing }) {
  const { steps } = plan
  const key = editing ? planEditKey(editing.sessionId, plan.id) : null
  const edits = usePlanEdits(key, steps)
  const change = (next: (e: PlanEdits) => PlanEdits): void => {
    if (key) setPlanEdits(key, next(edits ?? emptyEdits(steps)))
  }
  const [adding, setAdding] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const tell = async (): Promise<void> => {
    if (!editing || !edits || !key) return
    setSending(true)
    try {
      await editing.send(planEditMessage(steps, edits))
      markSent(key, edits)
    } finally {
      setSending(false)
    }
  }
  const list = useRef<HTMLOListElement>(null)
  const active = activeStep(steps)
  const [doneOpen, setDoneOpen] = useState(false)
  const foldable = canFoldDone(plan)
  const folded = foldable && !doneOpen
  // 当前步骤变了：只滚动步骤列表本身，不带动对话流
  useLayoutEffect(() => {
    const el = list.current
    const row = el?.querySelector<HTMLElement>('[aria-current="step"]')
    if (!el || !row) return
    if (row.offsetTop < el.scrollTop || row.offsetTop + row.offsetHeight > el.scrollTop + el.clientHeight)
      el.scrollTop = row.offsetTop - (el.clientHeight - row.offsetHeight) / 2
  }, [active, steps.length, folded])
  return (
    <ol ref={list} className="relative flex max-h-[15.5rem] flex-col overflow-y-auto px-1.5">
      {foldable && (
        <li>
          <button
            type="button"
            aria-expanded={doneOpen}
            title={tr(doneOpen ? 'session.progress.doneHide' : 'session.progress.doneShow')}
            onClick={() => setDoneOpen(!doneOpen)}
            className="press flex w-full items-start gap-2 rounded-md px-1.5 py-[3px] text-left text-list text-fg-muted hover:bg-hover"
          >
            <StepMark status="completed" />
            <span className="min-w-0 flex-1">{tr('session.progress.doneFolded', { n: plan.done })}</span>
            {doneOpen ? (
              <ChevronUp size={14} strokeWidth={1.5} className="mt-[3px] shrink-0" />
            ) : (
              <ChevronDown size={14} strokeWidth={1.5} className="mt-[3px] shrink-0" />
            )}
          </button>
        </li>
      )}
      {steps.map((s, i) => {
        if (folded && s.status === 'completed') return null
        const markedDone = !!edits?.done.includes(i)
        const markedSkip = !!edits?.skipped.includes(i)
        return (
          <li
            key={i}
            aria-current={i === active ? 'step' : undefined}
            className="group/step flex items-start gap-2 rounded-md px-1.5 py-[3px] text-list hover:bg-hover"
          >
            <StepMark status={markedDone ? 'completed' : s.status} live={working} />
            <span
              className={cn(
                'min-w-0 flex-1 break-words transition-colors duration-(--dur-base)',
                // 三级：正在做最亮加粗，没开始次一级，做完的再淡一级（最淡的 fg-faint 在浅色下对比度不够）
                markedSkip
                  ? 'text-fg-muted line-through'
                  : i === active && !markedDone
                    ? 'font-semibold text-fg'
                    : s.status === 'completed' || markedDone
                      ? 'text-fg-muted'
                      : 'text-fg-secondary',
              )}
            >
              {s.text}
              {markedDone && <EditTag label={tr('session.planEdit.markedDone')} />}
              {markedSkip && <EditTag label={tr('session.planEdit.markedSkip')} />}
            </span>
            {editing && s.status !== 'completed' && (
              <span className="flex shrink-0 gap-0.5 opacity-0 transition-opacity duration-(--dur-fast) group-focus-within/step:opacity-100 group-hover/step:opacity-100">
                <IconButton
                  icon={Check}
                  label={tr('session.planEdit.done')}
                  size={20}
                  iconSize={12}
                  active={markedDone}
                  aria-pressed={markedDone}
                  onClick={() => change(e => toggleMark(e, i, 'done'))}
                />
                <IconButton
                  icon={CircleSlash}
                  label={tr('session.planEdit.skip')}
                  size={20}
                  iconSize={12}
                  active={markedSkip}
                  aria-pressed={markedSkip}
                  onClick={() => change(e => toggleMark(e, i, 'skipped'))}
                />
              </span>
            )}
          </li>
        )
      })}
      {edits?.added.map((text, j) => (
        <li key={`added-${j}`} className="group/step flex items-start gap-2 rounded-md px-1.5 py-[3px] text-list">
          <StepMark status="pending" />
          <span className="min-w-0 flex-1 break-words text-fg-secondary">
            {text}
            <EditTag label={tr('session.planEdit.added')} />
          </span>
          <span className="shrink-0 opacity-0 group-focus-within/step:opacity-100 group-hover/step:opacity-100">
            <IconButton
              icon={X}
              label={tr('session.planEdit.removeAdded')}
              size={20}
              iconSize={12}
              onClick={() => change(e => removeAdded(e, j))}
            />
          </span>
        </li>
      ))}
      {plan.carried?.map((s, i) => (
        <li key={`carried-${i}`} className="flex items-start gap-2 rounded-md px-1.5 py-[3px] text-list">
          {/* 停下时可能还是进行中：这里不再标，免得看着像正在做 */}
          <StepMark status="pending" />
          <span className="min-w-0 break-words text-fg-muted">
            {s.text}
            <span className="ml-1.5 rounded-sm bg-warn/12 px-1 text-meta whitespace-nowrap text-warn">
              {tr('session.progress.carried')}
            </span>
          </span>
        </li>
      ))}
      {editing && (
        <li className="px-1.5 py-[3px]">
          {adding === null ? (
            <button
              type="button"
              onClick={() => setAdding('')}
              className="press flex items-center gap-1.5 rounded-md py-0.5 text-meta text-fg-muted hover:text-fg"
            >
              <Plus size={13} strokeWidth={1.75} />
              {tr('session.planEdit.add')}
            </button>
          ) : (
            <input
              autoFocus
              value={adding}
              aria-label={tr('session.planEdit.add')}
              placeholder={tr('session.planEdit.addPlaceholder')}
              onChange={e => setAdding(e.target.value)}
              onBlur={() => setAdding(null)}
              onKeyDown={e => {
                if (e.nativeEvent.isComposing) return
                if (e.key === 'Enter') {
                  e.preventDefault()
                  const text = adding.trim()
                  if (text) change(ed => addStep(ed, text))
                  setAdding('')
                } else if (e.key === 'Escape') {
                  e.preventDefault()
                  e.stopPropagation()
                  setAdding(null)
                }
              }}
              className="w-full rounded-md border border-line bg-app px-2 py-1 text-list text-fg outline-none placeholder:text-fg-faint focus:border-accent"
            />
          )}
        </li>
      )}
      {editing && edits && editCount(edits) > 0 && (
        <li
          data-plan-edits
          className="mt-1 flex items-center gap-1.5 border-t border-line-subtle px-1.5 pt-1.5 text-meta"
        >
          <span className="min-w-0 flex-1 truncate text-fg-muted">
            {edits.sent ? tr('session.planEdit.sent') : tr('session.planEdit.count', { n: editCount(edits) })}
          </span>
          <Button variant="ghost" className="h-6 px-2 text-meta" onClick={() => key && setPlanEdits(key, null)}>
            {tr('session.planEdit.reset')}
          </Button>
          {!edits.sent && (
            <Button
              data-plan-tell
              variant="primary"
              className="h-6 rounded-md px-2 text-meta"
              disabled={sending}
              onClick={() => void tell()}
            >
              {tr('session.planEdit.tell')}
            </Button>
          )}
        </li>
      )}
    </ol>
  )
}

function Agents({
  agents,
  divided,
  onStop,
  brief,
  onView,
}: {
  agents: ProgressAgent[]
  divided: boolean
  onStop?: (ids: string[]) => Promise<string[]>
  /** 对话里已经有每个子智能体的小框：这里只留一行（个数、全部停止、查看），不再逐个列（docs/ui/progress-card.md §13） */
  brief?: boolean
  onView?: () => void
}) {
  const openTrace = useOpenTrace()
  const now = useNow(!brief && agents.some(a => a.state === 'running'))
  const seen = useFirstSeen()
  const [stopping, setStopping] = useState<Set<string>>(() => new Set())
  const stop = (ids: string[]): void => {
    setStopping(s => new Set([...s, ...ids]))
    void onStop?.(ids).then(failed => {
      if (failed.length > 0) setStopping(s => new Set([...s].filter(id => !failed.includes(id))))
    })
  }
  const running = agents.filter(a => a.state === 'running' && a.background && !stopping.has(a.id)).map(a => a.id)
  return (
    <div className={cn('px-1.5', divided && 'mt-1.5 border-t border-line-subtle pt-1.5')}>
      <div
        data-progress-agents={brief ? 'brief' : ''}
        className="flex items-center gap-1 px-1.5 pb-0.5 text-meta text-fg-faint"
      >
        <span>
          {tr('session.progress.subagents')} <span className="tabular-nums">{agents.length}</span>
        </span>
        <span className="flex-1" />
        {brief && onView && (
          <button type="button" onClick={onView} className="press rounded px-1 hover:bg-hover hover:text-fg-secondary">
            {tr('session.progress.viewAgents')}
          </button>
        )}
        {onStop && running.length > 0 && (
          <button
            type="button"
            onClick={() => stop(running)}
            className="press inline-flex items-center gap-1 rounded px-1 text-danger hover:bg-hover"
          >
            <Square size={9} strokeWidth={0} fill="currentColor" />
            {tr('subagentStop.stopAll')}
          </button>
        )}
      </div>
      <ul hidden={brief} className="flex max-h-[11rem] flex-col overflow-y-auto [&[hidden]]:hidden">
        {/* 缩成一行时不渲染各行：它们每秒刷新用时 */}
        {(brief ? [] : agents).map(a => {
          const time = elapsed(a, a.state, now)
          return (
            <li key={a.id} className="group relative flex items-start">
              <button
                type="button"
                onClick={() => openTrace?.({ agentId: a.id })}
                title={tr('session.live.SessionStrips.viewSubagentConversation')}
                className={cn(
                  'press flex min-w-0 flex-1 items-start gap-2 rounded-md px-1.5 py-1 text-left hover:bg-hover',
                  onStop && a.state === 'running' && a.background && 'pr-8',
                )}
              >
                <StateIcon state={a.state} />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="flex min-w-0 items-center gap-1.5 text-list">
                    {/* 任务名优先：模型名、类型限宽、先缩到三个字宽，长了各自省略（GitHub #38） */}
                    <span className="min-w-0 truncate text-fg">{a.label}</span>
                    {a.model && (
                      <span
                        title={a.model}
                        className="max-w-[35%] min-w-[3em] shrink-[10] truncate text-meta text-fg-faint"
                      >
                        {shortModel(a.model)}
                        {a.effort && ` · ${effortLabel(a.effort)}`}
                      </span>
                    )}
                    {a.type && (
                      <span className="max-w-[30%] min-w-[3em] shrink-[10] truncate rounded-sm border border-line px-1 text-meta leading-[1.4] text-fg-muted">
                        {a.type}
                      </span>
                    )}
                    <span className="flex-1" />
                    {a.state === 'stopped' ? (
                      <span className="shrink-0 text-meta text-fg-faint">{RUN_STATE_LABEL.stopped}</span>
                    ) : (
                      time > 0 && (
                        <span className="shrink-0 text-meta text-fg-faint tabular-nums">{formatDuration(time)}</span>
                      )
                    )}
                  </span>
                  {(a.modelSource === 'agnes' || a.modelSource === 'agnes-match') && (
                    <span className="w-fit">
                      <AgnesModelBadge source={a.modelSource} />
                    </span>
                  )}
                  <ActivityLine agent={a} now={now} seen={seen} />
                </span>
              </button>
              {onStop && a.state === 'running' && a.background && (
                <button
                  type="button"
                  aria-label={tr('subagentStop.stopOne')}
                  title={tr('subagentStop.stopOne')}
                  disabled={stopping.has(a.id)}
                  onClick={() => stop([a.id])}
                  className="press absolute top-1 right-1 inline-flex size-5 items-center justify-center rounded bg-danger/10 text-danger opacity-0 group-hover:opacity-100 focus-visible:opacity-100 disabled:pointer-events-none disabled:opacity-40"
                >
                  <Square size={9} strokeWidth={0} fill="currentColor" />
                </button>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

/** 子智能体下面那一行「正在做什么」（agentActivity.ts）；悬停看完整的一句和最近 3 步 */
function ActivityLine({ agent, now, seen }: { agent: ProgressAgent; now: number; seen: (id: string) => number }) {
  useI18n()
  const line = agentActivity(agent, agent.steps)
  if (!line) return null
  return (
    <span
      data-activity={line.kind}
      title={activityTooltip(line, agent.steps, seen, now)}
      className={cn(
        'truncate text-meta',
        line.kind === 'failed' ? 'text-danger' : line.kind === 'task' ? 'text-fg-faint' : 'text-fg-muted',
      )}
    >
      {line.text}
      {line.kind === 'step' && line.stepId && (
        <span className="text-fg-faint tabular-nums"> · {agoText(now - seen(line.stepId))}</span>
      )}
    </span>
  )
}

export function ProgressCard({
  progress,
  agentLimit,
  belowFind,
  offset = 0,
  onOpenTrace,
  onStopAgents,
  expandToken,
  expandSeen,
  docked = false,
  onDock,
  onConfigure,
  overrideCount = 0,
  planEditing,
}: {
  progress: Progress
  agentLimit?: number | null
  /** 对话内搜索条打开着：卡片挪到搜索条下面 */
  belowFind?: boolean
  /** 上面后台任务条的高度：卡片放到任务条下面，不盖住「输出 / 停止」 */
  offset?: number
  onOpenTrace?: () => void
  /** 停一个或几个子智能体；引擎没有后台任务能力时不传，界面不出停止按钮 */
  onStopAgents?: (ids: string[]) => Promise<string[]>
  /** 变一次就把卡片展开（保留模式的「查看」） */
  expandToken?: number
  /** 用过的 expandToken：卡片每轮重新挂载，记在外层，旧的不会再展开一次 */
  expandSeen?: RefObject<number>
  /** 停靠在概况里（portal 进右栏）：不量宽度、不浮着，没有 ✕ 和停靠按钮，收起不存偏好 */
  docked?: boolean
  /** 点了去概况；不传时不显示按钮（代码模式没有概况） */
  onDock?: () => void
  onConfigure?: () => void
  overrideCount?: number
  /** 能改计划时给（只读会话不给）：悬停出完成 / 跳过、加一条、告诉 AI */
  planEditing?: PlanEditing
}) {
  useI18n()
  const probe = useRef<HTMLSpanElement>(null)
  const card = useRef<HTMLElement>(null)
  const stripBox = useRef<HTMLDivElement>(null)
  const [narrow, setNarrow] = useState(false)
  const [peek, setPeek] = useState(false)
  // 变宽了就不再是临时盖住：不留着，免得下次变窄时自己弹出来
  if (peek && !narrow) setPeek(false)
  const [userCollapsed, setUserCollapsed] = useState<boolean | null>(null)
  const [stored] = useState(readCollapsed)
  // 量对话区（卡片的定位容器）的宽度。条和卡片都可能不在，量的是总在的 probe 的父元素
  useLayoutEffect(() => {
    const box = probe.current?.parentElement
    // 停靠时父元素是右栏，比阈值窄是常态，不能算窄。进出停靠都会重新挂载，narrow 从 false 开始
    if (!box || docked) return
    const measure = (): void => {
      // 隐藏的标签、右栏最大化时可能量到 0：留着上一次的
      if (box.clientWidth > 0) setNarrow(box.clientWidth < NARROW_PX)
    }
    measure()
    const ro = settledResizeObserver(measure)
    ro.observe(box)
    return () => ro.disconnect()
  }, [docked])
  const { plan, agents } = progress
  // 全部勾完、它还在写总结：停一会儿自动折叠，不存成偏好；这份计划手动动过卡片就不管了；换一份计划自然展开
  const allDone = !!plan && plan.done === plan.steps.length
  const agentRunning = agents.some(a => a.state === 'running')
  const planId = plan?.id ?? null
  const [foldedPlan, setFoldedPlan] = useState<string | null>(null)
  const keptOpen = useRef<string | null>(null)
  const autoFolded = allDone && !agentRunning && foldedPlan === planId
  useEffect(() => {
    if (!allDone || agentRunning || keptOpen.current === planId) return
    const timer = window.setTimeout(() => {
      // 等的这 2 秒里手动动过卡片：听用户的
      if (keptOpen.current !== planId) setFoldedPlan(planId)
    }, ALL_DONE_FOLD_MS)
    return () => window.clearTimeout(timer)
  }, [allDone, agentRunning, planId])
  useEffect(() => {
    if (!expandToken || !expandSeen || expandSeen.current === expandToken) return
    expandSeen.current = expandToken
    setUserCollapsed(false)
    setFoldedPlan(null)
    keptOpen.current = planId
    setPeek(true)
    // 只在「查看」时：换计划不算
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expandToken])
  // 存的偏好管的是对话区里的卡片；概况本来就是来看它的，停靠时默认展开
  const preferCollapsed = userCollapsed ?? (!docked && stored)
  const collapsed = autoFolded || preferCollapsed
  const { strip, card: placed } = cardPlacement({ docked, narrow, collapsed, peek })
  const over = placed === 'over'
  // 临时盖住的卡片点别处收回。条要算在里面，不然点条上的按钮会先收回、再被 click 打开。不接 Esc：输入框里 Esc 是停止这一轮
  useEffect(() => {
    if (!over) return
    const down = (e: PointerEvent): void => {
      const target = e.target as Element
      // 卡片里弹出的层（功能提示）画在 body 上，点它不算点别处
      if (!card.current?.contains(target) && !stripBox.current?.contains(target) && !target.closest?.('[data-popover]'))
        setPeek(false)
    }
    document.addEventListener('pointerdown', down, true)
    return () => document.removeEventListener('pointerdown', down, true)
  }, [over])
  const toggle = (): void => {
    keptOpen.current = planId
    setFoldedPlan(null)
    // 窄的时候只是临时看一眼，不动偏好
    if (narrow) {
      setPeek(!peek)
      return
    }
    // 只是自动折叠的：去掉就展开了，不动偏好。本来就想折叠（存过）时往下走，一次点击就展开
    if (autoFolded && !preferCollapsed) return
    setUserCollapsed(!collapsed)
    if (!docked) saveCollapsed(!collapsed)
  }
  const open = over || (placed !== null && !collapsed)
  // 对话区里的卡片展开着：同一份计划的待办行不再重复显示（progressOpen.ts）
  useLayoutEffect(() => (open && !docked && planId ? markProgressOpen(planId) : undefined), [open, docked, planId])
  // 对话里已经有每个子智能体的小框时，卡片里只留一行。照旧逐个列的：没有计划（卡片只有子智能体）、后台续跑、
  // 有后台子智能体（只有它们能单独停，派出它们的小框可能在已经收起的上一轮里）、别的显示方式
  const subagentView = useSubagentView()
  // 停靠在概况里、概况「智能体」分组开着：每个智能体已经列在那里（docs/ui/overview-agents.md），卡片里也只留一行；
  // 有后台子智能体照旧逐个列（单个停止只在这里，分组和追踪里都没有）
  const agentsInOverview = !useOverviewPrefs().hidden.includes('agents')
  const noBackground = agents.every(a => !a.background)
  const briefAgents = docked
    ? agentsInOverview && noBackground
    : !!plan && !progress.background && subagentView === 'box' && noBackground
  const finished = !open && allDone
  const step = plan ? plan.steps[activeStep(plan.steps)] : undefined
  const current = open ? undefined : step
  const chevron = (
    <IconButton
      icon={open ? ChevronUp : ChevronDown}
      label={tr(open ? 'session.progress.collapse' : 'session.progress.expand')}
      aria-expanded={open}
      size={24}
      iconSize={14}
      onClick={toggle}
    />
  )
  const dismiss = !docked && (
    <IconButton icon={X} label={tr('session.progress.dismiss')} size={24} iconSize={14} onClick={progress.dismiss} />
  )
  const dock = !docked && onDock && (
    <IconButton icon={PanelRight} label={tr('overview.dock')} size={24} iconSize={14} onClick={onDock} />
  )
  const configure = onConfigure && (
    <IconButton
      icon={SlidersHorizontal}
      label={tr('subagentRoute.session.title')}
      size={24}
      iconSize={14}
      onClick={onConfigure}
    />
  )
  return (
    <>
      <span ref={probe} hidden />
      {strip && (
        <div
          ref={stripBox}
          data-progress-strip
          className="conversation-inset conversation-reading conversation-reading-strips shrink-0 pt-3"
        >
          <div className="conversation-message flex h-9 items-center gap-2 rounded-lg border border-line-card bg-popover pr-1.5 pl-3 whitespace-nowrap">
            <span className="text-list font-medium text-fg">{tr('session.progress.title')}</span>
            {/* 有当前步骤时，特别窄就让给它（conversation.css）；没有时这一句是唯一的信息，一直留着 */}
            {/* 有子智能体时这一句能点：打开子智能体列表（docs/ui/subagent-list-nav.md §2.1） */}
            {onOpenTrace && agents.length > 0 ? (
              <button
                type="button"
                data-progress-sum={step ? '' : undefined}
                title={tr('subagentNav.listTip')}
                onClick={onOpenTrace}
                className={cn(
                  'min-w-0 truncate rounded-sm text-left text-meta tabular-nums underline decoration-dotted underline-offset-[3px] hover:text-fg',
                  allDone ? 'text-success' : 'text-fg-muted',
                )}
              >
                {summary(plan, agents, allDone, agentLimit)}
              </button>
            ) : (
              <span
                data-progress-sum={step ? '' : undefined}
                className={cn('min-w-0 truncate text-meta tabular-nums', allDone ? 'text-success' : 'text-fg-muted')}
              >
                {summary(plan, agents, allDone, agentLimit)}
              </span>
            )}
            {/* 卡片展开着（窄的时候盖在这一条下面）：当前步骤卡片里有，这里不重复 */}
            {step && !open ? (
              <div className="flex min-w-0 flex-1 items-start gap-1.5 text-list font-semibold text-fg">
                <StepMark status="in_progress" live={progress.working} />
                <span title={step.text} className="min-w-0 truncate">
                  {step.text}
                </span>
              </div>
            ) : (
              <span className="flex-1" />
            )}
            <span className="flex shrink-0 items-center gap-1">
              {configure}
              {dock}
              {chevron}
              {dismiss}
            </span>
          </div>
        </div>
      )}
      {placed && (
        <section
          ref={card}
          data-progress-float={placed === 'float' ? '' : undefined}
          aria-label={tr('session.progress.title')}
          style={
            docked
              ? undefined
              : { top: over ? STRIP_PX + offset + (belowFind ? 52 : 8) : (belowFind ? 56 : 12) + offset }
          }
          className={cn(
            'flex flex-col py-2',
            docked
              ? // 概况里的卡片底色和圆角在停靠位置上（OverviewPanel），这里不画框
                'py-0'
              : cn(
                  'group/progress pop-in absolute z-20 max-h-[60%] w-[min(22rem,calc(100%-2rem))] rounded-xl border border-line-card bg-popover shadow-popover',
                  over ? 'right-4' : 'right-5',
                ),
          )}
        >
          <div className={cn('flex items-center', docked ? 'min-h-8 gap-2 px-2' : 'min-h-6 gap-2 pr-1.5 pl-3')}>
            {docked && <List size={15} strokeWidth={1.6} className="shrink-0 text-fg-muted" />}
            <span className={docked ? 'text-list font-semibold text-fg' : 'shrink-0 text-meta text-fg-faint'}>
              {tr('session.progress.title')}
            </span>
            {!docked && (
              <span
                data-progress-summary
                className={cn('min-w-0 truncate text-meta tabular-nums', finished ? 'text-success' : 'text-fg-muted')}
              >
                {summary(plan, agents, finished, agentLimit)}
              </span>
            )}
            {docked && plan && (
              <span className="inline-grid h-[18px] min-w-[18px] place-items-center rounded-full bg-ov-chip px-[5px] text-label font-medium text-fg-muted tabular-nums">
                {plan.done}/{plan.steps.length}
              </span>
            )}
            {progress.background && (
              <span className="ml-1 truncate text-meta text-fg-muted">{tr('session.progress.background')}</span>
            )}
            <span className="flex-1" />
            <span
              className={cn(
                'flex shrink-0 items-center gap-1',
                !docked &&
                  'opacity-0 transition-opacity duration-(--dur-fast) group-focus-within/progress:opacity-100 group-hover/progress:opacity-100',
              )}
            >
              {dock}
              {configure}
              {onOpenTrace && (
                <IconButton
                  icon={Bot}
                  label={tr('session.live.AgentTracePanel.agentActivity')}
                  size={24}
                  iconSize={14}
                  onClick={onOpenTrace}
                />
              )}
              {chevron}
              {dismiss}
            </span>
          </div>
          {docked && (
            <div className={cn('px-2 pb-1 text-meta tabular-nums', finished ? 'text-success' : 'text-fg-muted')}>
              {summary(plan, agents, finished, agentLimit)}
            </div>
          )}
          {current && (
            <div
              className={cn(
                'mx-1.5 flex items-start gap-2 rounded-md px-1.5 py-[3px] text-list font-semibold text-fg',
                !docked && 'mt-0.5',
              )}
            >
              <StepMark status="in_progress" live={progress.working} />
              <span title={current.text} className="min-w-0 truncate">
                {current.text}
              </span>
            </div>
          )}
          {open && (
            <div className="flex min-h-0 flex-col overflow-y-auto">
              {plan && <Steps key={plan.id} plan={plan} working={progress.working} editing={planEditing} />}
              {agents.length > 0 && (
                <Agents
                  agents={agents}
                  divided={!!plan}
                  onStop={onStopAgents}
                  brief={briefAgents}
                  onView={onOpenTrace}
                />
              )}
            </div>
          )}
          {onConfigure && open && (
            <div className="mx-3 mt-2 flex items-center gap-1">
              <button
                type="button"
                onClick={onConfigure}
                className="rounded-sm py-1 text-left text-meta text-accent-fg hover:bg-hover"
              >
                {tr(overrideCount ? 'subagentRoute.session.overridden' : 'subagentRoute.session.title', {
                  n: overrideCount,
                })}
              </button>
              <FeatureTip id="subagent" />
            </div>
          )}
        </section>
      )}
    </>
  )
}
