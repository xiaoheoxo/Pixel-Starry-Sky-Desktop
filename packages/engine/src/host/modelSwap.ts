// 服务方换了模型（docs/ui/feature-gaps-batch3.md §3）：本机网关比出来报到会话所在的宿主，这里在对话里加提醒，
// 设置成「直接停下」时停掉这一轮。同一轮同一个请求模型只提醒一次；一轮之外（后台请求）不提醒
import { randomUUID } from 'node:crypto'
import { USAGE_ACCOUNT_PIXELSKY } from '@pixelsky/protocol'
import { logger } from '../log'
import type { HostContext } from './context'

const log = logger('engine.model-swap')

export interface ModelSwapReport {
  requested: string
  actual: string
  /** 自定义接口名；平台为 USAGE_ACCOUNT_PIXELSKY */
  source: string
  /** 按设置停下这一轮 */
  stop: boolean
}

/** 网关报来的（远端会话经 SSH 转过来）：只认这几个字段 */
export function modelSwapReport(raw: unknown): ModelSwapReport | null {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 200) : null)
  const requested = text(o.requested),
    actual = text(o.actual),
    source = text(o.source)
  if (!requested || !actual || !source) return null
  return { requested, actual, source, stop: o.stop === true }
}

/** 提醒的中文原文（给旧版本、手机端、搜索；界面按 swap 字段拼当前语言的文字） */
export function modelSwapText(r: ModelSwapReport): string {
  const source = r.source === USAGE_ACCOUNT_PIXELSKY ? '像素星空平台' : `自定义接口「${r.source}」`
  return `模型不一致：选的 ${r.requested}，这一轮实际返回 ${r.actual}（来源：${source}）${r.stop ? '，已停下这一轮' : ''}`
}

export function reportModelSwap(ctx: HostContext, id: string, raw: unknown): void {
  const r = modelSwapReport(raw)
  const rt = ctx.runtimes.get(id)
  const turn = rt?.turn
  if (!r || !rt || !turn) return
  turn.swaps ??= new Map()
  if (turn.swaps.has(r.requested)) return
  turn.swaps.set(r.requested, r.actual)
  log.info('服务方换了模型', { sessionId: id, requested: r.requested, actual: r.actual, stop: r.stop })
  ctx.m.events.apply(id, {
    type: 'item_completed',
    item: {
      kind: 'notice',
      id: `model-swap-${randomUUID()}`,
      level: 'warn',
      text: modelSwapText(r),
      swap: { requested: r.requested, actual: r.actual, source: r.source, stopped: r.stop },
    },
  })
  if (r.stop) void ctx.m.turn.interruptTurn(id, turn.turnId).catch(() => {})
}
