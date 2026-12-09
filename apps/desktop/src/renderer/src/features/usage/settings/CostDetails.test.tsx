import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import type { UsageGroupRow, UsageTotals } from '@/features/usage/types'
import { I18nProvider } from '@/i18n/I18nProvider'
import { CostDetails } from './CostDetails'

// 点费用卡弹出的明细（docs/ui/usage-cost-card.md 方案 C）

const totals: UsageTotals = {
  input: 1,
  cacheRead: 0,
  cacheWrite: 0,
  output: 1,
  costUsd: 1045.58,
  costActual: 33.18,
  costKnown: 3,
  records: 27,
  turns: 5,
  requests: 9,
}
const model = (key: string, costUsd: number, costKnown = 1): UsageGroupRow => ({ ...totals, key, costUsd, costKnown })
const render = (props: Partial<Parameters<typeof CostDetails>[0]> = {}): string =>
  renderToStaticMarkup(
    <I18nProvider>
      <CostDetails totals={totals} onDone={() => undefined} {...props} />
    </I18nProvider>,
  )

describe('费用明细', () => {
  it('精确合计、估算 / 实扣 / 没有费用、日均；花得最多的 3 个模型按金额排', () => {
    const html = render({
      days: 7,
      models: [model('small', 1), model('opus', 800), model('none', 0, 0), model('mythos', 200), model('gpt', 44)],
      onShowMissing: () => undefined,
      onByModel: () => undefined,
    })
    expect(html).toContain('≥ $1,045.58')
    expect(html).toContain('$1,012.40')
    expect(html).toContain('$33.18')
    expect(html).toContain('24')
    // 日均
    expect(html).toContain('$149.37')
    const order = ['opus', 'mythos', 'gpt'].map(k => html.indexOf(`title="${k}"`))
    expect(order.every(i => i > 0)).toBe(true)
    expect(order).toEqual([...order].sort((a, b) => a - b))
    expect(html).not.toContain('title="small"')
    expect(html).not.toContain('title="none"')
  })

  it('今天（不按天）不写日均；全有费用时没有「没有费用」和「只看没有费用的」', () => {
    const all = { ...totals, costKnown: 27, costActual: 0 }
    const html = render({ totals: all, onShowMissing: () => undefined })
    expect(html).not.toMatch(/日均|Daily average/)
    expect(html).not.toMatch(/只看没有费用的|Only records without cost/)
    expect(html).not.toMatch(/实扣|Charged/)
  })
})
