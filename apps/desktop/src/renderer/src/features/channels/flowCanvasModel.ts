// 流程画布（开工后的流程卡）的纯函数：把步骤排成按依赖分阶段的节点和连线，不碰界面
import type { ChannelFlow, ChannelStepBody, ChannelTask, FlowStep } from '../../../../shared/types/channels'

/** 节点状态：步骤状态之外多一个「审核中」——干活的那一步交付了、审它的步骤还没给结论 */
export type CanvasStatus = FlowStep['status'] | 'reviewing' | 'queued'

/** 汇报和引用里的步骤名只取第一句，完整标题仍留在提示中。 */
export function shortTitle(title: string, max = 18): string {
  const head = title.split(/[：:；;，,（(\n]/)[0].trim() || title.trim()
  return head.length > max ? `${head.slice(0, max)}…` : head
}

export interface CanvasNode {
  /** 干活的那一步 */
  step: FlowStep
  /** 审这一步的步骤（流程里 kind 是 review、target 指向它）；没有就是不审核，交付了直接算完成 */
  reviews: FlowStep[]
  status: CanvasStatus
  /** 第几列（从 0 起，按依赖深度） */
  stage: number
}

export type WireState = 'idle' | 'ready' | 'flow' | 'done' | 'bad'

export interface CanvasWire {
  from: string
  to: string
  state: WireState
}

/** 画布两头的端点：需求、交付 */
export const IN = '__in'
export const OUT = '__out'

const RUNNING: readonly CanvasStatus[] = ['running', 'asking', 'reviewing']

/**
 * 一步审查只有一个可以并进去的目标：审的是干活的步骤（不是另一步审查）。
 * 并进去后，依赖这步审查的步骤改成依赖被审的那一步（等审查结论的意思不变，见 nodeStatus）
 */
function foldable(flow: ChannelFlow): Map<string, string> {
  const byId = new Map(flow.steps.map(s => [s.id, s]))
  const out = new Map<string, string>()
  for (const s of flow.steps) {
    const target = s.kind === 'review' && s.target ? byId.get(s.target) : undefined
    if (target && target.kind !== 'review') out.set(s.id, target.id)
  }
  return out
}

/** 一个节点的状态：干活那一步没交付就看它；交付了看审查：都通过才完成，有没给结论的就是审核中 */
function nodeStatus(step: FlowStep, reviews: readonly FlowStep[]): CanvasStatus {
  if (step.status !== 'delivered' || !reviews.length) return step.status
  const bad = reviews.find(r => r.status === 'failed' || r.status === 'stopped')
  if (bad) return bad.status
  const asking = reviews.find(r => r.status === 'asking' || r.status === 'gated')
  if (asking) return asking.status
  const passed = reviews.every(r => r.status === 'delivered' && r.result?.verdict !== 'reject')
  return passed ? 'delivered' : 'reviewing'
}

export function canvasNodes(flow: ChannelFlow, tasks?: ReadonlyMap<string, Pick<ChannelTask, 'status'>>): CanvasNode[] {
  const fold = foldable(flow)
  const work = flow.steps.filter(s => !fold.has(s.id))
  const deps = (s: FlowStep): string[] => [...new Set(s.deps.map(d => fold.get(d) ?? d))].filter(d => d !== s.id)
  const byId = new Map(work.map(s => [s.id, s]))
  const depth = new Map<string, number>()
  // 依赖成环的流程开不了工（draftProblem 拦了），这里还是防一下：正在算的当 0
  const visiting = new Set<string>()
  const stageOf = (s: FlowStep): number => {
    const known = depth.get(s.id)
    if (known !== undefined) return known
    if (visiting.has(s.id)) return 0
    visiting.add(s.id)
    const up = deps(s).flatMap(d => (byId.has(d) ? [stageOf(byId.get(d)!)] : []))
    const n = up.length ? Math.max(...up) + 1 : 0
    visiting.delete(s.id)
    depth.set(s.id, n)
    return n
  }
  return work.map(s => {
    const reviews = flow.steps.filter(r => fold.get(r.id) === s.id)
    const status = nodeStatus(s, reviews)
    const queued = (step: FlowStep) =>
      step.status === 'running' && !!step.taskId && tasks?.get(step.taskId)?.status === 'queued'
    const waiting =
      queued(s) ||
      (status === 'reviewing' && reviews.some(queued) && !reviews.some(r => r.status === 'running' && !queued(r)))
    return { step: { ...s, deps: deps(s) }, reviews, status: waiting ? 'queued' : status, stage: stageOf(s) }
  })
}

/** 按列分好；同一列里保持步骤原来的顺序 */
export function canvasStages(nodes: readonly CanvasNode[]): CanvasNode[][] {
  const out: CanvasNode[][] = []
  for (const n of nodes) (out[n.stage] ??= []).push(n)
  return out.filter(Boolean)
}

/** 连线：需求 → 没有依赖的步骤，步骤 → 步骤，没人依赖的步骤 → 交付 */
export function canvasWires(nodes: readonly CanvasNode[], flowDone: boolean): CanvasWire[] {
  const byId = new Map(nodes.map(n => [n.step.id, n]))
  const status = (id: string): CanvasStatus =>
    id === IN ? 'delivered' : id === OUT ? (flowDone ? 'delivered' : 'pending') : (byId.get(id)?.status ?? 'pending')
  const state = (from: string, to: string): WireState => {
    if (status(from) !== 'delivered') return 'idle'
    const down = status(to)
    if (down === 'delivered') return 'done'
    if (RUNNING.includes(down)) return 'flow'
    if (down === 'failed' || down === 'stopped') return 'bad'
    return 'ready'
  }
  const wires: CanvasWire[] = []
  const used = new Set<string>()
  for (const n of nodes) {
    const ups = n.step.deps.filter(d => byId.has(d))
    if (!ups.length) wires.push({ from: IN, to: n.step.id, state: state(IN, n.step.id) })
    for (const d of ups) {
      used.add(d)
      wires.push({ from: d, to: n.step.id, state: state(d, n.step.id) })
    }
  }
  for (const n of nodes)
    if (!used.has(n.step.id)) wires.push({ from: n.step.id, to: OUT, state: state(n.step.id, OUT) })
  return wires
}

/** 摘要卡按原计划跳转，只有画布连线才将审查折叠到执行节点。 */
export function neighbours(steps: readonly FlowStep[], step: FlowStep) {
  return {
    up: steps.filter(s => step.deps.includes(s.id)),
    down: steps.filter(s => s.deps.includes(step.id)),
  }
}

/** 叠放顺序：没开始的垫底，进行中 / 出错的压在最上面，交叉时不会被灰线盖住 */
const WIRE_Z: Record<WireState, number> = { idle: 0, ready: 1, done: 2, bad: 3, flow: 4 }
export const byWireZ = (a: CanvasWire, b: CanvasWire): number => WIRE_Z[a.state] - WIRE_Z[b.state]

/**
 * 每列左边的间距（第 0 列是「需求」端点后面那一列，最后一项是「交付」端点前面）：按两列之间的连线定。
 * 一根线窄一点；扇入 / 扇出留出转弯的余地；多对多会交叉，再宽一些让交叉点落在两列正中、看得清
 */
export function columnGaps(stages: readonly CanvasNode[][], wires: readonly CanvasWire[]): number[] {
  const col = new Map<string, number>([[IN, 0]])
  stages.forEach((nodes, i) => nodes.forEach(n => col.set(n.step.id, i + 1)))
  col.set(OUT, stages.length + 1)
  return Array.from({ length: stages.length + 1 }, (_, k) => {
    const into = wires.filter(w => col.get(w.to) === k + 1)
    const from = new Set(into.map(w => w.from)).size
    const to = new Set(into.map(w => w.to)).size
    return from > 1 && to > 1 ? 76 : into.length > 1 ? 46 : 30
  })
}

/** 进行中一步的阶段（按成员实际用的工具推断，不让模型汇报）：调查 → 修改 → 验证 → 交付 */
export type StepPhase = 'look' | 'edit' | 'verify' | 'deliver'
export const STEP_PHASES: readonly StepPhase[] = ['look', 'edit', 'verify', 'deliver']

const VERIFY =
  /\b(tsc|typecheck|vitest|jest|pytest|cargo (test|check|clippy)|go (test|vet)|eslint|lint|test|build|check)\b/i
const EDIT_TOOL = /^(edit|write|multiedit|apply_patch|str_replace|create|notebookedit)/i
const DONE_TOOL = /task_done/i

/** 一个工具调用算哪个阶段：改文件 = 修改，跑检查类命令 = 验证，task_done = 交付，其余（读、搜、看）= 调查 */
export function phaseOf(step: ChannelStepBody): StepPhase {
  if (step.kind === 'file_change') return 'edit'
  if (step.kind === 'command') return VERIFY.test(step.command) ? 'verify' : 'look'
  if (DONE_TOOL.test(step.name ?? '') || DONE_TOOL.test(step.tool ?? '')) return 'deliver'
  return EDIT_TOOL.test(step.name ?? '') ? 'edit' : 'look'
}

/**
 * 一步走到哪了：走过的阶段（出现过的）、现在在哪个（最近一步）。调研、写改动说明不改文件，跳过「修改」。
 * 没有活动记录时停在调查
 */
export function stepPhases(
  steps: readonly ChannelStepBody[],
  role: string | null | undefined,
): { seen: Set<StepPhase>; now: StepPhase; skip: StepPhase[] } {
  const seen = new Set<StepPhase>(steps.map(phaseOf))
  const now = steps.length ? phaseOf(steps[steps.length - 1]) : 'look'
  seen.add(now)
  return { seen, now, skip: role === 'research' || role === 'brief' ? ['edit'] : [] }
}
