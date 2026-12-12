// 用户改 AI 的任务清单（docs/ui/feature-gaps-batch1.md §2）
import { describe, expect, it } from 'vitest'
import type { TodoStep } from '@pixelsky/protocol'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  addStep,
  editCount,
  emptyEdits,
  markSent,
  planEditMessage,
  planSig,
  removeAdded,
  setPlanEdits,
  toggleMark,
  usePlanEdits,
} from './planEdits'

const steps: TodoStep[] = [
  { text: '读登录流程', status: 'completed' },
  { text: '补单元测试', status: 'in_progress' },
  { text: '更新 README', status: 'pending' },
]

describe('planEdits', () => {
  it('完成和跳过互斥，再点一次取消', () => {
    let e = toggleMark(emptyEdits(steps), 1, 'done')
    expect(e.done).toEqual([1])
    e = toggleMark(e, 1, 'skipped')
    expect(e).toMatchObject({ done: [], skipped: [1] })
    e = toggleMark(e, 1, 'skipped')
    expect(editCount(e)).toBe(0)
  })

  it('拼出发给 AI 的消息：完成、跳过、新增各一行', () => {
    let e = toggleMark(emptyEdits(steps), 2, 'skipped')
    e = toggleMark(e, 1, 'done')
    e = addStep(addStep(e, '注册页同样处理'), '多余的')
    e = removeAdded(e, 1)
    expect(planEditMessage(steps, e).split('\n')).toEqual([
      '我改了计划（以这份为准）：',
      '· 完成：补单元测试',
      '· 跳过：更新 README',
      '· 新增：注册页同样处理',
    ])
  })

  it('改了之后再动就不再算已发送；签名只看步骤文字', () => {
    const sent = { ...addStep(emptyEdits(steps), 'x'), sent: true }
    expect(toggleMark(sent, 2, 'done').sent).toBe(false)
    expect(planSig(steps.map(s => ({ ...s, status: 'completed' as const })))).toBe(planSig(steps))
    expect(planSig([...steps, { text: '新的', status: 'pending' }])).not.toBe(planSig(steps))
  })

  it('发送期间又改了：发完不标已告诉 AI（新改的还没发）', () => {
    const read = (key: string): string =>
      renderToStaticMarkup(createElement(() => (usePlanEdits(key, steps)?.sent ? 'sent' : 'unsent')))
    const told = toggleMark(emptyEdits(steps), 1, 'done')
    setPlanEdits('s\np', told)
    setPlanEdits('s\np', toggleMark(told, 2, 'skipped'))
    markSent('s\np', told)
    expect(read('s\np')).toBe('unsent')
    setPlanEdits('s\nq', told)
    markSent('s\nq', told)
    expect(read('s\nq')).toBe('sent')
  })
})
