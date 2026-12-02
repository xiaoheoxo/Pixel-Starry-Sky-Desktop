import { describe, expect, it } from 'vitest'
import { agentCost, costText, sumCost } from './traceUsage'

const opus = {
  model: 'claude-opus-4-5',
  input: 1_000_000,
  output: 1_000_000,
  cacheRead: 10_000_000,
  cacheWrite: 1_000_000,
}

describe('agentCost', () => {
  it('按官方单价估算，各项按花费从大到小，命中率是缓存读占全部输入', () => {
    const c = agentCost(opus)
    // 输入 5 + 输出 25 + 缓存读 0.5×10 + 缓存写 6.25
    expect(c.usd).toBeCloseTo(41.25)
    expect(c.parts.map(p => p.key)).toEqual(['output', 'cacheWrite', 'cacheRead', 'input'])
    expect(c.parts.reduce((n, p) => n + p.share, 0)).toBeCloseTo(1)
    expect(c.hitRate).toBeCloseTo(10 / 12)
  })

  it('认不出模型：没有金额和构成，命中率照算；占比不到 0.5% 的不列', () => {
    expect(agentCost({ ...opus, model: 'my-own-model' })).toMatchObject({ usd: null, parts: [] })
    expect(agentCost({ ...opus, input: 10 }).parts.map(p => p.key)).not.toContain('input')
    expect(agentCost({ model: 'claude-opus-4-5', input: 0, output: 0, cacheRead: 0, cacheWrite: 0 })).toEqual({
      usd: 0,
      parts: [],
      hitRate: null,
    })
  })
})

describe('sumCost / costText', () => {
  it('只加算得出的；一个都算不出是 null', () => {
    const usage = { a: opus, b: { ...opus, model: 'my-own-model' } }
    expect(sumCost(['a', 'b', 'missing'], usage)).toBeCloseTo(41.25)
    expect(sumCost(['b', 'missing'], usage)).toBeNull()
  })

  it('金额写法', () => {
    expect([costText(null), costText(0), costText(0.004), costText(7.768)]).toEqual(['—', '$0.00', '<$0.01', '$7.77'])
  })
})
