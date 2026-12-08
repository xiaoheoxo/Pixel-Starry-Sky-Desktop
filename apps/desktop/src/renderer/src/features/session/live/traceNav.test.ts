import { describe, expect, it } from 'vitest'
import type { AgentRun, WorkflowRun } from '@pixelsky/protocol'
import { partitionRuns } from './traceHistory'
import { navGroups, navNeighbor } from './traceNav'
import { QUIET_MS, isQuiet, sinceLast } from './lastActivity'

const agent = (id: string, state: string, over: Partial<AgentRun> = {}): AgentRun => ({
  id,
  label: id,
  type: '',
  model: '',
  state,
  startedAt: 1000,
  durationMs: 100,
  tokens: 10,
  toolCalls: 0,
  phase: null,
  prompt: '',
  result: '',
  toolUseId: null,
  ...over,
})
const wf = (id: string, status: string, agents: AgentRun[]): WorkflowRun => ({
  id,
  name: id,
  description: '',
  status,
  startedAt: 1000,
  durationMs: 100,
  tokens: 0,
  toolCalls: 0,
  phases: [],
  agents,
  toolUseId: null,
})
const part = (workflows: WorkflowRun[], agents: AgentRun[]) =>
  partitionRuns(
    { workflows, agents },
    { now: 9999, seen: new Set(['seen-fail']), clearedAt: null, onlyTurn: false, turnToolUseIds: new Set() },
  )

describe('追踪详情的子智能体列表（docs/ui/subagent-list-nav.md §2.2）', () => {
  it('和总览同一个顺序：正在跑（编排里的在前）、需要看一眼、历史；没 id 的、重复的不要，空组不要', () => {
    const groups = navGroups(
      part(
        [wf('w1', 'running', [agent('wa', 'running'), agent('', 'queued')])],
        [
          agent('r1', 'running'),
          agent('f1', 'failed'),
          agent('seen-fail', 'failed', { durationMs: 200 }),
          agent('d1', 'completed'),
        ],
      ),
    )
    expect(groups.map(g => [g.key, g.agents.map(a => a.id)])).toEqual([
      ['running', ['wa', 'r1']],
      ['attention', ['f1']],
      // 历史按结束时间新→旧
      ['history', ['seen-fail', 'd1']],
    ])
  })

  it('上一个 / 下一个跨组走，到头和不在列表里给 null', () => {
    const groups = navGroups(part([], [agent('r1', 'running'), agent('r2', 'running'), agent('f1', 'failed')]))
    expect(navNeighbor(groups, 'r1', 1)).toBe('r2')
    expect(navNeighbor(groups, 'r2', 1)).toBe('f1')
    expect(navNeighbor(groups, 'r1', -1)).toBeNull()
    expect(navNeighbor(groups, 'f1', 1)).toBeNull()
    expect(navNeighbor(groups, 'gone', 1)).toBeNull()
  })
})

describe('最后动作（docs/ui/subagent-list-nav.md §2.3）', () => {
  it('在跑、有 lastAt 才算；超过 2 分钟算没动静', () => {
    expect(sinceLast(agent('a', 'running', { lastAt: 1000 }), 4000)).toBe(3000)
    expect(sinceLast(agent('a', 'running'), 4000)).toBeNull()
    expect(sinceLast(agent('a', 'completed', { lastAt: 1000 }), 4000)).toBeNull()
    expect(isQuiet(QUIET_MS - 1)).toBe(false)
    expect(isQuiet(QUIET_MS)).toBe(true)
    expect(isQuiet(null)).toBe(false)
  })
})
