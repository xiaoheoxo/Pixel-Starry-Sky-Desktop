import { describe, expect, it, vi } from 'vitest'
import { modelSwapReport, modelSwapText, reportModelSwap } from '../src/host/modelSwap'
import type { HostContext } from '../src/host/context'
import { actualOf } from '../src/host/usage'

function fakeCtx(turn: { turnId: string } | undefined) {
  const apply = vi.fn()
  const interruptTurn = vi.fn(async () => true)
  const rt = { turn }
  const ctx = { runtimes: new Map([['s1', rt]]), m: { events: { apply }, turn: { interruptTurn } } }
  return { ctx: ctx as unknown as HostContext, apply, interruptTurn, rt }
}

describe('服务方换了模型（docs/ui/feature-gaps-batch3.md §3）', () => {
  it('只认完整的报告；中文原文写清楚来源', () => {
    expect(modelSwapReport({ requested: 'a', actual: '', source: 'x' })).toBeNull()
    const r = modelSwapReport({
      requested: 'claude-opus-4-7',
      actual: 'claude-sonnet-4-6',
      source: '@pixelsky',
      stop: 1,
    })
    expect(r).toEqual({ requested: 'claude-opus-4-7', actual: 'claude-sonnet-4-6', source: '@pixelsky', stop: false })
    expect(modelSwapText(r!)).toBe(
      '模型不一致：选的 claude-opus-4-7，这一轮实际返回 claude-sonnet-4-6（来源：像素星空平台）',
    )
  })

  it('一轮里同一个请求模型只提醒一次；设置成停下时停掉这一轮；一轮之外不提醒', () => {
    const { ctx, apply, interruptTurn, rt } = fakeCtx({ turnId: 't1' })
    const report = { requested: 'm', actual: 'x', source: 'Relay', stop: true }
    reportModelSwap(ctx, 's1', report)
    reportModelSwap(ctx, 's1', report)
    expect(apply).toHaveBeenCalledTimes(1)
    expect(apply.mock.calls[0][1].item).toMatchObject({
      kind: 'notice',
      level: 'warn',
      swap: { requested: 'm', actual: 'x', source: 'Relay', stopped: true },
    })
    expect(interruptTurn).toHaveBeenCalledWith('s1', 't1')
    expect((rt.turn as { swaps?: Map<string, string> }).swaps?.get('m')).toBe('x')

    const idle = fakeCtx(undefined)
    reportModelSwap(idle.ctx, 's1', report)
    expect(idle.apply).not.toHaveBeenCalled()
  })

  it('用量记录找实际模型：Claude Code 用量里的键带 [1m]，网关按不带的记（审查补的）', () => {
    const swaps = new Map([['claude-opus-4-7', 'glm-4.6']])
    expect(actualOf(swaps, 'claude-opus-4-7[1m]')).toBe('glm-4.6')
    expect(actualOf(swaps, 'claude-opus-4-7')).toBe('glm-4.6')
    expect(actualOf(swaps, 'claude-haiku-4-5')).toBeUndefined()
    expect(actualOf(undefined, 'claude-opus-4-7')).toBeUndefined()
  })
})
