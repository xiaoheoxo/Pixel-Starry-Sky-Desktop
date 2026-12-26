import { describe, expect, it } from 'vitest'
import type { RemoteCall } from '@pixelsky/protocol'
import { averageFirstToken, emptyTotals, heatmapDays, outputSpeed, successRate, summarize } from './aggregate'
import { metricValue } from './chartGeometry'
import { parseChartPrefs } from './chartStyle'
import {
  costMark,
  formatCount,
  formatExactCost,
  formatFirstToken,
  formatKpiCost,
  formatRecordCost,
  formatShortCost,
} from './format'
import { COMPACT_WEEKS, compactStart, heatLevels, heatStats, monthLabels } from './heatmap'
import { callSpeed, callTiming, remoteDays, withCallTiming } from './remoteSummary'
import type { UsageBucket, UsageRecord } from './types'

const bucket = (over: Partial<UsageBucket> = {}): UsageBucket => ({ ...emptyTotals(), start: 0, ...over })
const call = (over: Partial<RemoteCall> = {}): RemoteCall =>
  ({
    id: 'r',
    createdAt: 0,
    model: 'm',
    client: 'pixelsky-desktop',
    device: null,
    keyName: null,
    stream: true,
    status: 'success',
    httpStatus: 200,
    input: 1,
    cacheRead: 0,
    cacheWrite: 0,
    output: 300,
    costUsd: 0.1,
    firstTokenMs: 1000,
    durationMs: 4000,
    turnId: null,
    ...over,
  }) as RemoteCall

describe('指标的值', () => {
  it('不知道的是 null，不是 0：费用全缺、没有输入、没量到速度', () => {
    expect(metricValue('cost', bucket({ records: 2, costKnown: 0 }))).toBeNull()
    expect(metricValue('cost', bucket())).toBe(0)
    expect(metricValue('hit', bucket())).toBeNull()
    expect(metricValue('speed', bucket({ output: 900 }))).toBeNull()
    expect(metricValue('hit', bucket({ input: 10, cacheRead: 30 }))).toBe(0.75)
    expect(metricValue('tokens', bucket({ input: 1, cacheRead: 2, cacheWrite: 3, output: 4 }))).toBe(10)
  })

  it('速度按量到的那部分算；太少不算；平均首字、成功率', () => {
    expect(outputSpeed({ genMs: 2000, genOutput: 400 })).toBe(200)
    expect(outputSpeed({ genMs: 100, genOutput: 99 })).toBeNull()
    expect(averageFirstToken(bucket({ firstTokenMs: 3000, firstTokens: 2 }))).toBe(1500)
    expect(averageFirstToken(bucket())).toBeNull()
    expect(successRate({ records: 4, failed: 1 })).toBe(0.75)
    // 旧版远端没有 failed：不知道，不是 100%
    expect(successRate({ records: 4 })).toBeNull()
    expect(successRate({ records: 0, failed: 0 })).toBeNull()
  })

  it('中断不算失败；合计把旧记录排除在速度之外', () => {
    const now = new Date(2026, 10, 6, 12).getTime()
    const record = (over: Partial<UsageRecord>): UsageRecord => ({
      v: 1,
      id: String(Math.random()),
      sessionId: 's',
      turnId: String(Math.random()),
      startedAt: now - 1000,
      endedAt: now - 1000,
      durationMs: 1,
      sessionTitle: '',
      project: null,
      engine: 'claude',
      model: 'm',
      route: 'cli',
      input: 1,
      cacheRead: 0,
      cacheWrite: 0,
      output: 1000,
      costUsd: null,
      outcome: 'completed',
      ...over,
    })
    const s = summarize(
      [
        record({ outcome: 'interrupted' }),
        record({ outcome: 'failed' }),
        record({ genMs: 2000, genOutput: 200, firstTokenMs: 500 }),
        record({ genMs: 2000, genOutput: 200, firstTokenMs: 1500 }),
      ],
      'today',
      {},
      now,
    )
    expect(successRate(s.totals)).toBe(0.75)
    expect(outputSpeed(s.totals)).toBe(100)
    expect(averageFirstToken(s.groups.model[0])).toBe(1000)
    expect(outputSpeed(s.buckets.find(b => b.records > 0)!)).toBe(100)
  })

  it('图表偏好：指标坏值回到 Token，好值留着', () => {
    expect(parseChartPrefs({ metric: 'cost' }).metric).toBe('cost')
    expect(parseChartPrefs({ metric: 'nope' }).metric).toBe('tokens')
    expect(parseChartPrefs(null).metric).toBe('tokens')
  })
})

