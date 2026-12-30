// 一个会话在手机上的状态：快照 + 按 seq 应用的事件（和桌面渲染层 features/engine/store 的做法一样）。
// 纯函数部分在这里测试（session.test.ts），React 钩子在 hooks.ts。
import { reduce, type EngineEvent, type Item, type SessionSnapshot } from '@pixelsky/protocol'

type PhoneEvent = EngineEvent & { truncated?: string[] }

export interface SessionView {
  snapshot: SessionSnapshot | null
  seq: number
  /** 还有更早的条目时，向上翻页用的 id */
  before: string | null
  /** 被截断过的条目（显示「查看完整」） */
  truncated: string[]
  /** 快照还没到时先存下来的事件 */
  buffer: { seq: number; event: PhoneEvent }[]
  /** 已取过详情，仍然超出手机能显示的范围 */
  limited: string[]
  /** seq 接不上或回退越过了当前页，需要重新打开 */
  stale: boolean
}

export const emptyView = (): SessionView => ({
  snapshot: null,
  seq: 0,
  before: null,
  truncated: [],
  limited: [],
  buffer: [],
  stale: false,
})

export interface Tail {
  snapshot: SessionSnapshot
  seq: number
  before: string | null
  truncated: string[]
}

function mark(ids: string[], id: string, add: boolean): string[] {
  if (ids.includes(id) === add) return ids
  return add ? [...ids, id] : ids.filter(x => x !== id)
}

function applyOne(view: SessionView, seq: number, event: PhoneEvent): SessionView {
  if (seq <= view.seq) return view
  if (seq !== view.seq + 1) return { ...view, stale: true }
  const snapshot = reduce(view.snapshot!, event)
  if (event.type === 'items_truncated') {
    // 有前页时，回退点在窗口外或正好删掉首条，旧游标和整页内容都已失效。
    if (view.before !== null && (snapshot === view.snapshot || snapshot.items.length === 0))
      return { ...emptyView(), seq: view.seq, stale: true }
    const kept = new Set(snapshot.items.map(item => item.id))
    return {
      ...view,
      seq,
      snapshot,
      truncated: view.truncated.filter(id => kept.has(id)),
      limited: view.limited.filter(id => kept.has(id)),
    }
  }
  if (event.type === 'items_reset')
    return { ...view, seq, snapshot, before: null, truncated: event.truncated ?? [], limited: [] }
  if (event.type === 'item_started' || event.type === 'item_completed') {
    const { id, cutChars } = event.item
    const cut = !!event.truncated?.includes(id) || cutChars !== undefined
    return { ...view, seq, snapshot, truncated: mark(view.truncated, id, cut), limited: mark(view.limited, id, false) }
  }
  if (event.type === 'item_delta' && event.truncated?.includes(event.itemId) && snapshot !== view.snapshot)
    return { ...view, seq, snapshot, truncated: mark(view.truncated, event.itemId, true) }
  return { ...view, seq, snapshot }
}

/** 收到会话事件 */
export function applyEvent(view: SessionView, seq: number, event: PhoneEvent): SessionView {
  if (view.stale) return view
  if (!view.snapshot) return { ...view, buffer: [...view.buffer, { seq, event }] }
  return applyOne(view, seq, event)
}

/** 快照到了：替换，再补上之前存下的、seq 更大的事件 */
export function applyTail(view: SessionView, tail: Tail): SessionView {
  let next: SessionView = {
    snapshot: tail.snapshot,
    seq: tail.seq,
    before: tail.before,
    truncated: tail.truncated,
    limited: [],
    buffer: [],
    stale: false,
  }
  for (const b of [...view.buffer].sort((a, c) => a.seq - c.seq)) {
    next = applyOne(next, b.seq, b.event)
    if (next.stale) break
  }
  return next
}

/** 向上翻页：更早的条目接在前面（按 id 去重） */
export function prependOlder(view: SessionView, older: Tail, before: string): SessionView {
  if (!view.snapshot || view.stale || view.before !== before) return view
  const have = new Set(view.snapshot.items.map(i => i.id))
  const items = [...older.snapshot.items.filter(i => !have.has(i.id)), ...view.snapshot.items]
  return {
    ...view,
    snapshot: { ...view.snapshot, items },
    before: older.before,
    truncated: [...older.truncated.filter(id => !have.has(id)), ...view.truncated],
  }
}

/** 点了「查看完整」：换成完整的那一条 */
export function replaceItem(view: SessionView, item: Item, truncated: boolean, expected?: Item): SessionView {
  if (!view.snapshot || view.stale) return view
  const current = view.snapshot.items.find(i => i.id === item.id)
  if (!current || (expected && current !== expected)) return view
  return {
    ...view,
    snapshot: { ...view.snapshot, items: view.snapshot.items.map(i => (i.id === item.id ? item : i)) },
    truncated: mark(view.truncated, item.id, truncated),
    limited: mark(view.limited, item.id, truncated),
  }
}
