import { Fragment, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  Check,
  FileText,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  CircleX,
  Clock,
  CirclePause,
  Hand,
  Inbox,
  MessageSquare,
  Package,
  Settings2,
  Plus,
  Search,
  ShieldAlert,
  Trash2,
  X,
  type LucideIcon,
} from 'lucide-react'
import { useI18n } from '@/i18n/I18nProvider'
import { tr } from '../../i18n/core'
import { cn, DiffStat, IconButton, Popover, Spinner, useRestoreFocus } from '@/ui'
import { ConfirmDialog } from '@/ui/ConfirmDialog'
import type { ChannelMember, ChannelTask } from '@/data/types'
import type { ChannelFlow, FlowStep } from '../../../../shared/types/channels'
import { FLOW_MAX_STEPS, flowDependencies, removePlan } from '../../../../shared/channels/flowEdit'
import { MemberAvatar } from './ChannelMessage'
import { ActivityLines } from './ActivityLines'
import { TaskChanges } from './TaskChanges'
import { activityView, taskElapsed } from './taskActivity'
import { durText, usageBreakdownTitle, usageText, usageTotalTokens } from './format'
import { formatTokens } from '@/features/usage/format'
import { channelActions } from './store'
import { stepStats } from './ChannelFlowCard'
import { StepNumber, StepReference, StepText, StepWait } from './StepReferences'
import {
  byWireZ,
  canvasNodes,
  canvasStages,
  canvasWires,
  columnGaps,
  IN,
  neighbours,
  OUT,
  STEP_PHASES,
  stepPhases,
  type CanvasNode,
  type CanvasStatus,
  type WireState,
} from './flowCanvasModel'

type Members = ReadonlyMap<string, ChannelMember>

/** 步骤状态的文字（流程卡原来那一套，带等谁、问谁、打回几次） */
export type StepStatusText = (step: FlowStep) => {
  text: string
  running: boolean
  waiting?: ReturnType<typeof flowDependencies>
}

/**
 * 画布上能改什么。草稿里编辑分工，开工后可改派或删未派出的步骤。
 * 不传就是只读
 */
export interface CanvasEdit {
  /** 能选的 AI 成员；不传就不能换人 */
  agents?: readonly ChannelMember[]
  /** 换执行这一步的成员 */
  onMember?: (stepId: string, memberId: string) => void
  onReassign?: (step: FlowStep, memberId: string, queued: boolean) => void
  /** 审核：reviewId 是要换人的那一步审查（null 是新加）；memberId 为 null 是留空（这一步不审核） */
  onReviewer?: (stepId: string, reviewId: string | null, memberId: string | null) => void
  /** 这一步能不能删（确认过、需要的话二次确认后才调 onRemove） */
  removable?: (node: CanvasNode) => boolean
  onRemove?: (stepId: string) => void
}

const ICON: Record<Exclude<CanvasStatus, 'running'>, { icon: LucideIcon; className: string }> = {
  pending: { icon: Clock, className: 'text-fg-faint' },
  queued: { icon: Clock, className: 'text-fg-muted' },
  asking: { icon: Hand, className: 'text-warn' },
  gated: { icon: ShieldAlert, className: 'text-warn' },
  reviewing: { icon: ShieldAlert, className: 'text-warn' },
  delivered: { icon: CircleCheck, className: 'text-success' },
  failed: { icon: CircleX, className: 'text-danger' },
  stopped: { icon: CirclePause, className: 'text-fg-faint' },
}

/** 标题栏底色和下边线：进行中橙、审核 / 等你琥珀、失败红、完成绿 */
const TONE: Record<CanvasStatus, string> = {
  pending: '',
  queued: 'bg-subtle',
  running: 'bg-active/7',
  asking: 'bg-warn/10',
  gated: 'bg-warn/10',
  reviewing: 'bg-warn/10',
  delivered: 'bg-success/7',
  failed: 'bg-danger/8',
  stopped: '',
}

const WIRE: Record<WireState, string> = {
  idle: 'stroke-fg-faint/70 [stroke-dasharray:4_4]',
  ready: 'stroke-success/55',
  // 顺着依赖方向流动的虚线（globals.css .flow-wire-live）：看得出产出从哪流向哪
  flow: 'stroke-active [stroke-width:2] flow-wire-live',
  done: 'stroke-success',
  bad: 'stroke-danger [stroke-dasharray:3_3]',
}

export function StatusIcon({ status }: { status: CanvasStatus }) {
  if (status === 'running') return <Spinner size={13} />
  const s = ICON[status]
  return <s.icon size={14} strokeWidth={1.75} className={cn('shrink-0', s.className)} />
}

/** 左进右出的端口；对齐标题栏中线 */
function Port({ side, on, live }: { side: 'in' | 'out'; on?: boolean; live?: boolean }) {
  return (
    <span
      aria-hidden
      data-port={side}
      className={cn(
        // 实色底（毛玻璃下 bg-surface 是半透明的，连线会透出来）
        'absolute top-[15px] size-[11px] rounded-full border-2 bg-[var(--wall-surface)]',
        side === 'in' ? '-left-[6px]' : '-right-[6px]',
        live ? 'border-active bg-active' : on ? 'border-success bg-success' : 'border-line-strong',
      )}
    />
  )
}

/** 需求 / 交付：圆形端点，名字放提示里 */
function Terminal({ id, done }: { id: typeof IN | typeof OUT; done: boolean }) {
  const label = tr(id === IN ? 'channels.canvas.in' : 'channels.canvas.out')
  const Icon = id === IN ? MessageSquare : done ? CircleCheck : Package
  return (
    <div
      data-node={id}
      title={label}
      aria-label={label}
      className={cn(
        'flow-node relative z-[1] grid size-9 shrink-0 place-items-center rounded-full border',
        id === OUT && !done ? 'border-dashed border-fg-faint' : 'border-line-strong',
        id === OUT && done && 'border-success/45 text-success',
      )}
    >
      <Icon size={14} strokeWidth={1.75} className={cn(id === OUT && done ? 'text-success' : 'text-fg-muted')} />
      <Port side={id === IN ? 'out' : 'in'} on={id === IN || done} />
    </div>
  )
}

/** 交付卡里「没做完」最多列几条，多的悬停看 */
const OPEN_MAX = 3

/**
 * 交付卡（汇总和交付端点合成一张，放最右边）：报告由软件拼——改了哪些文件、增删行数、各步的检查、审查结论、没做完的。
 * 只在按模板拆的流程上用；手写的流程照旧是一个交付小圆点
 */
