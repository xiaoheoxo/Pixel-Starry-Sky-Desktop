import type { LogBridge } from '../../../../preload/log'
import { REPORT_MS, type CaptureState } from '../../../../shared/performance'
import { InteractionTiming, ProbeTiming } from './interactionTiming'

type Bridge = Pick<LogBridge, 'profile' | 'onProfile' | 'probe' | 'roundTrips' | 'write'>

function sample(log: Bridge, state: CaptureState): () => void {
  const interactions = new InteractionTiming()
  const probes = new ProbeTiming()
  let frame: number | undefined
  let running = true
  let probing = false
  let visibility = 0
  let visibleAt = performance.now()
  const report = (final = false): void => {
    log.write('info', 'performance-renderer', {
      ...state,
      final,
      ...interactions.summary(),
      ...probes.summary(),
      roundTripMs: log.roundTrips(),
      hidden: document.hidden,
      scale: window.devicePixelRatio,
      width: window.innerWidth,
      height: window.innerHeight,
      longTasksSupported: !!observer,
    })
  }
  const probe = async (): Promise<void> => {
    if (probing || document.hidden || !running) return
    probing = true
    const generation = visibility
    const sent = performance.now()
    try {
      const main = await log.probe()
      if (generation === visibility && running) probes.add(sent, main, performance.now())
    } catch {
      if (generation === visibility && running) probes.missed()
    } finally {
      probing = false
    }
  }
  const next = (): void => {
    if (!running || document.hidden) return
    interactions.frame(performance.now())
    frame = requestAnimationFrame(next)
  }
  const visible = (): void => {
    visibility++
    interactions.resetFrame()
    if (frame !== undefined) cancelAnimationFrame(frame)
    if (!document.hidden) {
      visibleAt = performance.now()
      frame = requestAnimationFrame(next)
      void probe()
    }
  }
  const input = (event: Event): void => {
    if (!document.hidden) interactions.event(event.timeStamp, event.type === 'compositionupdate')
  }
  const longTasks = (entries: PerformanceEntry[]): void => {
    if (document.hidden) return
    for (const entry of entries) if (entry.startTime >= visibleAt) interactions.longTask(entry.duration)
  }
  const observer =
    typeof PerformanceObserver !== 'undefined' && PerformanceObserver.supportedEntryTypes?.includes('longtask')
      ? new PerformanceObserver(list => longTasks(list.getEntries()))
      : undefined
  observer?.observe({ type: 'longtask' })
  document.addEventListener('visibilitychange', visible)
  window.addEventListener('input', input, true)
  window.addEventListener('compositionupdate', input, true)
  visible()
  const heartbeat = window.setInterval(() => void probe(), 1000)
  const interval = window.setInterval(() => report(), REPORT_MS)
  const stop = (): void => {
    if (!running) return
    running = false
    if (frame !== undefined) cancelAnimationFrame(frame)
    window.clearInterval(interval)
    window.clearInterval(heartbeat)
    window.clearTimeout(deadline)
    document.removeEventListener('visibilitychange', visible)
    window.removeEventListener('input', input, true)
    window.removeEventListener('compositionupdate', input, true)
    if (observer) {
      longTasks(observer.takeRecords())
      observer.disconnect()
    }
    interactions.resetFrame()
    report(true)
  }
  const deadline = window.setTimeout(stop, Math.max(0, state.until - Date.now()))
  return stop
}

/** 默认只订阅开关。重载时补查一次，旧查询不能重开已经停止的采样。 */
export function installPerformanceCapture(log: Bridge | undefined = window.pixelsky?.log): () => void {
  if (!log?.onProfile) return () => {}
  let revision = -1
  let stop: (() => void) | undefined
  const change = (state: CaptureState): void => {
    if (state.revision <= revision) return
    revision = state.revision
    stop?.()
    stop = !state.paused && state.until > Date.now() ? sample(log, state) : undefined
  }
  const off = log.onProfile(change)
  void log.profile().then(change, () => {})
  const remove = (): void => {
    revision = Infinity
    off()
    stop?.()
    window.removeEventListener('pagehide', remove)
  }
  window.addEventListener('pagehide', remove)
  return remove
}
