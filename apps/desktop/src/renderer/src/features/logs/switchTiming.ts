// 只追踪当前操作。id 只在内存里比对，不把会话、路径或错误文本交给日志。
import type { LogBridge } from '../../../../preload/log'
import type { AppMode } from '@/features/coding/types'

const SLOW_MS = 100
const TIMEOUT_MS = 15_000
const BATCH_SIZE = 32
type Outcome = 'success' | 'cancelled' | 'timeout' | 'failed'
type Attempt = {
  target: string
  mode: AppMode
  op: string
  start: number
  cached: boolean
  cold?: boolean
  commit?: number
  ready?: number
  items?: number
  timer: ReturnType<typeof setTimeout>
  frame?: number
  paint?: ReturnType<typeof setTimeout>
}

// 只在操作发起时关联输入，提交和等快照不再受这一秒的限制。
export const switchStart = (now: number, input: number): number | null => (now - input <= 1_000 ? input : null)

const round = Math.round
export function createSwitchTiming(log: Pick<LogBridge, 'write'>, enabled: boolean) {
  let current: Attempt | undefined
  let batch = 0
  let flushTimer: ReturnType<typeof setTimeout> | undefined
  const counts = { started: 0, success: 0, cancelled: 0, failed: 0, timeout: 0, missing: 0, dropped: 0 }
  const samples: Record<string, unknown>[] = []
  function flush(): void {
    if (flushTimer === undefined) return
    clearTimeout(flushTimer)
    flushTimer = undefined
    log.write('info', 'session-switch', {
      scenario: 'session-switch',
      batch: ++batch,
      ...counts,
      inFlight: current ? 1 : 0,
      size: samples.length,
      samples: samples.splice(0),
    })
  }
  function schedule(): void {
    if (enabled) flushTimer ??= setTimeout(flush, 10_000)
  }
  function finish(outcome: Outcome): void {
    const a = current
    if (!a) return
    current = undefined
    clearTimeout(a.timer)
    clearTimeout(a.paint)
    if (a.frame !== undefined) cancelAnimationFrame(a.frame)
    const elapsed = performance.now() - a.start
    const totalMs = round(elapsed)
    const fields = {
      totalMs,
      cold: a.cold,
      items: a.items,
      commitMs: a.commit === undefined ? undefined : round(a.commit - a.start),
      loadMs: a.cached || a.ready === undefined || a.commit === undefined ? undefined : round(a.ready - a.commit),
    }
    if (outcome === 'success' && elapsed >= SLOW_MS) log.write('warn', '切换会话慢', fields)
    if (!enabled) return
    counts[outcome]++
    if (a.commit === undefined || a.ready === undefined) counts.missing++
    if (samples.length === BATCH_SIZE) {
      samples.shift()
      counts.dropped++
    }
    samples.push({
      op: a.op,
      mode: a.mode,
      outcome,
      visible: !document.hidden,
      path: !a.cached ? 'load' : a.cold === undefined ? 'unknown' : a.cold ? 'remount' : 'mounted',
      ...fields,
      readyMs: a.ready === undefined ? undefined : round(a.ready - a.start),
      frameMs: outcome === 'success' ? totalMs : undefined,
    })
    schedule()
  }
  return {
    start(target: string | null, mode: AppMode, cached: boolean, start: number | null): void {
      finish('cancelled')
      if (!target || start === null) return
      current = {
        target,
        mode,
        start,
        cached,
        op: enabled ? crypto.randomUUID().slice(0, 8) : '',
        timer: setTimeout(() => finish('timeout'), Math.max(0, TIMEOUT_MS - (performance.now() - start))),
      }
      counts.started++
      schedule()
      if (document.hidden) finish('cancelled')
    },
    commit(target: string, mode: AppMode, cold: boolean, items: number | undefined): void {
      const a = current
      if (!a || a.target !== target || a.mode !== mode || a.ready !== undefined) return
      a.cold ??= cold
      a.commit ??= performance.now()
      if (items === undefined) return
      // 快照已进入 React 提交，作为首次可交互的近似值。帧后任务也是近似，不代表屏幕已显示。
      a.ready = performance.now()
      a.items = items
      a.frame = requestAnimationFrame(() => {
        if (a !== current) return
        a.paint = setTimeout(() => {
          if (a === current) finish(document.hidden ? 'cancelled' : 'success')
        })
      })
    },
    fail(target: string | null): void {
      if (current?.target === target) finish('failed')
    },
    leave(target: string, mode: AppMode): void {
      if (current?.target === target && current.mode === mode) finish('cancelled')
    },
    cancel(): void {
      finish('cancelled')
    },
    flush,
  }
}

let lastInput = -Infinity
let monitor: ReturnType<typeof createSwitchTiming> | undefined

/** 欢迎页发第一条消息后换成会话标签，不算切换。 */
export function forgetInput(): void {
  lastInput = -Infinity
}

export function installInputClock(): void {
  const bridge = window.pixelsky?.log
  if (!bridge) return
  let enabled = true
  try {
    enabled = localStorage.getItem('pixelsky.switchTiming') !== 'off'
  } catch {}
  monitor = createSwitchTiming(bridge, enabled)
  const note = (e: Event): void => {
    lastInput = e.timeStamp
  }
  window.addEventListener('pointerdown', note, { capture: true, passive: true })
  window.addEventListener('keydown', note, { capture: true, passive: true })
  const stop = (): void => {
    monitor?.cancel()
    monitor?.flush()
    forgetInput()
  }
  window.addEventListener('pagehide', stop)
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stop()
  })
}

export function beginSessionSwitch(id: string | null, mode: AppMode, cached: boolean): void {
  monitor?.start(id, mode, cached, switchStart(performance.now(), lastInput))
}
export function failSessionSwitch(id: string | null): void {
  monitor?.fail(id)
}
export function cancelSessionSwitch(): void {
  monitor?.cancel()
}
export function leaveSessionSwitch(id: string, mode: AppMode): void {
  monitor?.leave(id, mode)
}
export function noteSessionSwitch(id: string, mode: AppMode, cold: boolean, items: number | undefined): void {
  monitor?.commit(id, mode, cold, items)
}