function DeliverCard({
  flow,
  taskOf,
  members,
  done,
}: {
  flow: ChannelFlow
  taskOf: ReadonlyMap<string, ChannelTask>
  members: Members
  done: boolean
}) {
  useI18n()
  const nameOf = (id: string) => members.get(id)?.name ?? '?'
  const work = flow.steps.filter(s => s.role === 'change' || (!s.role && s.kind === 'work'))
  const tasks = work.flatMap(s => (s.taskId ? [taskOf.get(s.taskId)].filter((t): t is ChannelTask => !!t) : []))
  const files = new Set(work.flatMap(s => s.result?.files ?? []))
  const added = tasks.reduce((n, t) => n + (t.diff?.added ?? 0), 0)
  const removed = tasks.reduce((n, t) => n + (t.diff?.removed ?? 0), 0)
  const cmds = tasks.flatMap(t => t.checks?.items.filter(i => i.kind === 'command') ?? [])
  const bad = [...new Set(cmds.filter(c => c.kind === 'command' && c.status !== 'pass').map(c => c.label))]
  const okNames = [...new Set(cmds.map(c => c.label))]
  const reviews = flow.steps.filter(s => s.kind === 'review')
  const open = flow.steps.flatMap(s => s.result?.open ?? [])
  const sep = tr('channels.composer.nameSep')
  return (
    <div
      data-node={OUT}
      className="flow-node relative z-[1] w-[300px] shrink-0 rounded-2xl border-[1.5px] border-[color-mix(in_srgb,var(--avatar-blue)_45%,transparent)] shadow-[0_0_0_4px_color-mix(in_srgb,var(--avatar-blue)_8%,transparent)]"
    >
      <div
        title={tr('channels.canvas.deliver.hint')}
        className="flex h-[42px] items-center gap-1.5 rounded-t-2xl border-b border-line-subtle bg-[color-mix(in_srgb,var(--avatar-blue)_7%,transparent)] px-3"
      >
        {done ? (
          <CircleCheck size={14} strokeWidth={1.75} className="shrink-0 text-success" />
        ) : (
          <Package size={14} strokeWidth={1.75} className="shrink-0 text-[var(--avatar-blue)]" />
        )}
        <span className="rounded-full bg-[color-mix(in_srgb,var(--avatar-blue)_12%,transparent)] px-1.5 text-label font-semibold text-[var(--avatar-blue)]">
          {tr('channels.canvas.deliver')}
        </span>
      </div>
      <div className="flex flex-col gap-2 px-3 pt-2.5 pb-3 text-meta">
        {done ? (
          <dl className="grid grid-cols-[auto_1fr] gap-x-2.5 gap-y-1">
            <dt className="text-fg-faint">{tr('channels.canvas.deliver.files')}</dt>
            <dd className="min-w-0 text-fg-body" title={[...files].join('\n') || undefined}>
              {tr('channels.canvas.deliver.filesN', { n: files.size })}
              {(added > 0 || removed > 0) && (
                <DiffStat added={added} removed={removed} className="ml-1.5 font-mono text-label" />
              )}
            </dd>
            <dt className="text-fg-faint">{tr('channels.canvas.deliver.checks')}</dt>
            <dd className={cn('min-w-0', bad.length ? 'text-danger' : 'text-fg-body')}>
              {bad.length
                ? tr('channels.canvas.deliver.checksBad', { names: bad.join(sep) })
                : okNames.length
                  ? tr('channels.canvas.deliver.checksOk', { names: okNames.join(sep) })
                  : tr('channels.canvas.deliver.checksNone')}
            </dd>
            <dt className="text-fg-faint">{tr('channels.canvas.deliver.review')}</dt>
            <dd className="min-w-0 text-fg-body">
              {!reviews.length
                ? tr('channels.canvas.deliver.reviewNone')
                : reviews.every(r => r.skipped)
                  ? tr('channels.canvas.deliver.reviewSkip')
                  : tr('channels.canvas.deliver.reviewPass', {
                      name: [...new Set(reviews.filter(r => !r.skipped).map(r => nameOf(r.memberId)))].join(sep),
                    })}
            </dd>
            {open.length > 0 && (
              <>
                <dt className="text-warn-fg">{tr('channels.canvas.deliver.open')}</dt>
                <dd className="min-w-0 text-warn-fg" title={open.join('\n')}>
                  {/* 每条最多两行、只列前几条，全文悬停看，免得把卡片撑得很长 */}
                  <ul className="flex flex-col gap-1">
                    {open.slice(0, OPEN_MAX).map((o, i) => (
                      <li key={i} className="line-clamp-2 leading-relaxed">
                        {o}
                      </li>
                    ))}
                  </ul>
                  {open.length > OPEN_MAX && (
                    <span className="text-label text-fg-faint">
                      {tr('channels.canvas.deliver.openMore', { n: open.length - OPEN_MAX })}
                    </span>
                  )}
                </dd>
              </>
            )}
          </dl>
        ) : (
          <p className="line-clamp-3 leading-relaxed text-fg-faint">{tr('channels.canvas.deliver.wait')}</p>
        )}
      </div>
      <Port side="in" on={done} />
    </div>
  )
}

const CHIP =
  'flow-chip inline-flex h-[22px] min-w-0 items-center gap-1.5 rounded-full border pr-2 pl-0.5 text-meta text-fg-secondary'

type ChipState = { text: string; tone: 'ok' | 'warn' | 'bad' | 'muted' } | null

const CHIP_TONE: Record<NonNullable<ChipState>['tone'], string> = {
  ok: 'text-success',
  warn: 'text-warn',
  bad: 'text-danger',
  muted: 'text-fg-faint',
}

/** 执行这一步的成员在干嘛：没开始不写 */
function execState(step: FlowStep): ChipState {
  if (step.status === 'running' || step.status === 'asking')
    return { text: tr('channels.canvas.st.running'), tone: 'warn' }
  if (step.status === 'delivered' || step.status === 'gated')
    return { text: tr('channels.canvas.st.delivered'), tone: 'ok' }
  if (step.status === 'failed') return { text: tr('channels.canvas.st.failed'), tone: 'bad' }
  return null
}

/** 审核的成员在干嘛：执行还在做时写「等交付」，交付了写审核中 / 通过 / 打回 */
function reviewState(step: FlowStep, review: FlowStep): ChipState {
  if (review.status === 'delivered')
    return review.result?.verdict === 'reject'
      ? { text: tr('channels.canvas.st.reject'), tone: 'warn' }
      : { text: tr('channels.canvas.st.pass'), tone: 'ok' }
  if (review.status === 'failed') return { text: tr('channels.canvas.st.failed'), tone: 'bad' }
  if (step.status === 'delivered') return { text: tr('channels.canvas.st.reviewing'), tone: 'warn' }
  if (step.status === 'running' || step.status === 'asking')
    return { text: tr('channels.canvas.st.waiting'), tone: 'muted' }
  return null
}

/** 节点上执行 / 审核的那一行成员；state 是这个人现在的状态（跟在名字后面） */
function MemberChip({
  member,
  model,
  state,
}: {
  member: ChannelMember | undefined
  model?: string | null
  state?: ChipState
}) {
  return (
    <span className={CHIP} title={model ? `${member?.name ?? '?'} · ${model}` : member?.name}>
      <MemberAvatar member={member} size={18} />
      <span className="min-w-0 truncate">{member?.name ?? '?'}</span>
      {state && <span className={cn('shrink-0 text-label', CHIP_TONE[state.tone])}>{state.text}</span>}
    </span>
  )
}

/** 节点正文的一行：左边一个小标签（已交付 / 审核），右边一句话 */
function StageLine({ label, tone, text }: { label: string; tone: 'ok' | 'warn' | 'bad'; text: string }) {
  return (
    <div className="flex min-w-0 items-start gap-2 text-meta leading-relaxed">
      <span
        className={cn(
          'mt-px shrink-0 rounded px-1.5 text-label',
          tone === 'ok' && 'bg-success/10 text-success',
          tone === 'warn' && 'bg-warn/12 text-warn-fg',
          tone === 'bad' && 'bg-danger/10 text-danger',
        )}
      >
        {label}
      </span>
      <span className="line-clamp-2 min-w-0 text-fg-secondary" title={text}>
        {text}
      </span>
    </div>
  )
}

/** 菜单里的一行：头像、名字、模型；当前的打勾，正在干活的标「忙」，审核菜单里的执行本人标出来 */
function PickRow({
  icon,
  name,
  sub,
  checked,
  tag,
  title,
  onClick,
}: {
  icon: ReactNode
  name: string
  sub: string
  checked: boolean
  tag?: { text: string; busy?: boolean; title?: string } | null
  title?: string
  onClick: () => void
}) {
  return (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={checked}
      data-menu-item
      data-pick-row
      title={title}
      onClick={onClick}
      className={cn(
        'flex w-full min-w-0 items-center gap-2.5 rounded-md px-2 py-1.5 text-left outline-none',
        checked ? 'bg-accent-soft' : 'hover:bg-hover focus-visible:bg-hover',
      )}
    >
      {icon}
      <span className="flex min-w-0 flex-1 flex-col leading-tight">
        <span className="truncate text-list font-medium text-fg">{name}</span>
        <span className="truncate text-label text-fg-faint">{sub}</span>
      </span>
      {tag && (
        <span
          title={tag.title}
          className={cn(
            'shrink-0 rounded px-1.5 text-label',
            tag.busy ? 'bg-active/10 text-active' : 'bg-subtle text-fg-muted',
          )}
        >
          {tag.text}
        </span>
      )}
      {checked && <Check size={14} strokeWidth={2.25} className="shrink-0 text-accent-fg" />}
    </button>
  )
}

/**
 * 能换人的成员（草稿里）：点开选 AI 成员；审核槽多一项「留空」；执行本人也能选（自己审或用同一个模型审）。
 * member 为 undefined 时是空的审核槽（虚线，悬停出 +）。打开时胶囊描一圈强调色、画布上别的卡淡下去（globals.css）
 */
