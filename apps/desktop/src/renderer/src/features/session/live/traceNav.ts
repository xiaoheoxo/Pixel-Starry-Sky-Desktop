// 追踪详情里的子智能体列表、上一个 / 下一个（docs/ui/subagent-list-nav.md §2.2）：
// 和总览同一个顺序——正在跑、需要看一眼、历史；编排里的智能体排在它的编排的位置上
import type { AgentRun } from '@pixelsky/protocol'
import type { TraceEntry, TracePartition } from './traceHistory'

export type NavGroupKey = 'running' | 'attention' | 'history'
export interface NavGroup {
  key: NavGroupKey
  agents: AgentRun[]
}

const agentsOf = (e: TraceEntry): AgentRun[] => (e.kind === 'agent' ? [e.run] : e.run.agents)

/** 分组后的列表：去掉还没有 id 的（排队中的编排智能体点不进去）和重复的；空组不要 */
export function navGroups(part: TracePartition): NavGroup[] {
  const seen = new Set<string>()
  const keep = (list: AgentRun[]): AgentRun[] =>
    list.filter(a => {
      if (!a.id || seen.has(a.id)) return false
      seen.add(a.id)
      return true
    })
  const groups: NavGroup[] = [
    { key: 'running', agents: keep([...part.running.workflows.flatMap(w => w.agents), ...part.running.agents]) },
    { key: 'attention', agents: keep(part.attention.flatMap(agentsOf)) },
    { key: 'history', agents: keep(part.history.flatMap(agentsOf)) },
  ]
  return groups.filter(g => g.agents.length > 0)
}

/** 上一个（-1）/ 下一个（1）的 id；到头了、或者当前的不在列表里（清空、只看这一轮藏掉的）给 null */
export function navNeighbor(groups: readonly NavGroup[], id: string, step: -1 | 1): string | null {
  const flat = groups.flatMap(g => g.agents)
  const at = flat.findIndex(a => a.id === id)
  if (at < 0) return null
  return flat[at + step]?.id ?? null
}
