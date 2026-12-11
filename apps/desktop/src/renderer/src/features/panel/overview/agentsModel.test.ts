// 概况 › 智能体的划分（docs/ui/overview-agents.md）
import { describe, expect, it } from 'vitest'
import type { AgentRun, WorkflowRun } from '@pixelsky/protocol'
import { partitionRuns } from '@/features/session/live/traceHistory'
import { agentsView, currentPhase, entryAgentIds, isAgentTask, workflowProgress } from './agentsModel'

const agent = (id: string, state: string, extra: Partial<AgentRun> = {}): AgentRun =>
  ({
    id,
    label: id,
    type: '',
    model: 'claude-opus-5-5',
    state,
    startedAt: 1000,
    durationMs: 1000,
    tokens: 100,
    toolCalls: 1,
    phase: null,
    ...extra,
  }) as AgentRun

const workflow = (id: string, status: string, agents: AgentRun[]): WorkflowRun => ({
  id,
  name: id,
  description: '',
  status,
  startedAt: 1000,
  durationMs: 1000,
  tokens: 500,
  toolCalls: 5,
  phases: [
    { index: 0, title: 'Explore' },
    { index: 1, title: 'Audit' },
  ],
  agents,
  toolUseId: null,
})

const opts = {
  now: 10_000,
  seen: new Set<string>(),
  clearedAt: null,
  onlyTurn: false,
  turnToolUseIds: new Set<string>(),
}

describe('agentsView', () => {
  it('在跑的编排、子智能体在前，失败没看过的接着，跑完的进历史并合计 tokens', () => {
    const wf = workflow('wf', 'running', [agent('w1', 'completed', { phase: 0 }), agent('w2', 'running', { phase: 1 })])
    const view = agentsView(
      partitionRuns(
        { workflows: [wf], agents: [agent('a1', 'running'), agent('a2', 'failed'), agent('a3', 'completed')] },
        opts,
      ),
    )
    expect(view.current.map(e => e.run.id)).toEqual(['wf', 'a1', 'a2'])
    expect(view).toMatchObject({ running: 2, attention: 1, historyTokens: 100 })
    expect(view.history.map(e => e.run.id)).toEqual(['a3'])
  })

  it('失败的在追踪里看过就进历史', () => {
    const view = agentsView(
      partitionRuns({ workflows: [], agents: [agent('a2', 'failed')] }, { ...opts, seen: new Set(['a2']) }),
    )
    expect(view.current).toEqual([])
    expect(view.history.map(e => e.run.id)).toEqual(['a2'])
  })
})

describe('编排', () => {
  const wf = workflow('wf', 'running', [
    agent('w1', 'completed', { phase: 0 }),
    agent('w2', 'failed', { phase: 0 }),
    agent('w3', 'running', { phase: 1 }),
    agent('', 'pending_init', { phase: 1 }),
  ])
  it('完成数只算完成的', () => expect(workflowProgress(wf)).toEqual({ done: 1, total: 4 }))
  it('当前阶段是第一个还有没跑完的；都跑完取最后一个', () => {
    expect(currentPhase(wf)).toBe('Audit')
    expect(currentPhase(workflow('x', 'completed', [agent('a', 'completed', { phase: 0 })]))).toBe('Audit')
  })
  it('花费按编排里有 id 的智能体合计', () =>
    expect(entryAgentIds({ kind: 'workflow', run: wf })).toEqual(['w1', 'w2', 'w3']))
})

it('后台任务不列子智能体、编排', () => {
  expect(isAgentTask({ kind: 'local_agent' })).toBe(true)
  expect(isAgentTask({ kind: 'local_workflow' })).toBe(true)
  expect(isAgentTask({ kind: 'local_bash' })).toBe(false)
  expect(isAgentTask({ kind: 'monitor' })).toBe(false)
})