function MemberPick({
  member,
  state,
  label,
  agents,
  blank,
  full,
  heading,
  self,
  onPick,
}: {
  member: ChannelMember | undefined
  state?: ChipState
  label: string
  agents: readonly ChannelMember[]
  /** 审核槽：列表最上面一项「留空」；null 表示不是审核槽 */
  blank: { on: boolean; onPick: () => void } | null
  /** 步骤数到上限了：空审核槽不能再加审查 */
  full?: boolean
  /** 菜单头：第几步、换执行还是设审核、这一步的标题 */
  heading: { n: number; kind: 'exec' | 'review'; title: string }
  /** 审核菜单里执行这一步的成员（只标出来，也能选） */
  self?: string
  onPick: (memberId: string) => void
}) {
  useI18n()
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const empty = !member
  const pick = (fn: () => void) => {
    setOpen(false)
    fn()
  }
  // 打开时焦点放在当前选中的那一行，↑↓ 在能选的行之间移动
  useLayoutEffect(() => {
    if (!open) return
    const rows = [...(list.current?.querySelectorAll<HTMLButtonElement>('[data-pick-row]') ?? [])]
    ;(rows.find(r => r.getAttribute('aria-checked') === 'true') ?? rows[0])?.focus()
  }, [open])
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const rows = [...(list.current?.querySelectorAll<HTMLButtonElement>('[data-pick-row]') ?? [])]
    const i = rows.indexOf(document.activeElement as HTMLButtonElement)
    const next = rows[(i + (e.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length]
    next?.focus()
  }
  return (
    <>
      <button
        ref={anchor}
        type="button"
        aria-label={label}
        aria-expanded={open}
        data-picking={open ? '' : undefined}
        title={empty && full ? tr('channels.canvas.reviewFull', { max: FLOW_MAX_STEPS }) : label}
        disabled={empty && full}
        onClick={() => setOpen(o => !o)}
        className={cn(
          empty
            ? 'group/empty grid h-[22px] w-[46px] shrink-0 place-items-center rounded-full border border-dashed border-line-strong text-fg-faint enabled:hover:border-accent-line enabled:hover:bg-accent-soft enabled:hover:text-accent-fg'
            : cn(CHIP, 'pr-1 hover:border-line-strong hover:bg-hover hover:text-fg'),
          open && 'border-accent-line text-fg ring-3 ring-accent-soft',
        )}
      >
        {empty ? (
          <Plus
            size={12}
            strokeWidth={2}
            className={cn(
              'group-hover/node:opacity-100 group-hover/empty:opacity-100',
              open ? 'opacity-100' : 'opacity-0',
            )}
          />
        ) : (
          <>
            <MemberAvatar member={member} size={18} />
            <span className="min-w-0 truncate">{member.name}</span>
            {state && <span className={cn('shrink-0 text-label', CHIP_TONE[state.tone])}>{state.text}</span>}
            <ChevronDown
              size={11}
              strokeWidth={1.75}
              className={cn(
                'shrink-0 text-fg-faint group-hover/node:opacity-100',
                open || state ? 'opacity-100' : 'opacity-0',
              )}
            />
          </>
        )}
      </button>
      <Popover
        open={open}
        onClose={() => setOpen(false)}
        anchor={anchor}
        role="menu"
        aria-label={label}
        className="w-72"
      >
        <div ref={list} onKeyDown={onKey} className="flex flex-col">
          <div className="flex min-w-0 flex-col px-2 pt-1.5 pb-1.5">
            <span className="text-meta font-semibold text-fg">
              {tr(heading.kind === 'exec' ? 'channels.canvas.menu.exec' : 'channels.canvas.menu.review', {
                n: heading.n,
              })}
            </span>
            {heading.title && <span className="truncate text-label text-fg-faint">{heading.title}</span>}
          </div>
          <div className="my-1 border-t border-line-subtle" />
          {blank && (
            <>
              <PickRow
                icon={<span className="size-6 shrink-0 rounded-md border-[1.5px] border-dashed border-line-strong" />}
                name={tr('channels.canvas.blank')}
                sub={tr('channels.canvas.blankHint')}
                checked={blank.on}
                onClick={() => pick(() => !blank.on && blank.onPick())}
              />
              <div className="my-1 border-t border-line-subtle" />
            </>
          )}
          {agents.map(a => {
            const isSelf = !!self && a.id === self
            const busy =
              a.kind === 'agent' &&
              a.id !== member?.id &&
              (a.status === 'running' || (state && (a.status === 'waiting' || !!a.queued)))
            return (
              <PickRow
                key={a.id}
                icon={<MemberAvatar member={a} size={24} />}
                name={a.name}
                sub={(a.kind === 'agent' && a.model) || tr('channels.canvas.menu.followModel')}
                checked={a.id === member?.id}
                tag={
                  isSelf
                    ? { text: tr('channels.canvas.menu.self') }
                    : busy
                      ? {
                          text: tr('channels.canvas.menu.busy'),
                          busy: true,
                          title: tr('channels.canvas.menu.busyHint'),
                        }
                      : state && a.kind === 'agent' && a.status === 'idle' && a.id !== member?.id
                        ? { text: tr('channels.status.idle') }
                        : null
                }
                onClick={() => pick(() => a.id !== member?.id && onPick(a.id))}
              />
            )
          })}
          <div className="my-1 border-t border-line-subtle" />
          <span className="px-2 pt-0.5 pb-1 text-label text-fg-faint">{tr('channels.canvas.menu.keys')}</span>
        </div>
      </Popover>
    </>
  )
}

/** 修改步骤交付后软件跑的产出检查：每条命令一个小标签，通过绿、没过红；不花 token */
function CheckRow({ task }: { task: ChannelTask | undefined }) {
  useI18n()
  const checks = task?.checks
  if (!checks) return null
  const cmds = checks.items.flatMap(i => (i.kind === 'command' ? [i] : []))
  return (
    <div className="flex flex-wrap items-center gap-1" title={tr('channels.canvas.checksBy')}>
      <span className="inline-flex items-center gap-1 text-label text-fg-faint">
        <Settings2 size={10} strokeWidth={1.75} />
        {tr('channels.canvas.checks')}
      </span>
      {checks.status === 'running' ? (
        <span className="inline-flex items-center gap-1 rounded-md bg-subtle px-1.5 text-label text-fg-muted">
          <Spinner size={9} />
          {tr('channels.canvas.checksRunning')}
        </span>
      ) : (
        cmds.map((c, i) => (
          <span
            key={i}
            title={c.command}
            className={cn(
              'inline-flex items-center gap-1 rounded-md px-1.5 text-label',
              c.status === 'pass' ? 'bg-success/9 text-success' : 'bg-danger/9 text-danger',
            )}
          >
            {c.status === 'pass' ? <Check size={10} strokeWidth={2.5} /> : <X size={10} strokeWidth={2.5} />}
            {c.label}
          </span>
        ))
      )}
    </div>
  )
}

/** 这一步要交付什么（模板拆的步骤才有） */
function Goal({
  goal,
  deps,
  onOpen,
}: {
  goal: string
  deps: ReturnType<typeof flowDependencies>
  onOpen: (id: string) => void
}) {
  return (
    <p className="line-clamp-2 text-meta leading-relaxed text-fg-body" title={goal}>
      <span className="mr-1 text-fg-faint">{tr('channels.canvas.goal')}</span>
      <StepText text={goal} deps={deps} onOpen={onOpen} />
    </p>
  )
}

/** 进行中写「第几步 · 在做什么」和下一行具体动作；不显示百分比（模型自己也不知道做到几成） */
function NowLine({
  task,
  fallback,
  actOnly,
}: {
  task: ChannelTask | undefined
  fallback: string
  /** 只写下一行具体动作（阶段条已经说了在哪一段） */
  actOnly?: boolean
}) {
  const view = task ? activityView(task, 1) : null
  const cur = view?.lines.at(-1)
  if (actOnly)
    return cur ? (
      <div className="truncate font-mono text-label text-fg-muted" title={cur.full || undefined}>
        {cur.verb}
        {cur.object && ` ${cur.object}`}
      </div>
    ) : null
  const plan = task?.activity?.plan
  const p = task?.progress && task.progress.total > 0 ? task.progress : null
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="flex min-w-0 items-center gap-2 text-meta">
        {p && (
          <span className="shrink-0 rounded bg-active/10 px-1.5 text-label text-active tabular-nums">
            {tr('channels.canvas.stepOf', { n: Math.min(p.done + 1, p.total), total: p.total })}
          </span>
        )}
        <span className="min-w-0 truncate font-medium text-fg" title={plan ?? fallback}>
          {plan ?? (view?.head?.kind === 'say' ? view.head.text : fallback)}
        </span>
      </div>
      {cur && (
        <div className="truncate font-mono text-label text-fg-muted" title={cur.full || undefined}>
          {cur.verb}
          {cur.object && ` ${cur.object}`}
        </div>
      )}
    </div>
  )
}

