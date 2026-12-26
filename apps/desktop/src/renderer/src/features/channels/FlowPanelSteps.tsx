import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowUpRight, ChevronRight, Workflow } from 'lucide-react'
import { tr } from '@/i18n/core'
import { useI18n } from '@/i18n/I18nProvider'
import { cn } from '@/ui'
import type { ChannelMember, ChannelTask } from '@/data/types'
import type { ChannelFlow, FlowStep } from '../../../../shared/types/channels'
import { ActivityLines } from './ActivityLines'
import { MemberAvatar } from './ChannelMessage'
import type { StepStatusText } from './FlowCanvas'
import { phaseOf } from './flowCanvasModel'
import { activityView } from './taskActivity'
import { flowDependencies } from '../../../../shared/channels/flowEdit'
import { StepNamesToggle, StepNumber, StepText, StepWait, useStepHighlight } from './StepReferences'

/** 保留原始步骤编号（包含审核），让等待条件能直接对应到列表中的步骤。 */
export function FlowPanelSteps({
  flow,
  delivered,
  members,
  taskOf,
  stepStatus,
  stepRequest,
  onOpenStep,
  decisions,
  onOpenSession,
  onShowCanvas,
}: {
  flow: ChannelFlow
  delivered: number
  members: ReadonlyMap<string, ChannelMember>
  taskOf: ReadonlyMap<string, ChannelTask>
  stepStatus: StepStatusText
  stepRequest?: { stepId?: string }
  onOpenStep: (id: string) => void
  decisions: false | ReactNode[]
  onOpenSession?: (sessionId: string) => void
  onShowCanvas: () => void
}) {
  useI18n()
  const { linked, events } = useStepHighlight()
  return (
    <section aria-label={tr('channels.work.steps')} className="mb-3 border-t border-fg/8 pt-3">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h4 className="text-ui font-semibold text-fg">{tr('channels.work.steps')}</h4>
        <span className="text-meta text-fg-muted tabular-nums">
          {delivered} / {flow.steps.length}
        </span>
        <span className="ml-auto">
          <StepNamesToggle />
        </span>
        <button
          type="button"
          aria-haspopup="dialog"
          onClick={onShowCanvas}
          className="press inline-flex items-center gap-1.5 rounded-md px-1.5 py-1 text-meta text-accent-fg hover:bg-accent-soft"
        >
          <Workflow size={14} />
          {tr('channels.canvas.label')}
          <ArrowUpRight size={13} />
        </button>
      </div>
      <ol className="flex flex-col gap-1" {...events}>
        {flow.steps.map((step, i) => (
          <PanelStep
            key={step.id}
            step={step}
            number={i + 1}
            member={members.get(step.memberId)}
            task={step.taskId ? taskOf.get(step.taskId) : undefined}
            status={stepStatus(step)}
            deps={flowDependencies(flow.steps, step, id => members.get(id)?.name ?? '')}
            selected={stepRequest?.stepId === step.id ? stepRequest : undefined}
            linked={linked}
            onOpenStep={onOpenStep}
            onOpenSession={onOpenSession}
          >
            {decisions && decisions[i]}
          </PanelStep>
        ))}
      </ol>
    </section>
  )
}

