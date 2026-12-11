// 概况 › 智能体（docs/ui/overview-agents.md）：在跑的、要看一眼的、历史，和智能体追踪用同一份划分（traceHistory.ts）
import type { AgentRun, BackgroundTask, WorkflowRun } from '@pixelsky/protocol'
import { runState } from '@/features/session/live/agentTrace'
import type { TraceEntry, TracePartition } from '@/features/session/live/traceHistory'

export interface AgentsView {
  /** 上面一块一块列的：在跑的编排、在跑的子智能体，再接失败 / 停掉还没看过的 */
  current: TraceEntry[]
  running: number
  /** 失败 / 停掉、还没在追踪里看过的 */
  attention: number
  /** 折成一行的历史（已经去掉清空的、只看这一轮时不是这一轮的） */
  history: TraceEntry[]
  historyTokens: number
}

export function agentsView(part: TracePartition): AgentsView {
  const running: TraceEntry[] = [
    ...part.running.workflows.map(run => ({ kind: 'workflow' as const, run })),
    ...part.running.agents.map(run => ({ kind: 'agent' as const, run })),
  ]
  return {
    current: [...running, ...part.attention],
    running: running.length,
    attention: part.attention.length,
    history: part.history,
    historyTokens: part.history.reduce((n, e) => n + e.run.tokens, 0),
  }
}

/** 编排完成了几个智能体（失败、停掉的不算完成），进度条和「2/4」用 */
export function workflowProgress(run: Pick<WorkflowRun, 'agents'>): { done: number; total: number } {
  return { done: run.agents.filter(a => runState(a.state) === 'done').length, total: run.agents.length }
}

/** 花费合计要的子智能体 id：编排是它的每个智能体 */
export const entryAgentIds = (entry: TraceEntry): string[] =>
  entry.kind === 'workflow' ? entry.run.agents.map(a => a.id).filter(Boolean) : [entry.run.id]

/** 正在跑的那个阶段（第一个没跑完的）；都跑完了取最后一个 */
export function currentPhase(run: Pick<WorkflowRun, 'phases' | 'agents'>): string {
  const pending = (a: AgentRun): boolean => !['done', 'failed', 'stopped'].includes(runState(a.state))
  for (const p of run.phases) if (run.agents.some(a => a.phase === p.index && pending(a))) return p.title
  return run.phases.at(-1)?.title ?? ''
}

/** 子智能体、编排在「智能体」分组里，后台任务只列命令、监视任务 */
export const isAgentTask = (t: Pick<BackgroundTask, 'kind'>): boolean =>
  t.kind.startsWith('local_agent') || t.kind.startsWith('local_workflow')
