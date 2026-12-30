import { describe, expect, it } from 'vitest'
import { emptySnapshot, type EngineEvent, type Item, type SessionRecord } from '@pixelsky/protocol'
import { applyEvent, applyTail, emptyView, prependOlder, replaceItem, type Tail } from './session'
import { groupTasks, taskTitle } from './tasks'
import samples from '../../../app/test/fixtures/phone_session.json'

const record = { id: 's1', title: 't' } as SessionRecord
const assistant = (id: string, text: string): Item => ({ kind: 'assistant', id, text, status: 'completed' })
const tail = (items: Item[], seq: number, before: string | null = null): Tail => ({
  snapshot: emptySnapshot(record, items),
  seq,
  before,
  truncated: [],
})
const started = (id: string): EngineEvent => ({ type: 'item_started', item: assistant(id, '') }) as EngineEvent
const delta = (id: string, text: string): EngineEvent =>
  ({ type: 'item_delta', itemId: id, field: 'text', delta: text }) as EngineEvent

describe('session view', () => {
  it.each(samples)('实时与重开、翻页、详情、重置一致，输出 $length 字符', r => {
    const event = r.event as EngineEvent
    const buffered = applyEvent(emptyView(), 8, event)
    const v = applyTail(buffered, tail([], 7, 'cmd'))
    expect(v.truncated).toEqual(r.tailCuts)
    const preview = v.snapshot!.items[0]
    const full = { ...r.event.item, output: 'x'.repeat(r.detailLength) } as Item
    const got = replaceItem(v, full, r.detailCut, preview)
    expect(got.limited).toEqual(r.detailCut ? ['cmd'] : [])
    const page = prependOlder(got, { ...tail([assistant('a', 'earlier'), preview], 8), truncated: ['cmd'] }, 'cmd')
    expect(page.truncated).toEqual(got.truncated)
    expect(page.snapshot!.items.at(-1)).toBe(full)
    const reset = applyEvent(page, 9, { type: 'items_reset', items: [preview], truncated: r.tailCuts })
    expect(reset.limited).toEqual([])
    expect(reset.truncated).toEqual(r.tailCuts)
    const next = applyEvent(reset, 10, { type: 'item_completed', item: assistant('cmd', 'new') })
    expect(next.truncated).toEqual([])
    expect(replaceItem(next, full, r.detailCut, preview)).toBe(next)
  })
  it('buffers events until the snapshot arrives, then replays only newer ones', () => {
    let v = emptyView()
    v = applyEvent(v, 5, started('a'))
    v = applyEvent(v, 6, delta('a', '你好'))
    v = applyTail(v, tail([], 5))
    expect(v.seq).toBe(6)
    // seq 5 已经包含在快照里，不会重复加；6 补上了，但快照里没有 a，所以 delta 被丢（和桌面一致）
    v = applyEvent(v, 7, started('b'))
    v = applyEvent(v, 8, delta('b', '世界'))
    expect(v.snapshot!.items.map(i => (i as { text: string }).text)).toEqual(['世界'])
    expect(v.seq).toBe(8)
  })

  it('ignores duplicates and marks a gap as stale', () => {
    let v = applyTail(emptyView(), tail([assistant('a', 'x')], 3))
    v = applyEvent(v, 3, delta('a', 'dup'))
    expect((v.snapshot!.items[0] as { text: string }).text).toBe('x')
    v = applyEvent(v, 5, delta('a', 'skip'))
    expect(v.stale).toBe(true)
    expect(applyEvent(v, 6, delta('a', 'more'))).toBe(v)
  })

  const all = Array.from({ length: 72 }, (_, i) => assistant(`i${i}`, '消息'))
  const page = { ...tail(all.slice(12), 100, 'i12'), truncated: ['i12', 'i71'] }
  const rewind = (fromItemId: string): EngineEvent => ({ type: 'items_truncated', fromItemId })

  it.each(['i3', 'i12'])('回退到 %s 使尾页和旧的翻页请求失效，重取后只保留剩余消息', id => {
    const v = applyEvent(applyTail(emptyView(), page), 101, rewind(id))
    expect(v).toMatchObject({ stale: true, snapshot: null, before: null, truncated: [], seq: 100 })
    const fresh = applyTail(
      v,
      tail(
        all.slice(
          0,
          all.findIndex(i => i.id === id),
        ),
        101,
      ),
    )
    expect(prependOlder(fresh, tail(all.slice(0, 12), 100), 'i12')).toBe(fresh)
    expect(fresh.stale).toBe(false)
    expect(fresh.snapshot!.items.at(-1)?.id).toBe(id === 'i3' ? 'i2' : 'i11')
    expect(applyEvent(fresh, 102, started('new')).snapshot!.items.at(-1)?.id).toBe('new')
  })

  it('缓存中出现跨页回退就停止回放，已包含回退的快照忽略旧事件', () => {
    let queued = applyEvent(emptyView(), 102, started('late'))
    queued = applyEvent(queued, 101, rewind('i3'))
    expect(applyTail(queued, page)).toMatchObject({ stale: true, snapshot: null, buffer: [] })
    const fresh = applyTail(queued, tail(all.slice(0, 3), 101))
    expect(fresh.snapshot!.items.map(i => i.id)).toEqual(['i0', 'i1', 'i2', 'late'])
  })

  it('同页回退只移除撤回的内容和截断标记，完整视图缺少目标时保持幂等', () => {
    const v = applyEvent(applyTail(emptyView(), page), 101, rewind('i14'))
    expect(v).toMatchObject({ stale: false, seq: 101, before: 'i12', truncated: ['i12'] })
    expect(v.snapshot!.items.map(i => i.id)).toEqual(['i12', 'i13'])
    const full = prependOlder(v, tail(all.slice(0, 12), 101), 'i12')
    expect(applyEvent(full, 102, rewind('i14'))).toEqual({ ...full, seq: 102 })
    expect(applyEvent(full, 102, rewind('i3')).snapshot!.items).toEqual(all.slice(0, 3))
  })

  it('prepends older items without duplicates and swaps in full items', () => {
    let v = applyTail(emptyView(), { ...tail([assistant('c', 'c')], 1, 'c'), truncated: ['c'] })
    v = prependOlder(v, tail([assistant('a', 'a'), assistant('b', 'b'), assistant('c', 'old')], 1), 'c')
    expect(v.snapshot!.items.map(i => i.id)).toEqual(['a', 'b', 'c'])
    expect(v.before).toBeNull()
    v = replaceItem(v, assistant('c', 'full'), false)
    expect((v.snapshot!.items[2] as { text: string }).text).toBe('full')
    expect(v.truncated).toEqual([])
  })
})

describe('task groups', () => {
  const s = (id: string, state: string, updatedAt: number, archivedAt: number | null = null) =>
    ({ record: { id, title: id === 'x' ? '  ' : id, updatedAt, archivedAt }, state }) as never
  it('splits waiting, running and recent, newest first, without archived', () => {
    const g = groupTasks([
      s('a', 'idle', 1),
      s('b', 'waiting', 2),
      s('c', 'running', 3),
      s('d', 'starting', 4),
      s('e', 'idle', 5),
      s('f', 'idle', 9, 1),
    ])
    expect(g.waiting.map(x => x.record.id)).toEqual(['b'])
    expect(g.running.map(x => x.record.id)).toEqual(['d', 'c'])
    expect(g.recent.map(x => x.record.id)).toEqual(['e', 'a'])
    expect(taskTitle(s('x', 'idle', 1))).toBe('未命名会话')
  })
})
