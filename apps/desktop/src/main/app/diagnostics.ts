import { app, powerMonitor } from 'electron'
import { codexScanStats, logger } from '@pixelsky/engine'
import { grepStats } from '../core/workspace-grep'
import * as ipc from '../ipc/guard'
import type { AppContext } from './context'
import { PerformanceCapture } from './performanceCapture'

export function initDiagnostics(ctx: AppContext): void {
  const log = logger('perf')
  const capture = new PerformanceCapture(
    state => ctx.events.broadcast('log:profileChanged', state),
    fields =>
      log.info('performance-main', {
        ...fields,
        version: app.getVersion(),
        platform: process.platform,
        arch: process.arch,
        mainHeapMb: Math.round(process.memoryUsage().heapUsed / 1048576),
        engine: ctx.engine?.memoryStats(),
        history: ctx.engine?.historyStats(),
        codex: codexScanStats(),
        grep: grepStats(),
      }),
  )
  ipc.handle('log:profile', (_event, on?: unknown) => capture.state(typeof on === 'boolean' ? on : undefined))
  // 独立的轻量探针。用两端各自的单调时钟估算排队、交付，不给实际调用附加参数。
  ipc.handle('log:probe', () => performance.now())
  const suspend = (): void => capture.pause(true)
  const resume = (): void => capture.pause(false)
  powerMonitor.on('suspend', suspend)
  powerMonitor.on('resume', resume)
  ctx.lifecycle.onShutdown(() => {
    powerMonitor.off('suspend', suspend)
    powerMonitor.off('resume', resume)
    capture.stop('shutdown')
  })
}