describe('数字格式', () => {
  it('和参考图一样：534、1,017、175K', () => {
    expect([534, 1017, 9999, 48200, 175000, 30_700_000, 1_100_000_000].map(formatCount)).toEqual([
      '534',
      '1,017',
      '9,999',
      '48K',
      '175K',
      '30.7M',
      '1.1B',
    ])
    expect(formatFirstToken(11_700)).toBe('11.7s')
    expect(formatFirstToken(undefined)).toBe('—')
    expect(formatFirstToken(null)).toBe('—')
  })

  it('分布表的费用不带 6 位小数；一条都不知道是「—」', () => {
    expect(formatShortCost({ costUsd: 425.123456, costKnown: 3, records: 3 })).toBe('≈ $425.12')
    expect(formatShortCost({ costUsd: 1.5, costKnown: 1, records: 2 })).toBe('≥ $1.50')
    expect(formatShortCost({ costUsd: 0, costKnown: 0, records: 2 })).toBe('—')
  })

  it('费用卡：满 100 美元不写美分、加千分位，「≥ / ≈」挪成标签旁的小字（docs/ui/usage-cost-card.md）', () => {
    expect(formatKpiCost({ costUsd: 1045.58, costKnown: 3, records: 27 })).toBe('$1,046')
    expect(formatKpiCost({ costUsd: 12346.07, costKnown: 3, records: 3 })).toBe('$12,346')
    expect(formatKpiCost({ costUsd: 99.994, costKnown: 3, records: 3 })).toBe('$99.99')
    expect(formatKpiCost({ costUsd: 86.3, costKnown: 3, records: 3 })).toBe('$86.30')
    expect(formatKpiCost({ costUsd: 0.0123, costKnown: 1, records: 1 })).toBe('$0.0123')
    expect(formatKpiCost({ costUsd: 0, costKnown: 0, records: 2 })).toBe('—')
    expect(formatExactCost({ costUsd: 1045.58, costKnown: 3, records: 27 })).toBe('≥ $1,045.58')
    expect(formatExactCost({ costUsd: 0.123456, costKnown: 1, records: 1 })).toBe('≈ $0.123456')
    expect(costMark({ costUsd: 5, costKnown: 1, records: 2 })).toBe('atLeast')
    expect(costMark({ costUsd: 5, costKnown: 2, records: 2, costActual: 1 })).toBe('estimate')
    expect(costMark({ costUsd: 5, costKnown: 2, records: 2, costActual: 2 })).toBeNull()
    expect(costMark({ costUsd: 0, costKnown: 0, records: 2 })).toBeNull()
  })

  it('对不上价格的写未定价，别的原因还是「—」', () => {
    const r = { costUsd: null, route: 'api-key', input: 1, cacheRead: 0, cacheWrite: 0, output: 1 } as UsageRecord
    expect(formatRecordCost(r)).toMatch(/未定价|Unpriced/)
    expect(formatRecordCost({ ...r, route: 'cli' })).toBe('—')
  })
})

