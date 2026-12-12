import { describe, expect, it } from 'vitest'
import type { Item, TodoStep } from './types/item'
import { turnPlanLeft } from './planLeft'

const user = (id: string, extra: Partial<Extract<Item, { kind: 'user' }>> = {}): Item =>
  ({ kind: 'user', id, text: 'x', createdAt: 1, ...extra }) as Item
const todo = (id: string, steps: [string, TodoStep['status']][], carried?: TodoStep[]): Item => ({
  kind: 'todo',
  id,
  status: 'completed',
  steps: steps.map(([text, status]) => ({ text, status })),
  ...(carried ? { carried } : {}),
})

describe('turnPlanLeft', () => {
  it('这一轮最新的待办还有没勾完的：报剩几步和下一步（进行中优先）', () => {
    const items = [
      user('u1'),
      todo('t1', [
        ['读代码', 'completed'],
        ['改跳转', 'pending'],
        ['补测试', 'in_progress'],
      ]),
    ]
    expect(turnPlanLeft(items)).toEqual({ itemId: 't1', left: 2, total: 3, next: '补测试' })
  })

  it('没有进行中的：下一步是第一条没做的', () => {
    const items = [
      user('u1'),
      todo('t1', [
        ['a', 'completed'],
        ['b', 'pending'],
        ['c', 'pending'],
      ]),
    ]
    expect(turnPlanLeft(items)?.next).toBe('b')
  })

  it('都勾完、没有待办、待办在上一轮：null', () => {
    expect(turnPlanLeft([user('u1'), todo('t1', [['a', 'completed']])])).toBeNull()
    expect(turnPlanLeft([user('u1')])).toBeNull()
    expect(turnPlanLeft([user('u1'), todo('t1', [['a', 'pending']]), user('u2')])).toBeNull()
  })

  it('引导、重连的「继续」不算新一轮的起点', () => {
    const items = [
      user('u1'),
      todo('t1', [['a', 'pending']]),
      user('g', { mode: 'guidance' }),
      user('r', { reconnect: 1 }),
    ]
    expect(turnPlanLeft(items)?.itemId).toBe('t1')
  })

  it('上一轮带过来的 carried 不算', () => {
    const items = [user('u1'), todo('t2', [['新的', 'completed']], [{ text: '旧的', status: 'pending' }])]
    expect(turnPlanLeft(items)).toBeNull()
  })
})
