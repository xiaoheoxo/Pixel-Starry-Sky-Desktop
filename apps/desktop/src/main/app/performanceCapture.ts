import { CAPTURE_MS, Durations, idleCapture, REPORT_MS, type CaptureState } from '../../shared/performance'
import { IpcTiming, setIpcTiming } from '../ipc/timing'

type Reason = 'start' | 'periodic' | 'suspend' | 'resume' | 'stop' | 'expired' | 'shutdown'

/** 一次手动采样只存在于当前进程，按 30 秒输出累计分布。睡眠跨过截止时间也不能续期。 */
export class PerformanceCapture {
  private current = idleCapture
  private timing?: IpcTiming
  private lag?: Durations
  private beat?: NodeJS.Timeout
  private report?: NodeJS.Timeout
  private deadline?: NodeJS.Timeout

  constructor(
    private readonly broadcast: (state: CaptureState) => void,
    private readonly write: (fields: Record<string, unknown>) => void,
  ) {}

  state(on?: boolean): CaptureState {
    if (this.current.until && Date.now() >= this.current.until) this.stop('expired')
    if (on === false) this.stop('stop')
    if (on === true && !this.current.until) {
      this.current = { revision: this.current.revision + 1, until: Date.now() + CAPTURE_MS, paused: false }
      this.deadline = setTimeout(() => this.stop('expired'), CAPTURE_MS).unref()
      this.startBeat()
      this.report = setInterval(() => this.record('periodic'), REPORT_MS).unref()
      this.record('start')
      this.broadcast(this.current)
    }
    return this.current
  }

  private startBeat(): void {
    this.timing = new IpcTiming()
    setIpcTiming(this.timing)
    const lag = (this.lag = new Durations())
    const interval = 20
    let expected = performance.now() + interval
    this.beat = setInterval(() => {
      const now = performance.now()
      lag.add(Math.max(0, now - expected))
      expected = now + interval
    }, interval).unref()
  }

  private record(reason: Reason): void {
    if (this.current.paused && reason === 'periodic') return
    try {
      this.write({ reason, ...this.current, lagMs: this.lag?.summary(), ipc: this.timing?.summary() })
    } catch {
      // 采样失败不能妨碍关闭、退出或正常 IPC。
    }
  }

  pause(paused: boolean): void {
    const state = this.state()
    if (!state.until || state.paused === paused) return
    this.current = { ...state, revision: state.revision + 1, paused }
    if (paused) this.finishSegment('suspend')
    else {
      this.startBeat()
      this.record('resume')
    }
    this.broadcast(this.current)
  }

  private finishSegment(reason: Reason): void {
    clearInterval(this.beat)
    setIpcTiming()
    this.record(reason)
    this.timing = undefined
    this.lag = undefined
  }

  stop(reason: 'stop' | 'expired' | 'shutdown'): void {
    if (!this.current.until) return
    clearTimeout(this.deadline)
    clearInterval(this.report)
    this.finishSegment(reason)
    this.current = { ...idleCapture, revision: this.current.revision + 1 }
    if (reason !== 'shutdown') this.broadcast(this.current)
  }
}