describe('热力图', () => {
  it('按四分位分档；没有数据和 0 是最浅的一档', () => {
    expect(heatLevels([null, 0, 1, 2, 3, 4])).toEqual([0, 0, 1, 2, 3, 4])
    expect(heatLevels([null, null])).toEqual([0, 0])
    // 有一天特别多，其余不至于全贴底
    expect(heatLevels([1, 2, 3, 1000]).at(0)).toBe(1)
    expect(heatLevels([1, 2, 3, 1000]).at(-1)).toBe(4)
  })

  it('月份标在有 1 号的那一列；第一列附近没有就标第一列', () => {
    const now = new Date(2026, 10, 6).getTime()
    const days = heatmapDays([], now)
    const labels = monthLabels(days, start => String(new Date(start).getMonth() + 1))
    expect(labels).toHaveLength(53)
    expect(labels.filter(Boolean).length).toBeGreaterThanOrEqual(12)
    expect(labels).toContain('11')
    expect(labels[0]).toBeTruthy()
    // 周日开始的两天，次日正好是新月份的周一，应在第二列显示月份。
    const span = [new Date(2026, 4, 31), new Date(2026, 5, 1)].map(d => bucket({ start: d.getTime() }))
    expect(monthLabels(span, () => '6', 6)).toEqual([null, '6'])
  })

  it('最早的记录在最近 18 周里只画这 18 周，还是周一开头；更早有记录或一条都没有时画全部', () => {
    const now = new Date(2026, 10, 6, 15).getTime()
    const days = heatmapDays([], now)
    expect(compactStart(days)).toBe(0)
    const from = (53 - COMPACT_WEEKS) * 7
    const recent = days.map((d, i) => (i === days.length - 3 ? { ...d, records: 1 } : d))
    expect(compactStart(recent)).toBe(from)
    expect(new Date(recent[from].start).getDay()).toBe(1)
    // 正好落在第一格也算
    expect(compactStart(days.map((d, i) => (i === from ? { ...d, records: 1 } : d)))).toBe(from)
    expect(compactStart(recent.map((d, i) => (i === from - 1 ? { ...d, records: 1 } : d)))).toBe(0)
  })

  it('活跃天数、最长连续、最高的一天；没有记录时最高的一天是 -1', () => {
    const day = (records: number, output = 0) => bucket({ records, output })
    const days = [day(1, 5), day(0), day(2, 9), day(1, 3), day(1, 9), day(0)]
    expect(heatStats(days, d => d.output)).toEqual({ active: 4, streak: 3, best: 2 })
    expect(heatStats([day(0), day(0)], d => d.output)).toEqual({ active: 0, streak: 0, best: -1 })
    // 这一天没有这个数（费用不知道）不参与比较
    expect(heatStats([day(1, 5), day(1, 9)], d => (d.output === 9 ? null : d.output)).best).toBe(0)
  })

  it('周一开头、连续不断；跨夏令时也不错位', () => {
    const now = new Date(2026, 10, 6, 15).getTime()
    const days = heatmapDays([], now)
    expect(new Date(days[0].start).getDay()).toBe(1)
    expect(Math.ceil(days.length / 7)).toBe(53)
    for (let i = 1; i < days.length; i++)
      expect(new Date(days[i].start).getDay()).toBe((new Date(days[i - 1].start).getDay() + 1) % 7)
  })

  it('云端的格子落到本地日期，范围外的丢掉；没有 failed', () => {
    const now = new Date(2026, 10, 6, 15).getTime()
    const stat = { requests: 2, input: 1, output: 2, cacheRead: 3, cacheWrite: 4, costUsd: 0.5 }
    const days = remoteDays(
      {
        buckets: [
          { ...stat, start: now - 1000 },
          { ...stat, start: new Date(2020, 0, 1).getTime() },
        ],
        models: [],
        total: stat,
        prevTotal: stat,
      },
      now,
    )
    expect(days.at(-1)).toMatchObject({ requests: 2, turns: 2, costUsd: 0.5 })
    expect(days.reduce((n, d) => n + d.requests, 0)).toBe(2)
  })
})

describe('账号调用的速度和首字', () => {
  it('从首字到结束；非流式、失败、没首字的不算；输出太少单条没有', () => {
    expect(callSpeed(call())).toBe(100)
    expect(callSpeed(call({ stream: false }))).toBeNull()
    expect(callSpeed(call({ status: 'error' }))).toBeNull()
    expect(callSpeed(call({ firstTokenMs: null }))).toBeNull()
    expect(callSpeed(call({ output: 42 }))).toBeNull()
    expect(callSpeed(call({ firstTokenMs: 9000 }))).toBeNull()
  })

  it('按模型合计，并到合计和分布里；别的数字不动', () => {
    const t = callTiming([
      call(),
      call({ durationMs: 7000, firstTokenMs: 3000 }),
      call({ model: 'n', status: 'error' }),
    ])
    expect(t.total).toMatchObject({ genMs: 7000, genOutput: 600, firstTokens: 2, firstTokenMs: 4000 })
    expect(t.models.get('n')).toEqual({})
    const base = summarize([], 'today', {}, Date.now())
    const merged = withCallTiming(
      {
        ...base,
        totals: { ...base.totals, requests: 9 },
        groups: { ...base.groups, model: [{ ...emptyTotals(), key: 'm', requests: 2 }] },
      },
      t,
    )
    expect(merged.totals.requests).toBe(9)
    expect(averageFirstToken(merged.groups.model[0])).toBe(2000)
    expect(outputSpeed(merged.groups.model[0])).toBeCloseTo((600 / 7000) * 1000)
  })
})