function PanelStep({
  step,
  number,
  member,
  task,
  status,
  deps,
  selected,
  linked,
  onOpenStep,
  onOpenSession,
  children,
}: {
  step: FlowStep
  number: number
  member?: ChannelMember
  task?: ChannelTask
  status: ReturnType<StepStatusText>
  deps: ReturnType<typeof flowDependencies>
  selected?: { stepId?: string }
  linked: string | null
  onOpenStep: (id: string) => void
  onOpenSession?: (sessionId: string) => void
  children: ReactNode
}) {
  const [expanded, setExpanded] = useState<boolean>()
  const rowRef = useRef<HTMLLIElement>(null)
  useLayoutEffect(() => {
    if (!selected) return
    setExpanded(true)
    const el = rowRef.current
    const frame = requestAnimationFrame(() => {
      el?.focus({ preventScroll: true })
      el?.scrollIntoView({ block: 'nearest' })
    })
    return () => cancelAnimationFrame(frame)
  }, [selected])
  const active = step.status === 'running'
  const attention = step.status === 'gated' || step.status === 'asking'
  const failed = step.status === 'failed'
  const done = step.status === 'delivered'
  const view = task && (active || failed) ? activityView(task, 1) : null
  const result = step.result?.headline || step.result?.summary
  const session = task?.sessionId
  const content = step.result?.summary || result || step.goal
  const more = !!(view || content || (session && onOpenSession))
  const open = more && (expanded ?? (active || attention || failed))
  const current = active && task?.activity?.steps.findLast(s => s.running)
  const waiting = status.waiting
  let label = waiting?.length ? tr('channels.canvas.st.waiting') : status.text
  if (step.skipped) label = tr('channels.canvas.skipped')
  else if (active && task?.transferTo) label = tr('channels.canvas.transferring')
  else if (active && task?.disconnected) label = tr('channels.task.disconnected')
  else if (active && task?.status === 'queued') label = tr('channels.task.queued')
  else if (current) label = tr(`channels.work.${phaseOf(current)}`)
  const heading = (
    <>
      <StepNumber n={number} status={active && task?.status === 'queued' ? 'queued' : step.status} />
      <span className="flex min-w-0 flex-1 flex-col gap-1.5">
        <span className="text-ui font-medium text-fg">{step.title || tr('channels.flow.stepTitle')}</span>
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-meta text-fg-muted">
          <span className="inline-flex min-w-0 max-w-full items-center gap-1.5">
            <MemberAvatar member={member} size={16} />
            <span className="truncate" title={member?.name}>
              {member?.name ?? '?'}
            </span>
          </span>
          <span
            className={cn(
              'inline-flex items-center gap-2 before:h-2.5 before:w-px before:shrink-0 before:bg-line-strong',
              active ? 'text-accent-fg' : attention ? 'text-warn-fg' : failed ? 'text-danger' : done && 'text-success',
            )}
          >
            {label}
          </span>
        </span>
        {!open && result && <span className="line-clamp-2 text-meta text-fg-secondary">{result}</span>}
      </span>
      {more && <ChevronRight size={14} className={cn('mt-1 shrink-0 text-fg-muted', open && 'rotate-90')} />}
    </>
  )
  const row = 'flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2.5 text-left'
  return (
    <li
      tabIndex={-1}
      ref={rowRef}
      data-flow-step={step.id}
      data-linked={linked === step.id || undefined}
      className={cn(
        'min-w-0 rounded-lg data-linked:ring-1 data-linked:ring-accent',
        selected && 'ring-1 ring-accent-line',
        active ? 'bg-accent-soft/60' : attention ? 'bg-warn/6' : failed ? 'bg-danger/5' : open && 'bg-subtle/60',
      )}
    >
      {more ? (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setExpanded(!open)}
          className={cn(row, 'hover:bg-hover')}
        >
          {heading}
        </button>
      ) : (
        <div className={row}>{heading}</div>
      )}
      {!!waiting?.length && (
        <div className="pr-3 pb-2 pl-10 text-meta leading-[2.2] text-fg-secondary">
          <StepWait deps={waiting} text={tr('channels.canvas.waitStart')} onOpen={onOpenStep} linked={linked} />
        </div>
      )}
      {open && (
        <div className="flex flex-col gap-2 pr-3 pb-3 pl-10 text-meta text-fg-secondary">
          {content && (
            <p className="selectable leading-[1.9] whitespace-pre-wrap">
              {result ? content : <StepText text={content} deps={deps} onOpen={onOpenStep} linked={linked} />}
            </p>
          )}
          {(view || (session && onOpenSession)) && (
            <div className="flex flex-wrap items-end gap-x-2 gap-y-1">
              {view && <ActivityLines view={view} className="flex-1 basis-32" />}
              {session && onOpenSession && (
                <button
                  type="button"
                  className="inline-flex items-center gap-1 leading-5 text-accent-fg hover:underline"
                  onClick={() => onOpenSession(session)}
                >
                  {tr('channels.canvas.enter')}
                  <ArrowUpRight size={13} />
                </button>
              )}
            </div>
          )}
        </div>
      )}
      {children}
    </li>
  )
}
