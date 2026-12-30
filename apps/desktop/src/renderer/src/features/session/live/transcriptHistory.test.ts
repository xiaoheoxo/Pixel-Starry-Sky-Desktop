import { describe, expect, it } from 'vitest'
import { emptySnapshot, isSubagentWork, type Item, type SessionRecord, type EngineEvent } from '@pixelsky/protocol'
import { reduceSession, snapshotSelector } from '@/features/engine/itemStream'
import { buildHistory, transcriptHistory, visibleTurn, lastVisible } from './transcriptHistory'
import { turnWindow } from './currentStep'

const user = (id: string): Item => ({ kind: 'user', id, turnId: id, text: id, createdAt: 50 })
const stats = (id: string, model: string): Item =>
  ({ kind: 'turn_stats', id, usage: { durationMs: 25, models: { [model]: { input: 1, output: 1 } } } }) as Item
const file = (id: string): Item => ({ kind: 'file_change', id, status: 'completed', changes: [] })
const assistant: Item = { kind: 'assistant', id: 'a', text: 'reply', status: 'running' }
const delta = { type: 'item_delta', field: 'text', itemId: 'a', delta: '字' } as const
const snapshot = () =>
  emptySnapshot({ id: 's' } as SessionRecord, [
    user('u1'),
    file('f'),
    stats('s1', 'old'),
    user('u2'),
    stats('s2', 'old'),
    user('u3'),
    assistant,
  ])

describe('历史派生与增量订阅', () => {
  it('文本只改当前回复，不重建已完成轮次，跨帧合并后仍能取到最新文本', () => {
    let state = snapshot()
    const initial = transcriptHistory(state.items)
    for (let i = 0; i < 50; i++) state = reduceSession(state, delta)
    expect(transcriptHistory(state.items)).toBe(initial)
    expect(initial.ends.get('s2')).toBe(75)
    expect(initial.repeats).toEqual(new Set(['s2']))
    expect(initial.revisions).toEqual(new Map([['u1', 'f']]))
    expect(visibleTurn(state.items, 'u3', true).items.at(-1)).toEqual({ ...assistant, text: 'reply' + '字'.repeat(50) })
  })
  it('追加、插队、重连、同长度替换、截断、重置及撤销都与全量结果一致', () => {
    let s = snapshot()
    const original = s.items
    const update = (event: EngineEvent) => {
      s = reduceSession(s, event)
      expect(transcriptHistory(s.items)).toEqual(buildHistory(s.items))
      for (const box of [true, false]) {
        const visible = box ? s.items.filter(i => !isSubagentWork(i)) : s.items
        expect(lastVisible(s.items, box)).toEqual(visible.at(-1))
        for (const id of ['u3', 'unknown', null]) expect(visibleTurn(s.items, id, box)).toEqual(turnWindow(visible, id))
      }
    }
    update({ type: 'item_completed', item: stats('s2', 'new') })
    expect(transcriptHistory(s.items).repeats.size).toBe(0)
    update({ type: 'item_completed', item: { ...user('guide'), mode: 'guidance' } as Item })
    update({ type: 'item_completed', item: { ...user('continue'), reconnect: {} } as Item })
    expect(transcriptHistory(s.items).starts).toEqual([0, 3, 5])
    update({ type: 'item_completed', item: file('f2') })
    expect(transcriptHistory(s.items).revisions.get('u3')).toBe('f2')
    update({ type: 'item_completed', item: { ...file('f2'), subagent: 'agent' } as Item })
    expect(lastVisible(s.items, true)?.id).toBe('continue')
    update(delta)
    update({ type: 'items_truncated', fromItemId: 'guide' })
    update({ type: 'items_reset', items: original })
    update({ type: 'items_reset', items: original.map(i => (i.id === 'u2' ? file('replacement') : i)) })
    expect(transcriptHistory(s.items).starts).toEqual([0, 5])
    update({ type: 'items_reset', items: original })
    expect(transcriptHistory(s.items).starts).toEqual([0, 3, 5])
  })
  it('分屏各自实时更新，隐藏会话仍见审批、重置、删除，重新显示后立刻读到最新内容', () => {
    const snapshots = { s: snapshot(), b: snapshot() }
    const a = snapshotSelector('s', true),
      b = snapshotSelector('b', true),
      hidden = snapshotSelector('s', false)
    const state = { snapshots }
    const before = hidden(state)
    for (let i = 0; i < 100; i++) {
      snapshots.s = reduceSession(snapshots.s, delta)
      snapshots.b = reduceSession(snapshots.b, delta)
      expect(a(state)).toBe(snapshots.s)
      expect(b(state)).toBe(snapshots.b)
      expect(hidden(state)).toBe(before)
    }
    expect(snapshotSelector('s', true)(state)).toBe(snapshots.s)
    snapshots.s = reduceSession(snapshots.s, { type: 'approval_request', request: { requestId: 'q' } } as EngineEvent)
    expect(hidden(state)?.pending[0].requestId).toBe('q')
    snapshots.s = reduceSession(snapshots.s, { type: 'items_reset', items: [] })
    expect(hidden(state)?.items).toEqual([])
    expect(hidden({ snapshots: {} })).toBeNull()
  })
})