const ROLE_TONE: Record<'research' | 'brief' | 'change' | 'review', string> = {
  research: 'bg-[color-mix(in_srgb,var(--avatar-purple)_12%,transparent)] text-[var(--avatar-purple)]',
  brief: 'bg-[color-mix(in_srgb,var(--avatar-blue)_12%,transparent)] text-[var(--avatar-blue)]',
  change: 'bg-subtle text-fg-muted',
  review: 'bg-warn/12 text-warn-fg',
}

/** 卡头的小标签：这一步是调研 / 汇总 / 修改 / 审查（模板拆的才有） */
function RoleTag({ step }: { step: FlowStep }) {
  const role = step.kind === 'review' && step.optional ? 'review' : step.role
  if (!role) return null
  return (
    <span
      title={role === 'review' ? tr('channels.canvas.reviewRule') : tr(`channels.canvas.role.${role}Hint`)}
      className={cn('shrink-0 rounded-full px-1.5 text-label font-medium whitespace-nowrap', ROLE_TONE[role])}
    >
      {tr(`channels.canvas.role.${role}`)}
      {role === 'review' && ` · ${tr('channels.canvas.role.optional')}`}
    </span>
  )
}

/** 进行中的阶段条：调查 › 修改 › 验证 › 交付；当前的转圈、走过的打勾，调研 / 汇总划掉修改 */
function PhaseBar({ task, role }: { task: ChannelTask | undefined; role: FlowStep['role'] }) {
  const { seen, now, skip } = stepPhases(task?.activity?.steps ?? [], role)
  return (
    <div className="flex flex-wrap items-center gap-1 text-label" title={tr('channels.canvas.phaseHint')}>
      {STEP_PHASES.map((p, i) => (
        <Fragment key={p}>
          {i > 0 && <span className="text-[10px] text-fg-faint">›</span>}
          <span
            className={cn(
              'inline-flex items-center gap-1 rounded-full px-1.5 whitespace-nowrap',
              skip.includes(p)
                ? 'bg-subtle text-fg-faint line-through opacity-50'
                : p === now
                  ? 'bg-active/12 font-semibold text-active'
                  : seen.has(p)
                    ? 'bg-success/10 text-success'
                    : 'bg-subtle text-fg-faint',
            )}
          >
            {!skip.includes(p) && p === now ? (
              <Spinner size={9} />
            ) : seen.has(p) && !skip.includes(p) ? (
              <Check size={10} strokeWidth={3} />
            ) : null}
            {tr(`channels.canvas.phase.${p}`)}
          </span>
        </Fragment>
      ))}
    </div>
  )
}

/** 审核那一行：在看 / 等开始 / 通过（审核的一句结论）/ 打回（问题） */
function reviewLine(
  r: FlowStep,
  members: Members,
  stepStatus: StepStatusText,
): { text: string; tone: 'ok' | 'warn' | 'bad' } {
  const who = members.get(r.memberId)?.name ?? '?'
  if (r.skipped) return { text: tr('channels.canvas.skippedHint'), tone: 'ok' }
  if (r.status === 'delivered')
    return r.result?.verdict === 'reject'
      ? {
          text: tr('channels.canvas.rv.reject', {
            issues: r.result.issues?.join(tr('channels.composer.nameSep')) || r.result.summary,
          }),
          tone: 'warn',
        }
      : { text: r.result?.summary || tr('channels.canvas.rv.pass'), tone: 'ok' }
  if (r.status === 'failed' || r.status === 'stopped') return { text: stepStatus(r).text, tone: 'bad' }
  if (r.status === 'running' && !stepStatus(r).running) return { text: who + ' · ' + stepStatus(r).text, tone: 'warn' }
  if (r.status === 'running') return { text: tr('channels.canvas.rv.looking', { name: who }), tone: 'warn' }
  if (r.status === 'pending') return { text: tr('channels.canvas.rv.queued', { name: who }), tone: 'warn' }
  return { text: stepStatus(r).text, tone: 'warn' }
}

/** 节点上的用量：有记录才显示，浅灰等宽数字放在行最右，悬停看分项和费用 */
function RowTokens({ usage }: { usage: FlowStep['usage'] }) {
  if (!usage || usage.records <= 0) return null
  const total = usageTotalTokens(usage)
  if (!total) return null
  return (
    <span
      title={usageBreakdownTitle(usage)}
      className="ml-auto shrink-0 font-mono text-meta whitespace-nowrap text-fg-faint tabular-nums"
    >
      {usage.unrecorded > 0 ? '≥ ' : ''}
      {formatTokens(total)}
    </span>
  )
}

