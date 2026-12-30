/** 诊断只在本机生效。revision 隔开开关、睡眠和恢复时迟到的通知。 */
export interface CaptureState {
  revision: number
  until: number
  paused: boolean
}

export const CAPTURE_MS = 10 * 60_000
export const REPORT_MS = 30_000
export const idleCapture: CaptureState = { revision: 0, until: 0, paused: false }

// 0–100 ms 按 0.25 ms 分桶，其后每翻倍分 32 桶。只存计数，分位数取桶的上界。
export class Durations {
  private readonly bins = new Uint32Array(401 + 32 * 16)
  private max = 0
  private count = 0
  private total = 0

  add(ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) return
    const bin = ms <= 100 ? Math.ceil(ms * 4) : 400 + Math.ceil(Math.log2(ms / 100) * 32)
    this.bins[Math.min(bin, this.bins.length - 1)]++
    this.count++
    this.total += ms
    this.max = Math.max(this.max, ms)
  }

  private percentile(fraction: number): number {
    let left = Math.ceil(this.count * fraction)
    for (let i = 0; i < this.bins.length - 1; i++) {
      left -= this.bins[i]
      if (left <= 0) return Math.min(this.max, i <= 400 ? i / 4 : 100 * 2 ** ((i - 400) / 32))
    }
    return this.max
  }

  summary() {
    const round = (n: number): number => Math.round(n * 100) / 100
    return {
      count: this.count,
      ...(this.count
        ? {
            mean: round(this.total / this.count),
            p50: round(this.percentile(0.5)),
            p95: round(this.percentile(0.95)),
            ...(this.count >= 1000 ? { p99: round(this.percentile(0.99)) } : {}),
            max: round(this.max),
          }
        : {}),
    }
  }
}
