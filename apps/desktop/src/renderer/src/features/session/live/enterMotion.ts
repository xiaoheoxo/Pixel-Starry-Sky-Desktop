// 对话里新出现的条目淡入并上移一点（docs/ui/motion-v2.md §2）。
// 按条目 id 判断「新」：打开会话时已有的、往上翻补出来的、展开执行块露出来的都是旧 id，不动；
// 只有这次看着它出现的才动。一次来太多（切查看模式、重连补了一批）不动
import { useLayoutEffect, useRef, type RefObject } from 'react'
import type { Item, QueuedMessage, SessionSnapshot } from '@pixelsky/protocol'
import { EASE_OUT, enterIn, motionEnabled } from '@/features/panes/motion'

/** 一次新出现超过这么多条就不动 */
export const ENTER_MAX = 6
export const ENTER_MS = 160
export const ENTER_RISE = 6

/** 这次接在末尾新出现的条目 id：上次最后一条已知条目之后的；上次是 null（刚打开）时没有新的。往前补的更早的不算 */
export function newItemIds(prev: ReadonlySet<string> | null, items: readonly Item[]): string[] {
  if (!prev) return []
  const last = items.findLastIndex(i => prev.has(i.id))
  // 一条都对不上（整批换掉了，比如同一个视图换了会话）：不是接着出现的
  if (last < 0 && prev.size > 0) return []
  return items.slice(last + 1).map(i => i.id)
}

/** 只移动已排好版的消息行。长消息少移动一些，起点不越过滚动区底部。 */
function sendIn(row: Element): Animation | null {
  const scroller = row.closest('.conversation-scroller')
  if (!scroller || typeof row.animate !== 'function') return null
  const box = row.getBoundingClientRect()
  const view = scroller.getBoundingClientRect()
  if (!box.height || box.top >= view.bottom || box.bottom <= view.top) return null
  const rise = Math.max(0, Math.min(box.height > 95 ? 108 : 560, view.bottom - box.bottom - 6))
  return row.animate(
    [
      { opacity: 0, transform: `translateY(${rise}px)`, easing: EASE_OUT },
      { opacity: 1, offset: 0.33 },
      { transform: 'translateY(-3px)', offset: 0.74, easing: EASE_OUT },
      { opacity: 1, transform: 'none' },
    ],
    { duration: 550 },
  )
}

/** 读出来的第一批都算已有的，不动；换了会话从头算。 */
export function useEnterNewItems(
  root: RefObject<HTMLElement | null>,
  snapshot: SessionSnapshot | null,
  starting: readonly QueuedMessage[],
): void {
  const scope = snapshot?.record.id
  const items = snapshot?.items
  const queue = snapshot?.queue
  const seen = useRef<Set<string> | null>(null)
  const seenScope = useRef(scope)
  // 直接发送时，启动占位和正式消息用同一个 id。null 表示已经显示过，不再播放。
  const pending = useRef(new Map<string, Animation | null>())
  useLayoutEffect(() => {
    if (seenScope.current !== scope) {
      seenScope.current = scope
      seen.current = null
      pending.current.clear()
    }
    if (!items) return
    const fresh = newItemIds(seen.current, items)
    const el = root.current
    const play = !!seen.current && fresh.length + starting.length <= ENTER_MAX && !document.hidden && motionEnabled()
    // 排队、派发只会改队列，没必要为它们重建整段历史的 id 集合。
    if (!seen.current || seen.current.size !== items.length || fresh.length)
      seen.current = new Set(items.map(i => i.id))
    for (const q of starting) {
      if (pending.current.has(q.id)) continue
      const row = play && el?.querySelector(`[data-starting-message="${CSS.escape(q.id)}"]`)
      pending.current.set(q.id, row ? sendIn(row) : null)
    }
    if (play && el) {
      for (const id of fresh) {
        const row = el.querySelector(`[data-search-item="${CSS.escape(id)}"]`)
        if (!row || typeof row.animate !== 'function') continue
        if (pending.current.has(id)) {
          // 引擎很快时，直接把还在跑的动画移到正式行，保留当前进度。
          const anim = pending.current.get(id)
          if (anim?.playState === 'running' && anim.effect instanceof KeyframeEffect) anim.effect.target = row
        } else if (row.hasAttribute('data-current-user')) {
          sendIn(row)
        } else {
          enterIn(row, ENTER_MS, ENTER_RISE)
        }
      }
    }
    // 队列切到 running 可能比正式条目早到一帧。
    for (const id of pending.current.keys()) {
      const queued = queue?.find(q => q.id === id)
      if (seen.current.has(id) || !queued || (queued.status !== 'running' && !starting.includes(queued))) {
        pending.current.delete(id)
      }
    }
    // 只在条目数、队列或会话变化时比，流式文字更新不重播。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items?.length, scope, starting, queue])
}