function Node({
  node,
  index,
  members,
  task,
  taskOf,
  status,
  stepStatus,
  now,
  edit,
  full,
  onOpen,
  onRemove,
  steps,
  onOpenStep,
  linked,
  readList,
}: {
  node: CanvasNode
  index: number
  members: Members
  task: ChannelTask | undefined
  taskOf: ReadonlyMap<string, ChannelTask>
  status: { text: string; running: boolean }
  /** 审核那一步的状态文字（审核行用） */
  stepStatus: StepStatusText
  now: number
  edit?: CanvasEdit
  /** 步骤数到上限了 */
  full: boolean
  onOpen: () => void
  onRemove: (() => void) | null
  steps: readonly FlowStep[]
  onOpenStep: (id: string) => void
  linked: boolean
  /** 修改步骤：调研交上来的文件（阅读清单）有几个 */
  readList: number
}) {
  useI18n()
  const { step, reviews } = node
  const [handoff, setHandoff] = useState<{ step: FlowStep; to: string } | null>(null)
  const live = node.status === 'running' || node.status === 'reviewing' || node.status === 'asking'
  const done = node.status === 'delivered'
  const elapsed = task ? taskElapsed(task, now) : null
  // 右上角：审核中、出错写状态；进行中 / 完成写用了多久
  const corner =
    node.status === 'queued'
      ? task?.ahead
        ? tr('channels.task.ahead', { count: task.ahead })
        : tr('channels.task.queued')
      : node.status === 'reviewing'
        ? tr('channels.canvas.reviewing')
        : node.status === 'pending' || node.status === 'running' || node.status === 'delivered'
          ? elapsed !== null
            ? durText(elapsed)
            : ''
          : status.text
  const agents = edit?.agents
  const exec = members.get(step.memberId)
  const assignee = (s: FlowStep, state: ChipState) => {
    const person = members.get(s.memberId)
    const card = s.taskId ? taskOf.get(s.taskId) : undefined
    const queued = card?.status === 'queued'
    const number = steps.findIndex(x => x.id === s.id) + 1
    if (s.status === 'running' && (queued || card?.transferTo)) state = { text: stepStatus(s).text, tone: 'muted' }
    if (
      !agents ||
      !edit?.onReassign ||
      !person ||
      !card ||
      card.transferTo ||
      s.status !== 'running' ||
      (!queued && card.status !== 'running')
    )
      return <MemberChip member={person} model={s.settings?.model} state={state} />
    return (
      <MemberPick
        member={person}
        state={state}
        label={tr('channels.canvas.pickExec', { n: number })}
        agents={agents}
        blank={null}
        heading={{ n: number, kind: 'exec', title: s.title }}
        onPick={to => (queued ? edit.onReassign!(s, to, true) : setHandoff({ step: s, to }))}
      />
    )
  }
  // 审查在画布里折叠，但等待的是原计划里的审查步骤，不能拿执行步骤的交付代替。
  const original = steps[index]
  const name = (id: string) => members.get(id)?.name ?? ''
  const waiting = node.status === 'pending' ? flowDependencies(steps, original, name, true) : []
  const deps = flowDependencies(steps, original, name)
  const tone =
    node.status === 'reviewing' || node.status === 'gated' || node.status === 'asking'
      ? 'warn'
      : node.status === 'failed'
        ? 'danger'
        : 'plain'
  return (
    <div
      data-node={step.id}
      data-linked={linked || undefined}
      data-status={node.status}
      data-tone={tone}
      className={cn(
        'group/node flow-node relative z-[1] w-full rounded-xl border text-left transition-[box-shadow,border-color] data-linked:ring-1 data-linked:ring-accent',
        tone === 'warn' ? 'border-warn/55' : tone === 'danger' && 'border-danger/55',
      )}
    >
      <div
        className={cn(
          'relative flex h-[42px] items-center gap-1.5 rounded-t-xl border-b border-line-subtle pr-2 pl-3',
          TONE[node.status],
        )}
      >
        <StatusIcon status={node.status} />
        <StepNumber n={index + 1} status={node.status} />
        <span className="min-w-0 flex-1 truncate text-list font-medium text-fg" title={step.title}>
          {step.title || <span className="text-fg-faint">{tr('channels.flow.stepTitle')}</span>}
        </span>
        <RoleTag step={step} />
        {waiting.length > 0 && !corner && (
          <span
            title={tr('channels.canvas.waitHint', {
              steps: waiting.map(s => s.number).join(tr('channels.composer.nameSep')),
            })}
            className="flex max-w-[45%] shrink-0 items-center overflow-x-auto text-label whitespace-nowrap text-fg-muted"
          >
            {tr('channels.canvas.wait', { steps: '' })}
            {waiting.map(dep => (
              <StepReference key={dep.id} compact step={dep} onOpen={onOpenStep} />
            ))}
          </span>
        )}
        {corner && (
          <span
            className={cn(
              'max-w-24 shrink-0 truncate text-label font-medium tabular-nums',
              node.status === 'failed'
                ? 'text-danger'
                : node.status === 'reviewing' || node.status === 'asking' || node.status === 'gated'
                  ? 'text-warn'
                  : 'text-fg-faint',
            )}
          >
            {corner}
          </span>
        )}
        {onRemove && (
          <IconButton
            icon={Trash2}
            label={tr('channels.canvas.remove', { title: step.title || index + 1 })}
            size={22}
            iconSize={13}
            onClick={onRemove}
            className="hidden group-focus-within/node:inline-flex group-hover/node:inline-flex hover:text-danger"
          />
        )}
        <IconButton
          icon={Search}
          label={tr('channels.canvas.open', { n: index + 1 })}
          size={22}
          iconSize={13}
          onClick={onOpen}
        />
        {/* 进行中：一段光来回流动，只表示在干活；审核中：整条琥珀色呼吸 */}
        {node.status === 'running' && (
          <span aria-hidden className="flow-sweep absolute right-0 -bottom-px left-0 h-0.5" />
        )}
        {(node.status === 'reviewing' || node.status === 'gated') && (
          <span aria-hidden className="absolute right-0 -bottom-px left-0 h-0.5 animate-pulse bg-warn" />
        )}
      </div>
      <div className="flex flex-col gap-2.5 px-3 pt-3 pb-3.5">
        {step.status === 'delivered' && (reviews.length > 0 || step.result?.summary) ? (
          // 执行交付了：一行写交了什么，一行写审核在干嘛 / 结论（不再出现正文「已交付」、角上「审核中」打架）
          <div className="flex flex-col gap-1.5">
            <StageLine
              label={tr('channels.canvas.lb.delivered')}
              tone="ok"
              text={step.result?.summary || status.text}
            />
            {reviews.map(r => (
              <StageLine key={r.id} label={tr('channels.canvas.lb.review')} {...reviewLine(r, members, stepStatus)} />
            ))}
          </div>
        ) : task?.transferTo ? (
          <p className="text-meta text-fg-muted">
            {tr('channels.canvas.transferring')} · {name(task.transferTo)}
          </p>
        ) : node.status === 'running' && step.goal ? (
          // 模板拆的：交付什么 + 阶段条 + 此刻在干的事
          <div className="flex flex-col gap-1.5">
            <Goal goal={step.goal} deps={deps} onOpen={onOpenStep} />
            <PhaseBar task={task} role={step.role} />
            <NowLine task={task} fallback={status.text} actOnly />
          </div>
        ) : node.status === 'running' ? (
          <NowLine task={task} fallback={status.text} />
        ) : node.status === 'failed' || node.status === 'stopped' ? (
          <p className="line-clamp-2 text-meta leading-relaxed text-danger">{status.text}</p>
        ) : step.goal ? (
          <Goal goal={step.goal} deps={deps} onOpen={onOpenStep} />
        ) : waiting.length && step.title ? null : (
          <p className="line-clamp-2 text-meta leading-relaxed text-fg-muted">{status.text}</p>
        )}
        {step.role === 'change' && <CheckRow task={task} />}
        {step.role === 'change' && readList > 0 && (
          <span
            title={tr('channels.canvas.readingHint')}
            className="inline-flex w-fit items-center gap-1 rounded-md border border-line-subtle bg-subtle px-1.5 text-label text-fg-secondary"
          >
            <FileText size={10} strokeWidth={1.75} />
            {tr('channels.canvas.reading', { n: readList })}
          </span>
        )}
        <div className="flex flex-col gap-1.5 border-t border-dashed border-line-subtle pt-2.5">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="w-7 shrink-0 text-label text-fg-faint">{tr('channels.canvas.exec')}</span>
            {agents && edit?.onMember ? (
              <MemberPick
                member={exec}
                label={tr('channels.canvas.pickExec', { n: index + 1 })}
                agents={agents}
                blank={null}
                heading={{ n: index + 1, kind: 'exec', title: step.title }}
                onPick={id => edit.onMember!(step.id, id)}
              />
            ) : (
              <>
                {assignee(step, execState(step))}
                <RowTokens usage={step.usage} />
              </>
            )}
          </div>
          {agents && edit?.onReviewer ? (
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              <span className="w-7 shrink-0 text-label text-fg-faint">{tr('channels.canvas.reviewer')}</span>
              {reviews.map(r => (
                <MemberPick
                  key={r.id}
                  member={members.get(r.memberId)}
                  label={tr('channels.canvas.pickReviewer', { n: index + 1 })}
                  agents={agents}
                  blank={{ on: false, onPick: () => edit.onReviewer!(step.id, r.id, null) }}
                  heading={{ n: index + 1, kind: 'review', title: step.title }}
                  self={step.memberId}
                  onPick={id => edit.onReviewer!(step.id, r.id, id)}
                />
              ))}
              {/* 同一步可以有几个审核人：后面一直留一个空位再加 */}
              <MemberPick
                member={undefined}
                label={tr('channels.canvas.pickReviewer', { n: index + 1 })}
                agents={agents}
                blank={reviews.length ? null : { on: true, onPick: () => {} }}
                full={full}
                heading={{ n: index + 1, kind: 'review', title: step.title }}
                self={step.memberId}
                onPick={id => edit.onReviewer!(step.id, null, id)}
              />
            </div>
          ) : reviews.length ? (
            reviews.map((r, ri) => (
              <div key={r.id} className="flex min-w-0 items-center gap-1.5">
                <span className="w-7 shrink-0 text-label text-fg-faint">
                  {ri === 0 ? tr('channels.canvas.reviewer') : ''}
                </span>
                {assignee(r, reviewState(step, r))}
                <RowTokens usage={r.usage} />
              </div>
            ))
          ) : (
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="w-7 shrink-0 text-label text-fg-faint">{tr('channels.canvas.reviewer')}</span>
              {/* 审核留空：一个空的虚线槽位，没有人审核，做完直接交付 */}
              <span
                role="img"
                aria-label={tr('channels.canvas.noReviewHint')}
                title={tr('channels.canvas.noReviewHint')}
                className="inline-block h-[22px] w-[46px] rounded-full border border-dashed border-line-strong"
              />
            </div>
          )}
        </div>
      </div>
      <Port side="in" live={live} on={done} />
      <Port side="out" on={done} />
      {handoff && edit?.onReassign && (
        <ConfirmDialog
          busy={false}
          title={tr('channels.canvas.transferTitle', { title: handoff.step.title, name: name(handoff.to) })}
          description={tr('channels.canvas.transferHint', { name: name(handoff.step.memberId) })}
          confirmLabel={tr('channels.canvas.transferConfirm')}
          cancelLabel={tr('channels.canvas.cancel')}
          onCancel={() => setHandoff(null)}
          onConfirm={() => {
            setHandoff(null)
            edit.onReassign?.(handoff.step, handoff.to, false)
          }}
        />
      )}
    </div>
  )
}

