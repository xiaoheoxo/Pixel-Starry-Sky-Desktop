import { outputSpeed, SPEED_MIN_GEN_MS, TokenEstimate, type RouteProgress } from '@pixelsky/protocol'

const REPORT_MS = 250
const MIN_STREAM_MS = 2000
const MAX_SPEED = 10_000

/** 每个宿主按引擎、来源、模型学习。只记成功请求的字节和实际用量，不保存正文。 */
export type OutputRates = Map<string, { bytes: number; tokens: number; count: number }>

export class LiveOutput {
  private request: {
    rate: number | null
    previousSamples: number[]
    bytes: number
    estimate: TokenEstimate
    tokens: number
    first: number | null
    last: number
  } | null = null
  private completed = 0
  private approximate = false
  private unreported = { genMs: 0, genOutput: 0 }
  private measuredSpeed: number | null = null
  private tools = new Set<string>()
  private lastReport = 0
  private timer?: NodeJS.Timeout
  private closed = false
  progress: RouteProgress

  constructor(
    turnId: string,
    private readonly source: string,
    private readonly rates: OutputRates,
    private readonly send: (progress: RouteProgress) => void,
  ) {
    this.progress = { turnId, phase: 'waiting', output: null, estimated: false, speed: null, samples: [] }
  }

  begin(model: string): void {
    if (this.closed) return
    if (this.request) this.finish('', 0, 0)
    // 同一请求的换算比例固定，并行请求刚好积累够样本时，也不让正在显示的计数跳变。
    const sample = this.rates.get(this.source + model)
    const rate = sample && sample.count >= 3 ? sample.tokens / sample.bytes : null
    this.request = {
      rate,
      previousSamples: this.progress.samples,
      bytes: 0,
      tokens: 0,
      first: null,
      last: 0,
      estimate: new TokenEstimate(),
    }
    if (this.progress.phase !== 'waiting') this.publish('waiting')
  }

  content(text: string): void {
    const r = this.request
    if (!r || !text || this.closed) return
    const now = Date.now()
    r.first ??= now
    r.last = now
    r.bytes += Buffer.byteLength(text)
    r.tokens = r.rate === null ? r.estimate.add(text) : Math.max(1, Math.floor(r.bytes * r.rate))
    // 留一次尾部刷新，流暂停时最后一块也会送到窗口。
    const wait = this.lastReport + REPORT_MS - now
    if (wait <= 0 || this.progress.phase !== 'generating') this.publish('generating')
    else if (!this.timer) this.timer = setTimeout(() => this.publish('generating'), wait).unref()
  }

  /** 当前流和本轮未收到用量的流共用采样窗口，整段一次到达的响应不参与估速。 */
  private streamMs(): number {
    const r = this.request
    if (!r || r.first === null) return 0
    const ms = r.last - r.first
    return ms >= MIN_STREAM_MS && r.tokens * 1000 <= MAX_SPEED * ms ? ms : 0
  }

  private streamTotal(ms: number) {
    if (!ms || !this.request) return this.unreported
    return { genMs: this.unreported.genMs + ms, genOutput: this.unreported.genOutput + this.request.tokens }
  }

  finish(model: string, output: number, ms: number, turnOutput?: number, turnSpeed?: number | null): void {
    const r = this.request
    if (this.closed) return
    // Codex 纯工具调用可能没有文字流，重复收到同一条用量通知时不再累加。
    if (!r && (!turnOutput || turnOutput === this.completed)) return
    if (turnSpeed != null && turnSpeed <= MAX_SPEED) this.measuredSpeed = turnSpeed
    let speed: number | null = null
    if (Number.isSafeInteger(output) && output > 0) {
      this.completed += output
      if (ms >= SPEED_MIN_GEN_MS) speed = outputSpeed({ genOutput: output, genMs: ms })
      if (model && r && r.bytes > 0) {
        const key = this.source + model
        const sample = this.rates.get(key) ?? { bytes: 0, tokens: 0, count: 0 }
        sample.bytes += r.bytes
        sample.tokens += output
        sample.count++
        this.rates.delete(key)
        this.rates.set(key, sample)
        if (this.rates.size > 256) this.rates.delete(this.rates.keys().next().value!)
      }
    } else if (r?.tokens) {
      this.completed += r.tokens
      this.approximate = true
      this.unreported = this.streamTotal(this.streamMs())
    }
    this.request = null
    if (turnOutput && Number.isSafeInteger(turnOutput) && turnOutput > 0) {
      this.completed = turnOutput
      this.approximate = false
    }
    this.publish(this.tools.size ? 'tool' : 'reported', speed)
  }

  retry(): void {
    // 撤回失败请求的估速，保留这轮之前已完成的请求。
    if (this.request) this.progress = { ...this.progress, samples: this.request.previousSamples }
    this.request = null
    this.publish('retrying')
  }

  /** 复用路由增量通道，额度更新不改变速度曲线或输出统计。 */
  updateQuota(quotaChanges: RouteProgress['quotaChanges'], sharedQuota: boolean): void {
    if (this.closed) return
    this.progress = { ...this.progress, quotaChanges, sharedQuota }
    this.send(this.progress)
  }

  tool(id: string, running: boolean): void {
    if (running) {
      this.tools.add(id)
      if (this.progress.phase !== 'tool') this.publish('tool')
    } else if (this.tools.delete(id) && !this.tools.size && this.progress.phase === 'tool') {
      this.publish('waiting')
    }
  }

  close(): void {
    this.closed = true
    clearTimeout(this.timer)
    this.request = null
  }

  private publish(phase: RouteProgress['phase'], speed: number | null = null): void {
    if (this.closed) return
    clearTimeout(this.timer)
    this.timer = undefined
    this.lastReport = Date.now()
    const r = this.request
    const ms = this.streamMs()
    if (phase === 'generating' && r && ms) speed = (r.tokens * 1000) / ms
    if (speed !== null && speed > MAX_SPEED) speed = null
    // 短请求不够单独测速时，仍可记录它带来的本轮均速变化。等待和工具事件不追加样本。
    const sample = speed ?? (this.measuredSpeed !== this.progress.turnSpeed ? this.measuredSpeed : null)
    const samples = sample === null ? this.progress.samples : [...this.progress.samples.slice(-21), sample]
    this.progress = {
      ...this.progress,
      phase,
      output: this.completed + (r?.tokens ?? 0) || null,
      estimated: this.approximate || !!r?.tokens,
      turnSpeed: this.measuredSpeed,
      estimatedTurnSpeed: this.measuredSpeed === null ? outputSpeed(this.streamTotal(ms)) : null,
      // 用量可能在工具启动后才上报，计入曲线，但不当作工具执行时的实时速度。
      speed: phase === 'tool' ? null : speed,
      samples,
    }
    this.send(this.progress)
  }
}
