import { ListOrdered, Hash } from 'lucide-react'
import { Fragment, useState, type ReactNode } from 'react'
import { tr } from '@/i18n/core'
import type { flowDependencies } from '../../../../shared/channels/flowEdit'
import { shortTitle, type CanvasStatus } from './flowCanvasModel'
import { channelActions, useChannels } from './store'
import './stepReferences.css'

type Dependencies = ReturnType<typeof flowDependencies>
type Links = { onOpen: (id: string) => void; linked?: string | null }

const digits = [
  '',
  'M3.2 4.2 6.4 1.5V12.5M3.4 12.5H9.4',
  'M2.3 4.2C2.7.65 8.9.14 9.48 3.93C9.76 5.73 8.44 7.1 6.82 8.5L2.3 12.5H9.85',
  'M2.45 3.5C3.6.4 9.37.9 9.22 4.01C9.14 5.86 7.64 6.68 5.37 6.72C7.7 6.54 9.87 7.54 9.82 9.58C9.74 13.24 3.51 13.84 2.24 10.4',
  'M8.3 12.5V1.55H7.7L1.35 9.1H10.8',
  'M9.1 1.6H3.4L2.8 6.5C6.2 4.6 9.8 6.1 9.6 9.3S4 14.2 2.2 10.6',
  'M8.9 2.3C5.3-.6 1.5 3 2.2 9C2.7 14.3 9.7 13.3 9.7 9.1S3.2 4.5 2.3 8.3',
  'M2 1.7H10L4 12.5',
  'M6 6.6C1 6.6 1.6 1.4 6 1.4S11 6.6 6 6.6C.3 6.6 1.3 12.6 6 12.6S11.7 6.6 6 6.6',
  'M3 11.7C6.7 14.6 10.5 11 9.8 5C9.3-.3 2.3.7 2.3 4.9S8.8 9.5 9.7 5.7',
]

export function StepNumber({ n, status }: { n: number; status?: CanvasStatus }) {
  return (
    <span className="flow-number" data-number={n} data-status={status}>
      <span className="sr-only">{tr('channels.receipt.step', { n })}</span>
      {digits[n] ? (
        <svg
          aria-hidden
          viewBox="0 0 12 14"
          fill="none"
          stroke="currentColor"
          strokeWidth={2.05}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d={digits[n]} />
        </svg>
      ) : (
        <span aria-hidden>{n}</span>
      )}
    </span>
  )
}

export function StepNamesToggle() {
  const compact = useChannels(s => s.compactStepRefs)
  const label = tr(compact ? 'channels.canvas.showNames' : 'channels.canvas.hideNames')
  const Icon = compact ? ListOrdered : Hash
  return (
    <button
      type="button"
      className="press shrink-0 rounded-md p-1 text-fg-muted hover:bg-hover hover:text-fg"
      title={label}
      aria-label={label}
      onClick={channelActions.toggleStepRefs}
    >
      <Icon size={15} aria-hidden />
    </button>
  )
}

/** 以一张卡片或一个侧栏为范围，避免不同流程的同名步骤一起高亮。 */
export function useStepHighlight() {
  const [linked, setLinked] = useState<string | null>(null)
  const track = ({ target }: { target: EventTarget }) => {
    const el = target instanceof Element ? target.closest<HTMLElement>('[data-step-ref],[data-flow-step]') : null
    setLinked(el?.dataset.stepRef ?? el?.dataset.flowStep ?? null)
  }
  const clear = () => setLinked(null)
  return { linked, events: { onMouseOver: track, onMouseLeave: clear, onFocus: track, onBlur: clear } }
}

export function StepReference({
  step,
  onOpen,
  linked,
  compact,
}: Links & { step: Dependencies[number]; compact?: boolean }) {
  const small = useChannels(s => s.compactStepRefs)
  const label = [tr('channels.receipt.step', { n: step.number }), step.title, step.memberName]
    .filter(Boolean)
    .join(' · ')
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      data-step-ref={step.id}
      data-linked={linked === step.id || undefined}
      className="flow-ref"
      onClick={() => onOpen(step.id)}
    >
      <StepNumber n={step.number} />
      {!compact && !small && step.title && <span className="truncate">{shortTitle(step.title, 10)}</span>}
    </button>
  )
}

/** 文案保留占位符，由语言包决定引用在句中的位置。 */
export function StepWait({ deps, text, ...links }: Links & { deps: Dependencies; text: string }) {
  const compact = useChannels(s => s.compactStepRefs)
  const [before, after] = text.split('{steps}')
  return (
    <>
      {before}
      {deps.map((step, i) => (
        <Fragment key={step.id}>
          {!!i && !compact && (i === deps.length - 1 ? tr('channels.canvas.and') : tr('channels.composer.nameSep'))}
          <StepReference step={step} {...links} />
        </Fragment>
      ))}
      {after}
    </>
  )
}

// 只识别分派目标中的明确步骤引用，并且编号必须与这一步的直接依赖吻合。
// 普通数字、代码、未知步骤和成员自由回复都保留原样。
const reference =
  /(`+|~{3,})(?![`~])[\s\S]*?\1|[①-⑨]|第[ \t]*(\d+(?:[ \t]*[、,，][ \t]*\d+)*)[ \t]*步|\bstep[ \t]+(\d+)\b/gi

export function StepText({ text, deps, ...links }: Links & { text: string; deps: Dependencies }) {
  if (!deps.length) return text
  const parts: ReactNode[] = []
  let at = 0
  for (const match of text.matchAll(reference)) {
    const [raw, code, group, single] = match
    if (code) continue
    const numbers = group ? group.split(/[、,，]/).map(Number) : [single ? Number(single) : raw.charCodeAt(0) - 0x245f]
    const refs = numbers.flatMap(n => deps.filter(d => d.number === n))
    if (refs.length !== numbers.length) continue
    parts.push(text.slice(at, match.index))
    refs.forEach((dep, i) => parts.push(<StepReference key={match.index + '-' + i} step={dep} {...links} />))
    at = match.index + raw.length
  }
  return (
    <>
      {parts}
      {text.slice(at)}
    </>
  )
}
