// Token 速度和首字（docs/ui/usage-learn.md §1.1）：只量模型真正在输出的时间，不含等待和跑工具。
// 一轮里可能有很多次请求，每次请求一段；同一个模型的累加起来。
import { outputSpeed, SPEED_MIN_GEN_MS, type ModelTurnUsage } from '@pixelsky/protocol'
import type { LiveOutput } from './liveOutput'

const baseModel = (model: string): string => model.replace(/\[[^\]]*\]$/, '')

/** 引擎报的用量里这个模型的那一条：名字可能带 [1m] 这样的后缀，而发给上游和结算用的名字不带 */
export function usageOfModel(models: Record<string, ModelTurnUsage>, model: string): ModelTurnUsage | undefined {
  return models[model] ?? Object.entries(models).find(([k]) => baseModel(k) === baseModel(model))?.[1]
}

export class GenTimer {
  private open: { startedAt: number; lastAt: number; model: string; output: number; live?: LiveOutput } | null = null
  private spans = new Map<string, { ms: number; output: number }>()
  private firstAt: number | null = null
  private firstModel: string | null = null

  constructor(
    private readonly now: () => number = Date.now,
    private readonly live?: () => LiveOutput | undefined,
  ) {}

  reset(): void {
    this.open = null
    this.spans.clear()
    this.firstAt = null
    this.firstModel = null
  }

  /** 一次请求开始输出；上一段没收尾的先收尾 */
  begin(model = ''): void {
    this.flush({ learn: false })
    const at = this.now()
    const live = this.live?.()
    this.open = { startedAt: at, lastAt: at, model: '', output: 0, live }
    live?.begin(model)
  }

  get running(): boolean {
    return this.open !== null
  }

  /** 记录本轮首字。只传模型新生成的部分，完整消息和工具执行结果不重复计数。 */
  first(delta?: string): void {
    this.firstAt ??= this.now()
    if (delta) this.open?.live?.content(delta)
  }

  /** 未完成的请求即将重试，不把之前已收到的字节带进新请求。 */
  discard(): void {
    this.open = null
  }

  /** 这次请求到现在为止的输出量（累计值，不是增量）；可以报多次 */
  update(model: string, output: number): void {
    if (!this.open) return
    this.open.model = model
    this.open.output = output
    this.open.lastAt = this.now()
    this.firstModel ||= model
  }

  /** 这次请求结束 */
  flush({ learn = true, turnOutput }: { learn?: boolean; turnOutput?: number } = {}): number | undefined {
    const span = this.open
    this.open = null
    if (!span) {
      if (turnOutput) this.live?.()?.finish('', 0, 0, turnOutput)
      return
    }
    const ms = span.lastAt - span.startedAt
    if (span.output > 0 && span.model && ms >= SPEED_MIN_GEN_MS) {
      const sum = this.spans.get(span.model) ?? { ms: 0, output: 0 }
      sum.ms += ms
      sum.output += span.output
      this.spans.set(span.model, sum)
    }
    span.live?.finish(learn ? span.model : '', span.output, ms, turnOutput, this.turnSpeed())
    return ms >= SPEED_MIN_GEN_MS ? ms : undefined
  }

  /** 复用结算时的计时段。没有计时的纯工具请求只校准输出量，不参与均速。 */
  private turnSpeed(): number | null {
    let genMs = 0
    let genOutput = 0
    for (const span of this.spans.values()) {
      genMs += span.ms
      genOutput += span.output
    }
    return outputSpeed({ genMs, genOutput })
  }

  /** 把量到的写进这一轮的用量 */
  apply(models: Record<string, ModelTurnUsage>, startedAt: number): void {
    this.flush({ learn: false })
    for (const [model, span] of this.spans) {
      const m = usageOfModel(models, model)
      if (!m) continue
      m.genMs = span.ms
      m.genOutput = span.output
    }
    if (this.firstAt !== null && this.firstModel) {
      const m = usageOfModel(models, this.firstModel)
      if (m) m.firstTokenMs = Math.max(0, this.firstAt - startedAt)
    }
  }
}