/** 删一步：末端的直接删；有下游依赖它（或会一起删掉审它的步骤）先说清楚会怎么改接 */
export function useRemoveStep(
  steps: readonly FlowStep[],
  onRemove: (stepId: string) => void,
): { ask: (stepId: string) => void; dialog: ReactNode } {
  const [asking, setAsking] = useState<string | null>(null)
  const title = (id: string) => {
    const i = steps.findIndex(s => s.id === id)
    return i < 0 ? '?' : `${i + 1} ${steps[i].title}`
  }
  const ask = (id: string) => {
    const plan = removePlan(steps, id)
    if (!plan.rewire.length && plan.removed.length === 1) onRemove(id)
    else setAsking(id)
  }
  const plan = asking ? removePlan(steps, asking) : null
  const dialog = asking && plan && (
    <ConfirmDialog
      danger
      busy={false}
      title={tr('channels.canvas.removeTitle', { title: title(asking) })}
      confirmLabel={tr('channels.canvas.removeConfirm')}
      cancelLabel={tr('channels.canvas.cancel')}
      description={
        <div className="flex flex-col gap-2">
          {plan.rewire.length > 0 && <p>{tr('channels.canvas.removeDown', { n: plan.rewire.length })}</p>}
          {plan.rewire.length > 0 && (
            <ul className="flex flex-col gap-1.5">
              {plan.rewire.map(r => (
                <li key={r.id} className="rounded-md border border-line-subtle bg-app px-2.5 py-1.5">
                  <div className="font-medium text-fg">{title(r.id)}</div>
                  <div className="text-meta">
                    <span className="text-danger">{tr('channels.canvas.removeLost', { title: title(asking) })}</span>
                    <span className="text-fg-faint">
                      {' · '}
                      {r.added.length
                        ? tr('channels.canvas.removeTo', {
                            steps: r.added.map(title).join(tr('channels.composer.nameSep')),
                          })
                        : r.deps.length
                          ? tr('channels.canvas.removeKeep', {
                              steps: r.deps.map(title).join(tr('channels.composer.nameSep')),
                            })
                          : tr('channels.canvas.removeToRequest')}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          )}
          {plan.removed.length > 1 && (
            <p className="text-meta">
              {tr('channels.canvas.removeReviews', {
                steps: plan.removed.slice(1).map(title).join(tr('channels.composer.nameSep')),
              })}
            </p>
          )}
        </div>
      }
      onConfirm={() => {
        setAsking(null)
        onRemove(asking)
      }}
      onCancel={() => setAsking(null)}
    />
  )
  return { ask, dialog }
}

/** 画布和步骤摘要分层打开，键盘操作留在当前一层。 */
function flowDialogKey(event: KeyboardEvent<HTMLElement>, close: () => void) {
  if (event.defaultPrevented || event.nativeEvent.isComposing) return
  if (event.target instanceof Element && !event.currentTarget.contains(event.target)) return
  if (event.key === 'Escape') {
    event.preventDefault()
    close()
  } else if (event.key === 'Tab') {
    const items = [
      ...event.currentTarget.querySelectorAll<HTMLElement>(
        'button:enabled, input:enabled, textarea:enabled, select:enabled, summary, [tabindex="0"]',
      ),
    ].filter(item => item.getClientRects().length)
    const first = items[0]
    const last = items.at(-1)
    if (document.activeElement === (event.shiftKey ? first : last) || document.activeElement === event.currentTarget) {
      event.preventDefault()
      ;(event.shiftKey ? last : first)?.focus()
    }
  }
}

/** 弹窗承载整张流程卡，卡头、画布和卡底与任务页共用。 */
export function FlowCanvasDialog({ children, onDismiss }: { children: ReactNode; onDismiss: () => void }) {
  useI18n()
  useRestoreFocus(true)
  const dialog = useRef<HTMLElement>(null)
  useEffect(() => {
    const el = dialog.current
    if (!el) return
    // 审批框收起、运行状态更新时，原来聚焦的控件可能被移除。焦点留在画布，Esc 才能继续关闭它。
    const keepFocus = (event: FocusEvent) => {
      if (event.relatedTarget) return
      queueMicrotask(() => {
        if (el.isConnected && document.activeElement === document.body) el.focus({ preventScroll: true })
      })
    }
    el.addEventListener('focusout', keepFocus)
    return () => el.removeEventListener('focusout', keepFocus)
  }, [])
  return createPortal(
    <div
      className="no-drag fixed inset-0 z-[60] flex items-center justify-center bg-scrim px-6 pb-6 pt-14"
      onMouseDown={e => {
        if (e.target === e.currentTarget) onDismiss()
      }}
    >
      <section
        ref={dialog}
        tabIndex={-1}
        onKeyDown={e => flowDialogKey(e, onDismiss)}
        role="dialog"
        aria-modal="true"
        aria-label={tr('channels.canvas.label')}
        className="fade-in flex max-h-full w-full max-w-[1600px] flex-col rounded-xl text-fg shadow-popover outline-none"
      >
        {children}
      </section>
    </div>,
    document.body,
  )
}

/**
 * 流程画布（点阵底）：步骤按依赖分阶段排成列，同列并行，依赖画成连线。草稿时能在卡片上换人、设审核、删一步。
 * 位置固定、不能拖：连线只在状态变化、尺寸变化时按端口位置重算一次
 */
export function FlowCanvas({
  flow,
  members,
  taskOf,
  now,
  stepStatus,
  edit,
  onOpenSession,
  onLeave,
}: {
  flow: ChannelFlow
  members: Members
  taskOf: ReadonlyMap<string, ChannelTask>
  /** 流程卡每秒刷新的当前时间（算耗时） */
  now: number
  stepStatus: StepStatusText
  edit?: CanvasEdit
  /** 摘要卡上「进入对话」：打开这一步（或审它的那一步）的会话 */
  onOpenSession?: (sessionId: string) => void
  /** 从步骤摘要跳到会话或任务时，收起外层画布。 */
  onLeave?: () => void
}) {
  useI18n()
  const nodes = canvasNodes(flow, taskOf)
  const stages = canvasStages(nodes)
  const done = flow.status === 'done'
  const wires = canvasWires(nodes, done)
  const gaps = columnGaps(stages, wires)
  const box = useRef<HTMLDivElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const [paths, setPaths] = useState<{ d: string; state: WireState; from: string; to: string }[]>([])
  const [open, setOpen] = useState<string | null>(null)
  // 悬停一张卡：只亮它的上下游连线
  const [hover, setHover] = useState<string | null>(null)
  const removing = useRemoveStep(flow.steps, id => edit?.onRemove?.(id))
  const sig =
    wires.map(w => `${w.from}>${w.to}:${w.state}`).join('|') +
    nodes.map(n => n.status + n.reviews.length).join('') +
    gaps.join(',')

  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const draw = () => {
      const base = el.getBoundingClientRect()
      const port = (id: string, side: 'in' | 'out'): [number, number] | null => {
        const p = el.querySelector(`[data-node="${CSS.escape(id)}"] > [data-port="${side}"]`)?.getBoundingClientRect()
        return p ? [p.left + p.width / 2 - base.left, p.top + p.height / 2 - base.top] : null
      }
      setPaths(
        // 进行中、出错的线后画，交叉时压在最上面
        [...wires].sort(byWireZ).flatMap(w => {
          const a = port(w.from, 'out')
          const b = port(w.to, 'in')
          if (!a || !b) return []
          // 控制点取水平距离的一半：出端口先水平走一段再拐，两端都和端口垂直
          const dx = (b[0] - a[0]) / 2
          return [
            {
              d: `M${a[0]},${a[1]} C${a[0] + dx},${a[1]} ${b[0] - dx},${b[1]} ${b[0]},${b[1]}`,
              state: w.state,
              from: w.from,
              to: w.to,
            },
          ]
        }),
      )
    }
    draw()
    const ro = new ResizeObserver(draw)
    ro.observe(el)
    return () => ro.disconnect()
    // 状态、连线变了才重画（sig 已经包含了这些）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig])

  // 鼠标在画布上：竖着滚的滚轮改成左右滚；滚到头了交还给外面的对话（不然出不去）。
  // React 的 onWheel 是 passive 的，拦不住默认滚动，要自己挂
  useEffect(() => {
    const el = scroller.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return
      if (el.scrollHeight > el.clientHeight && !e.shiftKey) return
      const max = el.scrollWidth - el.clientWidth
      if (max <= 0) return
      const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * el.clientWidth : e.deltaY
      if ((dy < 0 && el.scrollLeft <= 0) || (dy > 0 && el.scrollLeft >= max - 1)) return
      e.preventDefault()
      el.scrollLeft += dy
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  const index = new Map(flow.steps.map((s, i) => [s.id, i]))
  const nodeOf = (id: string) => nodes.find(n => n.step.id === id || n.reviews.some(r => r.id === id))
  const selected = flow.steps.find(s => s.id === open)
  const opened = selected && nodeOf(selected.id)
  // 摘要里连续跳转时保留最初的画布入口，关闭后仍能按 Esc 退出画布。
  useRestoreFocus(!!opened)
  const trackNode = ({ target }: { target: EventTarget }) => {
    const el = target instanceof Element ? target.closest<HTMLElement>('[data-step-ref],[data-node]') : null
    const id = el?.dataset.stepRef ?? el?.dataset.node
    setHover(id ? (nodeOf(id)?.step.id ?? null) : null)
  }
  const full = flow.steps.length >= FLOW_MAX_STEPS
  const canvas = (
    <div
      aria-label={tr('channels.canvas.label')}
      ref={scroller}
      className={cn('flow-canvas -mx-3 py-8', onLeave ? 'min-h-40 overflow-auto px-6' : 'overflow-x-auto px-3')}
      onMouseOver={trackNode}
      onFocus={trackNode}
      onBlur={() => setHover(null)}
      onMouseLeave={() => setHover(null)}
    >
      <div ref={box} className="relative flex items-center justify-center-safe">
        <svg
          aria-hidden
          data-hl={hover ? '' : undefined}
          className="flow-wires pointer-events-none absolute inset-0 size-full overflow-visible"
        >
          {paths.map((p, i) => (
            <path
              key={i}
              d={p.d}
              data-on={hover && (p.from === hover || p.to === hover) ? '' : undefined}
              className={cn('fill-none [stroke-width:1.5] transition-opacity', WIRE[p.state])}
            />
          ))}
        </svg>
        <Terminal id={IN} done />
        {stages.map((col, i) => (
          <div
            key={i}
            className={cn(
              'flex flex-col gap-[22px]',
              // 按模板拆的：步骤卡固定 330px，多了就横着滚，不压窄
              flow.template ? 'w-[330px] shrink-0' : 'min-w-[240px] flex-[0_1_340px]',
            )}
            style={{ marginLeft: gaps[i] }}
          >
            {col.map(n => (
              <Node
                key={n.step.id}
                node={n}
                index={index.get(n.step.id) ?? 0}
                members={members}
                task={n.step.taskId ? taskOf.get(n.step.taskId) : undefined}
                taskOf={taskOf}
                status={stepStatus(flow.steps[index.get(n.step.id)!])}
                stepStatus={stepStatus}
                now={now}
                edit={edit}
                full={full}
                onOpen={() => setOpen(n.step.id)}
                onRemove={edit?.onRemove && edit.removable?.(n) ? () => removing.ask(n.step.id) : null}
                steps={flow.steps}
                linked={hover === n.step.id}
                onOpenStep={setOpen}
                readList={
                  n.step.role === 'change'
                    ? new Set(
                        flow.steps
                          .filter(s => s.role === 'research' || s.role === 'brief')
                          .flatMap(s => s.result?.files ?? []),
                      ).size
                    : 0
                }
              />
            ))}
          </div>
        ))}
        <div className="shrink-0" style={{ marginLeft: gaps[stages.length] }}>
          {flow.template ? (
            <DeliverCard flow={flow} taskOf={taskOf} members={members} done={done} />
          ) : (
            <Terminal id={OUT} done={done} />
          )}
        </div>
      </div>
    </div>
  )
  return (
    <>
      {canvas}
      {removing.dialog}
      {opened && selected && (
        <StepSummary
          key={selected.id}
          node={opened}
          step={selected}
          stage={stages.findIndex(col => col.includes(opened))}
          stages={stages.length}
          stepIndex={index}
          steps={flow.steps}
          onOpenStep={setOpen}
          members={members}
          taskOf={taskOf}
          now={now}
          status={stepStatus(selected)}
          onOpenSession={onOpenSession}
          onLeave={onLeave}
          onClose={() => setOpen(null)}
        />
      )}
    </>
  )
}

function Section({ title, extra, children }: { title: string; extra?: ReactNode; children: ReactNode }) {
  return (
    <section className="border-b border-line-subtle py-3.5">
      <h5 className="mb-2 flex items-center gap-1.5 text-meta font-medium text-fg-muted">
        {title}
        {extra && <span className="ml-auto font-normal text-fg-faint">{extra}</span>}
      </h5>
      {children}
    </section>
  )
}

function Person({
  member,
  role,
  model,
  onEnter,
}: {
  member: ChannelMember | undefined
  role: string
  model?: string | null
  /** 进入这个人这一步的会话；还没开始（没有会话）时不显示 */
  onEnter?: (() => void) | null
}) {
  const engineModel = member?.kind === 'agent' ? member.model : null
  return (
    <div className="flex items-center gap-2.5">
      <MemberAvatar member={member} size={24} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-list font-medium text-fg">{member?.name ?? '?'}</div>
        <div className="truncate text-meta text-fg-muted">
          {role} · {model || engineModel || tr('channels.canvas.followModel')}
        </div>
      </div>
      {onEnter && (
        <button
          type="button"
          onClick={onEnter}
          className="press inline-flex h-6 shrink-0 items-center gap-0.5 rounded-md px-2 text-meta text-fg-secondary hover:bg-hover hover:text-fg"
        >
          {tr('channels.canvas.enter')}
          <ChevronRight size={13} strokeWidth={1.75} />
        </button>
      )}
    </div>
  )
}

/** 步骤摘要卡：只读这一步已经有的数据（状态、交付、审查结论、用量），不调用模型 */
function StepSummary({
  node,
  step,
  stage,
  stages,
  stepIndex,
  steps,
  onOpenStep,
  members,
  taskOf,
  now,
  status,
  onOpenSession,
  onLeave,
  onClose,
}: {
  node: CanvasNode
  step: FlowStep
  stage: number
  stages: number
  stepIndex: ReadonlyMap<string, number>
  steps: readonly FlowStep[]
  onOpenStep: (id: string) => void
  members: Members
  taskOf: ReadonlyMap<string, ChannelTask>
  now: number
  status: ReturnType<StepStatusText>
  onOpenSession?: (sessionId: string) => void
  onLeave?: () => void
  onClose: () => void
}) {
  useI18n()
  const { reviews } = node
  const task = step.taskId ? taskOf.get(step.taskId) : undefined
  const state = step.id === node.step.id ? node.status : task?.status === 'queued' ? 'queued' : step.status
  const [showChanges, setShowChanges] = useState(false)
  const canShowChanges = !!(task?.copy && task.sessionId && !task.copyRemoved)
  const view = task ? activityView(task) : null
  const { up, down } = neighbours(steps, step)
  const result = step.result
  const verdicts = reviews.flatMap(r => (r.result ? [{ r, res: r.result }] : []))
  const usage = usageText(step.usage)
  // 耗时 · 轮次 · 打回次数（和原来步骤列表那一行一样）
  const stats = stepStats(step, task, now)
  const progress = task?.progress && task.progress.total > 0 ? task.progress : null
  const jump = (taskId: string | null) => taskId && task && void channelActions.focusMessage(task.channelId, taskId)
  // 执行、每个审核各一个子对话：有会话才能进去
  const enter = (s: FlowStep): (() => void) | null => {
    const sessionId = s.taskId ? taskOf.get(s.taskId)?.sessionId : null
    return sessionId && onOpenSession
      ? () => {
          onClose()
          onLeave?.()
          onOpenSession(sessionId)
        }
      : null
  }
  const people = [
    { s: node.step, role: tr('channels.canvas.exec') },
    ...reviews.map(r => ({ s: r, role: tr('channels.canvas.reviewer') })),
  ]
  const entries = people.flatMap(p => {
    const go = enter(p.s)
    return go ? [{ ...p, go }] : []
  })
  return createPortal(
    <>
      <div
        className="fixed inset-0 z-[70] bg-scrim"
        onMouseDown={e => {
          if (e.target === e.currentTarget) onClose()
        }}
        onKeyDown={e => flowDialogKey(e, onClose)}
      >
        <aside
          role="dialog"
          aria-modal="true"
          aria-label={tr('channels.canvas.summary')}
          // 从窗口标题栏（48px）下面开始：关闭按钮不和窗口的最小化、关闭挨在一起
          className="pop-in no-drag absolute top-[56px] right-3 bottom-3 flex w-[480px] max-w-[calc(100vw-24px)] flex-col rounded-xl border border-line-card bg-popover text-fg shadow-popover"
        >
          <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line-subtle pr-2 pl-4">
            <StepNumber n={stepIndex.get(step.id)! + 1} status={state} />
            <h3 className="min-w-0 flex-1 truncate text-ui font-semibold">{step.title}</h3>
            <IconButton
              icon={X}
              label={tr('channels.canvas.close')}
              size={28}
              iconSize={15}
              onClick={onClose}
              autoFocus
            />
          </header>
          <div className="selectable min-h-0 flex-1 overflow-y-auto px-4 pt-3 pb-4">
            <div className="rounded-xl border border-line-subtle bg-app px-3 py-2.5">
              <div className="flex items-center gap-2 text-list">
                <StatusIcon status={state} />
                <b className="min-w-0 font-semibold">
                  {status.waiting?.length ? (
                    <StepWait deps={status.waiting} text={tr('channels.canvas.waitStart')} onOpen={onOpenStep} />
                  ) : state === 'reviewing' ? (
                    tr('channels.canvas.reviewing')
                  ) : (
                    status.text
                  )}
                </b>
                <span className="text-fg-faint">{tr('channels.canvas.stageOf', { n: stage + 1, total: stages })}</span>
                <span className="flex-1" />
                {progress && (
                  <span className="text-meta text-fg-muted tabular-nums">
                    {tr('channels.task.progress', { done: progress.done, total: progress.total })}
                  </span>
                )}
              </div>
              {/* 不确定进度：进行中一段光来回流动，审核中呼吸，完成整条绿 */}
              <div className="relative mt-2 h-[3px] overflow-hidden rounded-full bg-selected">
                <span
                  aria-hidden
                  className={cn(
                    'absolute inset-0',
                    state === 'running'
                      ? 'flow-sweep'
                      : state === 'reviewing' || state === 'gated' || state === 'asking'
                        ? 'animate-pulse bg-warn'
                        : state === 'failed'
                          ? 'bg-danger'
                          : state === 'delivered'
                            ? 'bg-success'
                            : '',
                  )}
                />
              </div>
              {view && <ActivityLines view={view} className="mt-2" />}
              {entries.length > 0 && (
                <div className="mt-2.5 flex flex-wrap gap-1.5">
                  {entries.map(({ s, role, go }) => (
                    <button
                      key={s.id}
                      type="button"
                      onClick={go}
                      className="press inline-flex h-7 items-center gap-1.5 rounded-md border border-line-strong bg-surface pr-1.5 pl-1.5 text-meta text-fg shadow-sm hover:border-fg-faint"
                    >
                      <MemberAvatar member={members.get(s.memberId)} size={16} />
                      {role} · {members.get(s.memberId)?.name ?? '?'}
                      <ChevronRight size={13} strokeWidth={1.75} className="text-fg-faint" />
                    </button>
                  ))}
                </div>
              )}
            </div>

            <Section title={tr('channels.canvas.task')}>
              <p className="text-list leading-relaxed text-fg-body">{step.title}</p>
              {step.goal && step.goal !== step.title && (
                <p className="mt-1 text-list leading-[1.9] whitespace-pre-wrap text-fg-secondary">
                  <StepText
                    text={step.goal}
                    deps={flowDependencies(steps, step, id => members.get(id)?.name ?? '')}
                    onOpen={onOpenStep}
                  />
                </p>
              )}
            </Section>

            <Section title={tr('channels.canvas.result')}>
              {result ? (
                <div className="flex flex-col gap-2">
                  <p className="text-list leading-relaxed text-fg-body">{result.summary}</p>
                  {!!result.open?.length && (
                    <div>
                      <div className="mb-1 text-meta text-warn">{tr('channels.canvas.open.items')}</div>
                      <ul className="flex list-disc flex-col gap-0.5 pl-5 text-meta text-fg-secondary">
                        {result.open.map((o, i) => (
                          <li key={i}>{o}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {!!result.files.length && (
                    <details className="text-meta text-fg-muted">
                      <summary className="cursor-pointer select-none">
                        {tr('channels.canvas.files', { n: result.files.length })}
                      </summary>
                      <ul className="mt-1 flex flex-col gap-0.5 pl-1 font-mono text-fg-secondary">
                        {result.files.map(f => (
                          <li key={f} className="truncate" title={f}>
                            {f}
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                </div>
              ) : (
                <p className="text-meta text-fg-faint">{tr('channels.canvas.notYet')}</p>
              )}
            </Section>

            {verdicts.some(v => v.res.issues?.length) && (
              <Section title={tr('channels.canvas.issues')}>
                {verdicts.map(({ r, res }) =>
                  res.issues?.length ? (
                    <div key={r.id} className="mb-2 last:mb-0">
                      <div className="mb-1 text-meta text-fg-muted">{members.get(r.memberId)?.name ?? '?'}</div>
                      <ul className="flex list-disc flex-col gap-0.5 pl-5 text-meta text-fg-secondary">
                        {res.issues.map((x, i) => (
                          <li key={i}>{x}</li>
                        ))}
                      </ul>
                    </div>
                  ) : null,
                )}
              </Section>
            )}

            <Section title={tr('channels.canvas.people')}>
              <div className="flex flex-col gap-2.5">
                {people.map(({ s, role }) => (
                  <Person
                    key={s.id}
                    member={members.get(s.memberId)}
                    role={role}
                    model={s.settings?.model}
                    onEnter={enter(s)}
                  />
                ))}
                {!reviews.length && (
                  <div className="flex items-center gap-2.5 text-meta text-fg-faint">
                    <span className="size-6 shrink-0 rounded-md border-[1.5px] border-dashed border-line-strong" />
                    {tr('channels.canvas.noReviewHint')}
                  </div>
                )}
              </div>
            </Section>

            <Section title={tr('channels.canvas.deps')}>
              <div className="grid grid-cols-[max-content_minmax(0,1fr)] items-start gap-x-2 gap-y-2.5 text-meta">
                {(['up', 'down'] as const).map(dir => {
                  const list = dir === 'up' ? up : down
                  return (
                    <div key={dir} className="contents">
                      <span className="whitespace-nowrap pt-1 text-fg-faint">{tr(`channels.canvas.${dir}`)}</span>
                      {list.length ? (
                        <ul className="flex min-w-0 flex-col gap-1.5">
                          {list.map(s => (
                            <li key={s.id}>
                              <button
                                type="button"
                                title={s.title}
                                onClick={() => onOpenStep(s.id)}
                                className="flex w-full min-w-0 items-start gap-2 rounded-md border border-line-subtle bg-app px-2 py-1.5 text-left text-fg-secondary hover:bg-hover"
                              >
                                <StepNumber n={stepIndex.get(s.id)! + 1} status={s.status} />
                                <span className="line-clamp-2 min-w-0 break-words">{s.title}</span>
                              </button>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <span className="pt-1 text-fg-faint">
                          {tr(dir === 'up' ? 'channels.canvas.fromRequest' : 'channels.canvas.toDelivery')}
                        </span>
                      )}
                    </div>
                  )
                })}
              </div>
            </Section>

            {(stats || usage) && (
              <Section title={tr('channels.canvas.usage')}>
                <p className="text-meta text-fg-secondary" title={usage?.title || undefined}>
                  {[stats, usage?.text].filter(Boolean).join(' · ')}
                </p>
              </Section>
            )}

            {(step.taskId || canShowChanges) && (
              <div className="mt-3 flex flex-wrap items-center gap-2">
                {step.taskId && (
                  <button
                    type="button"
                    onClick={() => {
                      jump(step.taskId)
                      onClose()
                      onLeave?.()
                    }}
                    className="press inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-meta text-accent-fg hover:bg-hover"
                  >
                    <Inbox size={13} strokeWidth={1.75} />
                    {tr('channels.canvas.jump')}
                    <ChevronRight size={13} strokeWidth={1.75} />
                  </button>
                )}
                {canShowChanges && (
                  <button
                    type="button"
                    onClick={() => setShowChanges(true)}
                    className="press inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-meta text-accent-fg hover:bg-hover"
                  >
                    <FileText size={13} strokeWidth={1.75} />
                    {tr('channels.land.changes')}
                    <ChevronRight size={13} strokeWidth={1.75} />
                  </button>
                )}
              </div>
            )}
          </div>
        </aside>
      </div>
      {showChanges && canShowChanges && task?.copy && task.sessionId && (
        <TaskChanges sessionId={task.sessionId} base={task.copy.baseCommit} onClose={() => setShowChanges(false)} />
      )}
    </>,
    document.body,
  )
}
