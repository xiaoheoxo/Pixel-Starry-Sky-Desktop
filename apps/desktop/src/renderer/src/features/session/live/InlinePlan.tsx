import { useI18n } from '@/i18n/I18nProvider'
import { tr } from '../../../i18n/core'
// 极简模式下计划写在对话里（docs/ui/minimal-mode.md §3，参考 Factory）：这一轮运行中列在对话末尾，
// 做完的划掉、右边绿勾，正在做的橙色转圈，没开始空心；右上角提示按 Esc 中断。浮动进度卡片这时只放子智能体
import { useEffect, useState } from 'react'
import { Check } from 'lucide-react'
import { Spinner, cn } from '@/ui'
import type { TodoStep } from '@pixelsky/protocol'
import type { Plan } from './progressData'
import { markProgressOpen } from './progressOpen'
import { useProcessStyle } from '../viewMode'

export function StepsRing({ done, total }: { done: number; total: number }) {
  const r = 6
  const c = 2 * Math.PI * r
  const ratio = total > 0 ? done / total : 0
  if (total > 0 && done >= total) {
    return (
      <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden className="shrink-0">
        <circle cx="8" cy="8" r="6.5" fill="none" stroke="var(--color-success, #16a34a)" strokeWidth="1.5" />
        <path
          d="M5.2 8.2l1.8 1.8 3.8-4"
          fill="none"
          stroke="var(--color-success, #16a34a)"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    )
  }
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden className="shrink-0">
      <circle cx="8" cy="8" r={r} fill="none" stroke="currentColor" strokeOpacity="0.25" strokeWidth="2" />
      <circle
        cx="8"
        cy="8"
        r={r}
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeDasharray={c}
        strokeDashoffset={c * (1 - ratio)}
        transform="rotate(-90 8 8)"
        strokeLinecap="round"
      />
    </svg>
  )
}

function PlanStepIcon({ status }: { status: TodoStep['status'] }) {
  if (status === 'completed') {
    return (
      <span className="inline-flex size-[14px] shrink-0 items-center justify-center rounded-full bg-fg-muted text-bg">
        <Check size={9.5} strokeWidth={2.5} />
      </span>
    )
  }
  if (status === 'in_progress') {
    return <span className="inline-block size-[14px] shrink-0 rounded-full border-[1.5px] border-fg" />
  }
  return (
    <span className="inline-block size-[14px] shrink-0 rounded-full border-[1.4px] border-dashed border-fg-faint" />
  )
}

export function PlanStepsCard({ steps, className }: { steps: readonly TodoStep[]; className?: string }) {
  return (
    <div
      data-todo-inline-card
      className={cn('rounded-[10px] border border-line-card bg-surface px-3.5 py-2.5', className)}
    >
      <ol className="flex flex-col gap-1.5">
        {steps.map((step, i) => (
          <li key={i} data-step-status={step.status} className="flex items-center gap-2.5 text-list leading-[20px]">
            <PlanStepIcon status={step.status} />
            <span
              className={cn(
                'min-w-0 flex-1',
                step.status === 'completed' && 'text-fg-secondary',
                step.status === 'in_progress' && 'font-medium text-fg',
                step.status === 'pending' && 'text-fg-muted',
              )}
            >
              {step.text}
            </span>
          </li>
        ))}
      </ol>
    </div>
  )
}

export function InlinePlan({ plan, working }: { plan: Plan; working: boolean }) {
  useI18n()
  const processStyle = useProcessStyle()
  const [expanded, setExpanded] = useState(false)
  useEffect(() => {
    if (processStyle === 'default') return
    return markProgressOpen(plan.id)
  }, [processStyle, plan.id])
  if (processStyle !== 'default') {
    const isAgy = processStyle === 'antigravity'
    return (
      <section data-inline-plan className="conversation-message my-1 flex flex-col">
        {isAgy && (
          <div className="flex items-center">
            <button
              type="button"
              aria-expanded={expanded}
              onClick={() => setExpanded(v => !v)}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-list transition-colors',
                expanded
                  ? 'border-line-card bg-subtle text-fg'
                  : 'border-transparent text-fg-muted hover:border-line-card hover:bg-subtle hover:text-fg-secondary',
              )}
            >
              <StepsRing done={plan.done} total={plan.steps.length} />
              <span className="tabular-nums">
                {plan.done}/{plan.steps.length} steps
              </span>
            </button>
          </div>
        )}
        {(!isAgy || expanded) && <PlanStepsCard steps={plan.steps} className={isAgy ? 'mt-2' : undefined} />}
      </section>
    )
  }
  return (
    <section data-inline-plan className="conversation-message flex flex-col">
      <div className="flex h-6 items-center justify-between text-list text-fg-muted">
        <span>{tr('minimal.plan.title', { done: plan.done, total: plan.steps.length })}</span>
        <span className="flex items-center gap-1 text-meta text-fg-faint">
          {tr('minimal.plan.pressBefore')}
          <kbd className="rounded-sm border border-line px-1 font-mono text-label text-fg-muted">Esc</kbd>
          {tr('minimal.plan.pressAfter')}
        </span>
      </div>
      <ol className="flex flex-col">
        {plan.steps.map((step, i) => (
          <li key={i} data-step-status={step.status} className="flex min-h-6 items-center gap-2.5 text-list">
            {step.status === 'in_progress' && working ? (
              // 11px 的转圈占 7px 的位置：左右各让出 2px，后面的文字不挪
              <Spinner size={11} className="-mx-0.5 text-active!" />
            ) : (
              <span
                className={cn(
                  'size-[7px] shrink-0 rounded-full',
                  step.status === 'completed' && 'bg-success',
                  // 等你批准 / 回答时没在干活：进行中的步骤画静止的橙点，不转
                  step.status === 'in_progress' && 'bg-active',
                  step.status === 'pending' && 'border-[1.5px] border-fg-faint',
                )}
              />
            )}
            <span
              className={cn(
                'min-w-0 flex-1',
                step.status === 'completed' ? 'text-fg-faint line-through' : 'text-fg',
                step.status === 'in_progress' && 'font-medium',
              )}
            >
              {step.text}
            </span>
            {step.status === 'completed' && <Check size={13} strokeWidth={2.25} className="shrink-0 text-success" />}
          </li>
        ))}
      </ol>
    </section>
  )
}
