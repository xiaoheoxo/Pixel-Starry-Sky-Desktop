import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Item } from '@pixelsky/protocol'

const state = { snapshots: {} as Record<string, { tasks: { id: string }[] } | undefined> }
vi.mock('@/features/engine/store', () => ({ getEngineState: () => state, subscribeEngine: () => () => {} }))

const { coarseDuration, finishedTasks, scanTasks, taskSeenAt } = await import('./taskSeen')

const notice = (id: string, task?: object): Item =>
  ({ kind: 'notice', id, level: 'info', text: id, ...(task ? { task } : {}) }) as Item

describe('后台任务：用时和已结束', () => {
  beforeEach(() => {
    state.snapshots = {}
    scanTasks(0)
  })

  it('记下任务第一次出现的时间，之后不变；任务没了就清掉，同名任务再出现重新算', () => {
    state.snapshots = { s1: { tasks: [{ id: 't1' }] }, s2: { tasks: [{ id: 't1' }] } }
    scanTasks(1000)
    state.snapshots.s1!.tasks.push({ id: 't2' })
    scanTasks(5000)
    expect(taskSeenAt('s1', 't1')).toBe(1000)
    expect(taskSeenAt('s2', 't1')).toBe(1000)
    expect(taskSeenAt('s1', 't2')).toBe(5000)
    expect(taskSeenAt('s1', 'nope')).toBeNull()
    state.snapshots = { s1: { tasks: [] } }
    scanTasks(6000)
    expect(taskSeenAt('s1', 't1')).toBeNull()
    // 另一个会话的快照被回收了（切走的会话不常驻）：它的任务还在跑，时间留着
    expect(taskSeenAt('s2', 't1')).toBe(1000)
    state.snapshots = { s1: { tasks: [] }, s2: { tasks: [{ id: 't1' }] } }
    scanTasks(7000)
    expect(taskSeenAt('s2', 't1')).toBe(1000)
    state.snapshots = { s1: { tasks: [{ id: 't1' }] } }
    scanTasks(9000)
    expect(taskSeenAt('s1', 't1')).toBe(9000)
  })

  it('用时只到分钟', () => {
    expect(coarseDuration(59_000)).toBe('不到 1 分钟')
    expect(coarseDuration(12 * 60_000 + 30_000)).toBe('12 分钟')
    expect(coarseDuration(71 * 60_000)).toBe('1 小时 11 分')
  })

  it('已结束的只数后台命令、监视任务；子智能体、编排（在概况 › 智能体里）和普通提示不算；最新的在前', () => {
    const items = [
      notice('n1', { kind: 'bash', status: 'completed', label: 'pnpm test' }),
      notice('n2'),
      notice('n3', { kind: 'agent', status: 'completed', label: '子智能体' }),
      notice('n4', { kind: 'monitor', status: 'failed', label: '监视 CI', summary: '超时' }),
      notice('n5', { kind: 'workflow', status: 'completed', label: '编排' }),
    ]
    expect(finishedTasks(items)).toEqual([
      { id: 'n4', kind: 'monitor', status: 'failed', label: '监视 CI', summary: '超时' },
      { id: 'n1', kind: 'bash', status: 'completed', label: 'pnpm test' },
    ])
    expect(finishedTasks(undefined)).toEqual([])
  })
})
