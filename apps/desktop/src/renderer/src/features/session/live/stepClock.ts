// 运行中的一步 / 两步之间等了多久（docs/ui/conversation-concise.md §7）：按这次打开应用里第一次看到它的时间算，
// 和「思考中 · 12s」一样只在内存里；重新加载窗口后从 0 开始数（引擎还没给工具调用记开始时间）。
import { useEffect, useState } from 'react'
import { useSessionVisible } from '../visibility'

const firstSeen = new Map<string, number>()
/** 记这么多条就丢掉最早的（运行中的步骤用完就不再看） */
const LIMIT = 500

/** key 第一次出现的时间；active 时每秒刷新一次，返回已经过了多久（毫秒）。key 为 null 时是 0 */
export function useSince(key: string | null, active: boolean): number {
  const now = useNow(active && !!key)
  if (!key) return 0
  let start = firstSeen.get(key)
  if (start === undefined) {
    start = Date.now()
    firstSeen.set(key, start)
    if (firstSeen.size > LIMIT) firstSeen.delete(firstSeen.keys().next().value!)
  }
  return Math.max(0, now - start)
}

/**
 * 没动静多久了（docs/ui/session-stall.md §2）：key 是这一轮的样子（quietModel.activityKey），每次变化都从 0 数。
 * 和 useSince 分开记：流式输出时 key 每个字都变，不能挤掉步骤计时的记录
 */
const quietSeen = new Map<string, number>()

export function quietFor(key: string, now: number): number {
  let start = quietSeen.get(key)
  if (start === undefined) {
    start = Date.now()
    quietSeen.set(key, start)
    if (quietSeen.size > 100) quietSeen.delete(quietSeen.keys().next().value!)
  }
  return Math.max(0, now - start)
}

// 同频的组件共用一个计时器。隐藏与卸载取消订阅，恢复时不等下次 tick。
const clocks = new Map<number, { stop: () => void; ticks: Set<(now: number) => void> }>()

export function watchClock(ms: number, tick: (now: number) => void): () => void {
  let clock = clocks.get(ms)
  if (!clock) {
    const ticks = new Set<(now: number) => void>()
    const update = () => {
      const now = Date.now()
      for (const cb of ticks) cb(now)
    }
    const timer = setInterval(update, ms)
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', update)
    const stop = (): void => {
      clearInterval(timer)
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', update)
    }
    clock = { stop, ticks }
    clocks.set(ms, clock)
  }
  clock.ticks.add(tick)
  tick(Date.now())
  return () => {
    if (clock.ticks.delete(tick) && !clock.ticks.size) {
      clock.stop()
      clocks.delete(ms)
    }
  }
}

export function useNow(active: boolean, ms = 1000): number {
  const [now, setNow] = useState(Date.now)
  const visible = useSessionVisible()
  useEffect(() => {
    if (active && visible) return watchClock(ms, setNow)
  }, [active, visible, ms])
  return now
}
