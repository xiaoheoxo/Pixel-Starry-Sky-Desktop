// 删流程里的一步（草稿编辑和开工后都用）：依赖它的步骤改接它的上游，审它的步骤一起删掉。纯函数，主进程和界面共用

import type { FlowStep } from '../types/channels'

/** 一个流程最多几步（审查也算一步） */
export const FLOW_MAX_STEPS = 9

/** 按原计划序号解析直接依赖，保留审查步骤。只有未交付的依赖才会阻塞下游。 */
export function flowDependencies(
  steps: readonly FlowStep[],
  step: FlowStep,
  memberName: (id: string) => string,
  waitingOnly = false,
) {
  return steps.flatMap((s, i) =>
    step.deps.includes(s.id) && (!waitingOnly || s.status !== 'delivered')
      ? [{ id: s.id, number: i + 1, title: s.title, memberName: memberName(s.memberId) }]
      : [],
  )
}

/** 只用到的字段：草稿步骤（FlowStepInput）和运行中的步骤（FlowStep）都能传 */
export interface EditableStep {
  id: string
  deps: string[]
  kind: string
  target?: string | null
}

/** 一步删掉后，依赖它的一步怎么改接 */
export interface StepRewire {
  id: string
  /** 改接后的依赖 */
  deps: string[]
  /** 新接上的（原来没有、从被删那步的上游接过来的） */
  added: string[]
}

export interface RemovePlan {
  /** 一起删掉的步骤：被删的这步，加上审它的步骤 */
  removed: string[]
  /** 依赖被删步骤的步骤（不含一起删掉的）怎么改接；空的就是末端，直接删 */
  rewire: StepRewire[]
}

/** id 的所有上游（不含自己） */
function ancestors(steps: readonly EditableStep[], id: string): Set<string> {
  const byId = new Map(steps.map(s => [s.id, s]))
  const out = new Set<string>()
  const walk = (x: string) => {
    for (const d of byId.get(x)?.deps ?? []) {
      if (out.has(d)) continue
      out.add(d)
      walk(d)
    }
  }
  walk(id)
  return out
}

/** 删一步（不改原数组）：先删审它的步骤，再删它；每删一步，依赖它的改接它的上游 */
function dropOne<T extends EditableStep>(steps: readonly T[], id: string): T[] {
  const gone = steps.find(s => s.id === id)
  if (!gone) return [...steps]
  const rest = steps.filter(s => s.id !== id)
  return rest.map(s => {
    if (!s.deps.includes(id)) return s
    const keep = s.deps.filter(d => d !== id)
    const cand = [...new Set([...keep, ...gone.deps])].filter(d => d !== s.id)
    // 已经能通过别的上游间接拿到的就不重复连
    const deps = cand.filter(d => !cand.some(x => x !== d && ancestors(rest, x).has(d)))
    return { ...s, deps }
  })
}

const reviewsOf = (steps: readonly EditableStep[], id: string): string[] =>
  steps.filter(s => s.kind === 'review' && s.target === id).map(s => s.id)

/** 删掉 id 这一步后的步骤；审它的步骤一起删掉 */
export function removeFlowStep<T extends EditableStep>(steps: readonly T[], id: string): T[] {
  let out = [...steps]
  for (const r of reviewsOf(steps, id)) out = dropOne(out, r)
  return dropOne(out, id)
}

/** 删之前先看会发生什么：一起删哪些、哪些步骤要改接（界面上的二次确认用） */
export function removePlan(steps: readonly EditableStep[], id: string): RemovePlan {
  const removed = [id, ...reviewsOf(steps, id)]
  const after = new Map(removeFlowStep(steps, id).map(s => [s.id, s]))
  const rewire = steps
    .filter(s => !removed.includes(s.id) && s.deps.some(d => removed.includes(d)))
    .map(s => {
      const deps = after.get(s.id)?.deps ?? []
      return { id: s.id, deps, added: deps.filter(d => !s.deps.includes(d)) }
    })
  return { removed, rewire }
}

/** 给一步设审查（草稿里用）：已有审它的步骤就换成员；没有就加一步审查，原来依赖它的改成等审查 */
export function setFlowReviewer<T extends EditableStep & { memberId: string; title: string }>(
  steps: readonly T[],
  target: string,
  memberId: string,
  make: (id: string) => T,
): T[] {
  const reviews = reviewsOf(steps, target)
  if (reviews.length) return steps.map(s => (s.id === reviews[0] ? { ...s, memberId } : s))
  const review = make(target)
  const out = steps.map(s =>
    s.deps.includes(target) ? { ...s, deps: s.deps.map(d => (d === target ? review.id : d)) } : s,
  )
  const at = out.findIndex(s => s.id === target)
  return [...out.slice(0, at + 1), review, ...out.slice(at + 1)]
}

/** 给一步再加一个审核人（草稿里用）：排在已有审查后面，原来等审查的也一起等它；还没有审查时同 setFlowReviewer */
export function addFlowReviewer<T extends EditableStep & { memberId: string; title: string }>(
  steps: readonly T[],
  target: string,
  memberId: string,
  make: (id: string) => T,
): T[] {
  const reviews = reviewsOf(steps, target)
  if (!reviews.length) return setFlowReviewer(steps, target, memberId, make)
  const review = make(target)
  const out = steps.map(s =>
    !reviews.includes(s.id) && s.deps.some(d => reviews.includes(d)) ? { ...s, deps: [...s.deps, review.id] } : s,
  )
  const at = out.findIndex(s => s.id === reviews[reviews.length - 1])
  return [...out.slice(0, at + 1), review, ...out.slice(at + 1)]
}

/** 审核留空（草稿里用）：审它的步骤都删掉，依赖审查的改回等它 */
export function clearFlowReviewer<T extends EditableStep>(steps: readonly T[], target: string): T[] {
  let out = [...steps]
  for (const r of reviewsOf(steps, target)) out = dropOne(out, r)
  return out
}
