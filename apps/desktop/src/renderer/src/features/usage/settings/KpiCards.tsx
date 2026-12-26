import { useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import { useI18n } from '@/i18n/I18nProvider'
import { Popover } from '@/ui/Popover'
import { cn } from '@/ui/cn'
import { tr } from '../../../i18n/core'
import { cacheHitRate, outputSpeed, successRate, totalTokens } from '@/features/usage/aggregate'
import { metricValue, type UsageMetric } from '@/features/usage/chartGeometry'
import {
  costMark,
  costSubtitle,
  formatDelta,
  formatKpiCost,
  formatPercent,
  formatTokens,
  formatTotalCost,
} from '@/features/usage/format'
import { TokenMix } from '@/features/usage/TokenMix'
import { TOKEN_KINDS } from '@/features/usage/tokenKinds'
import type { UsageBucket, UsageGroupRow, UsageTotals } from '@/features/usage/types'
import { CostDetails } from './CostDetails'

/**
 * 4 个统计卡：调用轮次、Token、缓存命中、费用；都和上一个同样长度的时间段比较，大数字右边一条这段时间的走势线。
 * 下面一张「Token 构成」：四类 Token 的分段条和数值（和「本次对话用量」弹层同一套），加上速度、成功率。
 * 账号调用（account）没有轮次，第一张卡改成调用次数，副标题是用到的模型数。
 * 有没有费用的记录时，费用卡副标题「N 条没有费用 ›」可以点：只看这些记录、分布表按原因分开（docs/ui/usage.md §12）。
 * 费用卡（docs/ui/usage-cost-card.md）：大数字短写（$1,046），「≥ / ≈」挪成标签旁的「至少 / 估算」；点卡片弹出明细。
 */
export function KpiCards({
  totals,
  unknownRequests,
  prev,
  buckets,
  account,
  routes,
  onShowMissing,
  models,
  bucket,
  onByModel,
}: {
  totals: UsageTotals
  unknownRequests?: boolean
  prev: UsageTotals
  /** 这段时间按小时 / 按天的每一格：画走势线 */
  buckets: UsageBucket[]
  account?: { models: number }
  /** 按线路的分组：有费用的全是自定义 API 时，副标题写「按官方模型定价估算」而不是「引擎报告的估算值」 */
  routes?: UsageGroupRow[]
  onShowMissing?: () => void
  /** 按模型的分组：费用明细里列花得最多的 3 个 */
  models?: UsageGroupRow[]
  /** 按天统计时明细里写日均（今天按小时，不写） */
  bucket?: 'hour' | 'day'
  /** 明细里「按模型分布 ›」：分布表切到按模型 */
  onByModel?: () => void
}) {
  useI18n()
  const costRef = useRef<HTMLDivElement>(null)
  const [costOpen, setCostOpen] = useState(false)
  const mark = costMark(totals)
  const hit = cacheHitRate(totals)
  const prevHit = cacheHitRate(prev)
  const hitDelta = hit !== null && prevHit !== null ? Math.round((hit - prevHit) * 100) : null
  const missingCost = totals.records - totals.costKnown
  const costSub = costSubtitle(totals, routes)
  const speed = outputSpeed(totals)
  const success = account ? null : successRate(totals)
  const all = totalTokens(totals)
  const trend = (metric: UsageMetric) => buckets.map(b => metricValue(metric, b))

  return (
    <div>
      <div className="grid grid-cols-4 gap-3 @max-[700px]:grid-cols-2">
        {account ? (
          <Card
            label={tr('settings.usage.KpiCards.accountRequests')}
            value={`${totals.requests}`}
            unit={tr('settings.usage.KpiCards.callsUnit')}
            sub={tr('settings.usage.KpiCards.models', { p0: account.models })}
            delta={formatDelta(totals.requests, prev.requests)}
            trend={buckets.map(b => b.requests)}
          />
        ) : (
          <Card
            label={tr('settings.usage.KpiCards.conversationTurns')}
            value={`${totals.turns}`}
            unit={tr('settings.usage.KpiCards.turns')}
            sub={
              unknownRequests && !totals.requests
                ? tr('usageCalls.unknownCount')
                : tr('settings.usage.KpiCards.requests', {
                    p0: (unknownRequests ? '≥ ' : '') + totals.requests,
                  })
            }
            delta={formatDelta(totals.turns, prev.turns)}
            trend={trend('turns')}
          />
        )}
        <Card
          label="Token"
          value={formatTokens(totalTokens(totals))}
          sub={tr('settings.usage.KpiCards.inputOutput', {
            p0: formatTokens(totals.input + totals.cacheRead + totals.cacheWrite),
            p1: formatTokens(totals.output),
          })}
          delta={formatDelta(totalTokens(totals), totalTokens(prev))}
          trend={trend('tokens')}
        />
        <Card
          label={tr('settings.usage.KpiCards.cacheHit')}
          value={formatPercent(hit)}
          sub={tr('settings.usage.KpiCards.cacheRead', { p0: formatTokens(totals.cacheRead) })}
          delta={
            hitDelta === null
              ? null
              : {
                  text:
                    hitDelta === 0
                      ? tr('settings.usage.KpiCards.unchanged')
                      : `${hitDelta > 0 ? '▲' : '▼'}${Math.abs(hitDelta)}pt`,
                  up: hitDelta >= 0,
                }
          }
          trend={trend('hit')}
        />
        <Card
          label={tr('settings.replyStats.cost')}
          value={formatKpiCost(totals)}
          valueTitle={formatTotalCost(totals)}
          badge={
            mark === 'atLeast' ? (
              <span
                className="rounded bg-warn/12 px-1 text-warn-fg"
                title={tr('usageCostCard.atLeastTip', { n: missingCost })}
              >
                {tr('usageCostCard.atLeast')}
              </span>
            ) : mark === 'estimate' ? (
              <span className="rounded bg-subtle px-1 text-fg-muted" title={tr('usageCostCard.estimateTip')}>
                {tr('usageCostCard.estimate')}
              </span>
            ) : null
          }
          cardRef={costRef}
          onOpen={totals.costKnown > 0 ? () => setCostOpen(v => !v) : undefined}
          open={costOpen}
          sub={
            costSub === 'missing'
              ? tr('settings.usage.KpiCards.missingCost', { p0: missingCost })
              : costSub === 'actual'
                ? tr('billing.actual')
                : costSub === 'official'
                  ? tr('customApi.costEstimateShort')
                  : tr('settings.usage.KpiCards.estimateReportedByEngine')
          }
          onSub={costSub === 'missing' ? onShowMissing : undefined}
          subTitle={tr('usageCost.kpiMissingTitle')}
          delta={totals.costKnown > 0 && prev.costKnown > 0 ? formatDelta(totals.costUsd, prev.costUsd) : null}
          trend={trend('cost')}
        />
        <Popover
          open={costOpen}
          onClose={() => setCostOpen(false)}
          anchor={costRef}
          align="end"
          layer="dialog"
          role="dialog"
          aria-label={tr('usageCostCard.title')}
          bare
        >
          <CostDetails
            totals={totals}
            models={models}
            days={bucket === 'day' ? buckets.length : undefined}
            onShowMissing={onShowMissing}
            onByModel={onByModel}
            onDone={() => setCostOpen(false)}
          />
        </Popover>
      </div>
      <div className="mt-4 rounded-xl bg-surface px-5 py-4 shadow-sm">
        <h4 className="mb-3 text-ui font-medium text-fg">{tr('usageColumns.mixTitle')}</h4>
        <TokenMix counts={totals} className="h-2" />
        <div className="mt-3 grid grid-cols-6 gap-x-4 gap-y-3 @max-[700px]:grid-cols-3">
          {TOKEN_KINDS.map(k => (
            <Mix
              key={k.key}
              color={k.color}
              name={k.label()}
              value={formatTokens(totals[k.key])}
              note={all > 0 ? share(totals[k.key] / all) : undefined}
            />
          ))}
          <Mix
            name={tr('usageColumns.tokenSpeed')}
            value={speed === null ? '—' : `${Math.round(speed)}`}
            note={speed === null ? undefined : 'tok/s'}
          />
          {!account && (
            <Mix name={tr('usageColumns.success')} value={success === null ? '—' : `${(success * 100).toFixed(1)}%`} />
          )}
        </div>
      </div>
    </div>
  )
}

/** 占比：不到 10% 的留一位小数，免得几项都写成 0% */
const share = (x: number): string => `${(x * 100).toFixed(x > 0 && x < 0.1 ? 1 : 0)}%`

function Mix({ color, name, value, note }: { color?: string; name: string; value: string; note?: string }) {
  return (
    <div className="min-w-0 text-meta text-fg-muted">
      <div className="flex items-center gap-1.5">
        {color && <i className="size-2 shrink-0 rounded-[2px]" style={{ background: color }} />}
        <span className="truncate">{name}</span>
      </div>
      <div className="mt-0.5 truncate text-ui font-medium text-fg tabular-nums">
        {value}
        {note && <span className="ml-1.5 text-meta font-normal text-fg-muted">{note}</span>}
      </div>
    </div>
  )
}

const SPARK = { width: 64, height: 20, pad: 3 }

/** 走势线：只看形状，不带刻度；这一格没有这个数（null）就跳过。最后一格标一个点 */
function Sparkline({ values }: { values: Array<number | null> }) {
  const points = values.flatMap((v, i) => (v === null ? [] : [{ i, v }]))
  const max = Math.max(0, ...points.map(p => p.v))
  if (points.length < 2 || !(max > 0)) return null
  const { width, height, pad } = SPARK
  const x = (i: number) => pad + (i / (values.length - 1)) * (width - pad * 2)
  const y = (v: number) => height - pad - (v / max) * (height - pad * 2)
  const last = points[points.length - 1]
  return (
    <svg aria-hidden width={width} height={height} className="shrink-0">
      <polyline
        points={points.map(p => `${x(p.i).toFixed(1)},${y(p.v).toFixed(1)}`).join(' ')}
        fill="none"
        stroke="var(--text-faint)"
        strokeWidth={1.5}
        strokeLinejoin="round"
        strokeLinecap="round"
      />
      <circle cx={x(last.i)} cy={y(last.v)} r={2.5} fill="var(--text-secondary)" />
    </svg>
  )
}

function Card({
  label,
  value,
  valueTitle,
  unit,
  sub,
  delta,
  trend,
  onSub,
  subTitle,
  badge,
  cardRef,
  onOpen,
  open,
}: {
  label: string
  value: string
  /** 大数字的悬停提示（费用卡放完整金额） */
  valueTitle?: string
  unit?: string
  sub: string
  delta: { text: string; up: boolean } | null
  trend: Array<number | null>
  /** 副标题可以点（没有费用的记录 → 只看这些） */
  onSub?: () => void
  subTitle?: string
  /** 标签右边的小字（费用卡的「至少 / 估算」） */
  badge?: ReactNode
  cardRef?: RefObject<HTMLDivElement | null>
  /** 整张卡可以点（费用卡：弹出明细） */
  onOpen?: () => void
  open?: boolean
}) {
  useI18n()
  return (
    <div
      ref={cardRef}
      className={cn(
        // cn 不合并类名：bg-surface 和 bg-hover 同时在时 CSS 里排后面的 bg-surface 赢，开着时只能二选一
        'min-w-0 rounded-xl px-4 py-3.5 shadow-sm',
        open ? 'bg-hover' : 'bg-surface',
        onOpen &&
          'cursor-pointer transition-colors hover:bg-hover focus-visible:outline-2 focus-visible:outline-fg-muted',
      )}
      {...(onOpen && {
        role: 'button',
        tabIndex: 0,
        title: tr('usageCostCard.open'),
        'aria-haspopup': 'dialog' as const,
        'aria-expanded': open,
        onClick: onOpen,
        onKeyDown: (e: KeyboardEvent) => {
          if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return
          e.preventDefault()
          onOpen()
        },
      })}
    >
      <div className="flex items-baseline justify-between gap-2 text-meta text-fg-muted">
        <span className="flex min-w-0 items-baseline gap-1.5">
          <span className="truncate">{label}</span>
          {badge && <span className="shrink-0 text-[calc(11px*var(--font-scale,1))]">{badge}</span>}
        </span>
        {delta && (
          <span className="shrink-0 tabular-nums" title={tr('settings.usage.KpiCards.comparedWithPreviousPeriod')}>
            {delta.text}
          </span>
        )}
      </div>
      <div className="mt-1 flex items-end justify-between gap-2">
        <div
          className="min-w-0 truncate text-[calc(22px*var(--font-scale,1))] leading-tight font-semibold text-fg tabular-nums"
          title={valueTitle !== value ? valueTitle : undefined}
        >
          {value}
          {unit && <span className="ml-1 text-meta font-normal text-fg-muted">{unit}</span>}
        </div>
        <span title={tr('usageColumns.trend')} className="mb-0.5 shrink-0">
          <Sparkline values={trend} />
        </span>
      </div>
      {onSub ? (
        <button
          type="button"
          onClick={e => {
            // 卡片本身点了是弹出明细：副标题自己的动作不连带
            e.stopPropagation()
            onSub()
          }}
          title={subTitle}
          className="mt-1 block max-w-full truncate text-left text-meta text-fg-muted tabular-nums hover:text-fg"
        >
          {sub} ›
        </button>
      ) : (
        <div className="mt-1 truncate text-meta text-fg-muted tabular-nums" title={sub}>
          {sub}
        </div>
      )}
    </div>
  )
}
