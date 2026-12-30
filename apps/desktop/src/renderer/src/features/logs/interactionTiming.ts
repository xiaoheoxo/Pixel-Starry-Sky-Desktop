import { Durations } from '../../../../shared/performance'

/** 只保留到下一帧的时间点和输入种类，绝不保存事件对象或文本。 */
export class InteractionTiming {
  private readonly frames = new Durations()
  private readonly input = new Durations()
  private readonly composition = new Durations()
  private readonly long = new Durations()
  private readonly pending: { at: number; composing: boolean }[] = []
  private lastFrame?: number
  private readonly counts = { received: 0, skipped: 0, over50: 0, over100: 0, over200: 0 }

  event(at: number, composing: boolean): void {
    this.counts.received++
    if (this.pending.length >= 256 || !Number.isFinite(at) || at < 0) this.counts.skipped++
    else this.pending.push({ at, composing })
  }

  frame(now: number): void {
    if (this.lastFrame !== undefined) this.frames.add(now - this.lastFrame)
    this.lastFrame = now
    for (const { at, composing } of this.pending) {
      if (now < at) this.counts.skipped++
      else (composing ? this.composition : this.input).add(now - at)
    }
    this.pending.length = 0
  }

  resetFrame(): void {
    this.lastFrame = undefined
    this.counts.skipped += this.pending.length
    this.pending.length = 0
  }

  longTask(ms: number): void {
    if (ms < 50 || !Number.isFinite(ms)) return
    this.long.add(ms)
    this.counts.over50++
    if (ms >= 100) this.counts.over100++
    if (ms >= 200) this.counts.over200++
  }

  summary() {
    const frames = this.frames.summary()
    return {
      ...this.counts,
      pending: this.pending.length,
      frameMs: frames,
      inputToFrameMs: this.input.summary(),
      compositionToFrameMs: this.composition.summary(),
      longTaskMs: this.long.summary(),
      ...(frames.mean ? { fps: Math.round(1000 / frames.mean) } : {}),
    }
  }
}

/** 探针按最短往返的中点校准。只比较各自时钟经过的时间，单程值是估计，包含传输。 */
export class ProbeTiming {
  private readonly roundTrip = new Durations()
  private readonly request = new Durations()
  private readonly reply = new Durations()
  private anchor?: { mid: number; main: number; rtt: number }
  private failed = 0

  add(sent: number, main: number, received: number): void {
    const rtt = received - sent
    if (!Number.isFinite(main) || !Number.isFinite(rtt) || rtt < 0) return this.missed()
    this.roundTrip.add(rtt)
    if (!this.anchor || rtt < this.anchor.rtt) this.anchor = { mid: sent + rtt / 2, main, rtt }
    const delay = Math.max(0, Math.min(rtt, main - this.anchor.main - (sent - this.anchor.mid)))
    this.request.add(delay)
    this.reply.add(rtt - delay)
  }

  missed(): void {
    this.failed++
  }

  summary() {
    return {
      probeFailures: this.failed,
      calibrationRttMs: this.anchor?.rtt,
      probeMs: this.roundTrip.summary(),
      queueEstimateMs: this.request.summary(),
      deliveryEstimateMs: this.reply.summary(),
    }
  }
}
