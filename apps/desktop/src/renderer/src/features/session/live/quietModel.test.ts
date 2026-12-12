import { describe, expect, it } from 'vitest'
import type { Item } from '@pixelsky/protocol'
import { activityKey, quietReason, quietWarn, QUIET_WARN_MS } from './quietModel'

const user: Item = { kind: 'user', id: 'u', text: '跑测试', createdAt: 1 }
const say = (text: string, status: 'running' | 'completed' = 'completed'): Item =>
  ({ kind: 'assistant', id: 'a', text, status }) as Item
const cmd = (output: string, status: 'running' | 'completed' = 'running'): Item =>
  ({ kind: 'command', id: 'c', command: 'pnpm test', output, status, exitCode: null }) as Item
const task: Item = {
  kind: 'tool',
  id: 't',
  tool: 'task',
  name: 'Task',
  title: '审查',
  output: '',
  status: 'running',
} as Item
const think: Item = { kind: 'reasoning', id: 'r', text: '', status: 'running' } as Item

describe('activityKey', () => {
  it('输出变长、状态变化、新条目都会变；什么都没变时不变', () => {
    const a = activityKey([user, cmd('a')])
    expect(activityKey([user, cmd('a')])).toBe(a)
    expect(activityKey([user, cmd('ab')])).not.toBe(a)
    expect(activityKey([user, cmd('a', 'completed')])).not.toBe(a)
    expect(activityKey([user, cmd('a'), say('好')])).not.toBe(a)
  })

  it('不同轮次不共用：刚开始还没有条目时也分得开', () => {
    expect(activityKey([], 't1')).not.toBe(activityKey([], 't2'))
  })
})

describe('quietReason', () => {
  it('按在跑的一步说：命令、子智能体、思考；都没有是在等模型', () => {
    expect(quietReason([user, cmd('')])).toBe('command')
    expect(quietReason([user, task])).toBe('agent')
    expect(quietReason([user, think])).toBe('thinking')
    expect(quietReason([user, cmd('', 'completed')])).toBe('model')
    expect(quietReason([user])).toBe('model')
  })

  it('只有等模型 / 思考久了才变橙', () => {
    expect(quietWarn('model', QUIET_WARN_MS)).toBe(true)
    expect(quietWarn('thinking', QUIET_WARN_MS - 1)).toBe(false)
    expect(quietWarn('command', QUIET_WARN_MS * 10)).toBe(false)
  })
})
