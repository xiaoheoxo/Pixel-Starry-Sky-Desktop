import { useState } from 'react'
import { useI18n } from '@/i18n/I18nProvider'
import { tr } from '../../../i18n/core'
import { formatExactCost, formatMoney as money } from '@/features/usage/format'
import type { UsageGroupRow, UsageTotals } from '@/features/usage/types'

/**
 * 点费用卡弹出的明细（docs/ui/usage-cost-card.md 方案 C）：精确合计、估算 / 实扣 / 没有费用、日均、花得最多的 3 个模型，
 * 底下复制金额、只看没有费用的、按模型分布。数据都来自这段时间的合计和按模型的分组
 */
export function CostDetails({
  totals,
  models,
  days,
  onShowMissing,
  onByModel,
  onDone,
}: {
  totals: UsageTotals
  models?: UsageGroupRow[]
  /** 按天统计时这段时间的天数（日均用）；按小时（今天）不给 */
  days?: number
  onShowMissing?: () => void
  onByModel?: () => void
  /** 点了跳转类的操作后关掉弹层 */
  onDone: () => void
}) {
  useI18n()
  const [copied, setCopied] = useState(false)
  const actual = totals.costActual ?? 0
  const estimated = Math.max(0, totals.costUsd - actual)
  const missing = totals.records - totals.costKnown
  const top = (models ?? [])
    .filter(m => m.costKnown > 0 && m.costUsd > 0)
    .sort((a, b) => b.costUsd - a.costUsd)
    .slice(0, 3)
  const copy = (): void => {
    void navigator.clipboard.writeText(totals.costUsd.toFixed(2)).then(
      () => setCopied(true),
      () => undefined,
    )
  }
  const go = (fn: () => void) => () => {
    fn()
    onDone()
  }
  const row = (label: string, value: string, tone?: string) => (
    <>
      <dt className="text-fg-muted">{label}</dt>
      <dd className={`text-right tabular-nums ${tone ?? 'text-fg'}`}>{value}</dd>
    </>
  )

  return (
    <div className="w-72 px-3.5 py-3 text-meta">
      <div className="text-fg-muted">{tr('usageCostCard.title')}</div>
      <div className="mt-0.5 text-[calc(20px*var(--font-scale,1))] leading-tight font-semibold text-fg tabular-nums select-text">
        {formatExactCost(totals)}
      </div>
      <dl className="mt-2.5 grid grid-cols-[1fr_auto] gap-x-3 gap-y-1">
        {estimated > 0 && row(tr('usageCostCard.estimated'), money(estimated))}
        {actual > 0 && row(tr('usageCostCard.actual'), money(actual))}
        {missing > 0 &&
          row(tr('usageCostCard.missing'), tr('usageCostCard.missingCount', { n: missing }), 'text-warn-fg')}
        {days !== undefined && days > 1 && row(tr('usageCostCard.perDay', { n: days }), money(totals.costUsd / days))}
      </dl>
      {top.length > 0 && (
        <>
          <div className="my-2.5 border-t border-line" />
          <div className="text-fg-muted">{tr('usageCostCard.topModels')}</div>
          <dl className="mt-1 grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1">
            {top.map(m => (
              <div key={m.key} className="contents">
                <dt className="truncate text-fg-secondary" title={m.key}>
                  {m.key}
                </dt>
                <dd className="text-right text-fg tabular-nums">{money(m.costUsd)}</dd>
              </div>
            ))}
          </dl>
        </>
      )}
      <div className="my-2.5 border-t border-line" />
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-fg-muted">
        <button type="button" className="hover:text-fg" onClick={copy}>
          {copied ? tr('usageCostCard.copied') : tr('usageCostCard.copy')}
        </button>
        {missing > 0 && onShowMissing && (
          <button type="button" className="hover:text-fg" onClick={go(onShowMissing)}>
            {tr('usageCostCard.showMissing')} ›
          </button>
        )}
        {onByModel && (
          <button type="button" className="hover:text-fg" onClick={go(onByModel)}>
            {tr('usageCostCard.byModel')} ›
          </button>
        )}
      </div>
    </div>
  )
}
