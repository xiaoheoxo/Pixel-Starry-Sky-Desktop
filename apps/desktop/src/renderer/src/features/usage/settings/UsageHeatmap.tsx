import { useState } from 'react'
import { useI18n } from '@/i18n/I18nProvider'
import { tr, getLocale } from '../../../i18n/core'
import { cacheHitRate, emptyTotals, mergeTotals, outputSpeed, totalTokens } from '@/features/usage/aggregate'
import { metricValue, type UsageMetric } from '@/features/usage/chartGeometry'
import { formatPercent, formatShortCost, formatTokens } from '@/features/usage/format'
import { COMPACT_WEEKS, compactStart, heatLevels, heatStats, monthLabels } from '@/features/usage/heatmap'
import type { UsageBucket } from '@/features/usage/types'
import { cn } from '@/ui'
import { formatMetric, metricLabel } from './UsageChart'

const LEVEL_BG = [
  'var(--bg-subtle)',
  'color-mix(in srgb, var(--chart-output) 28%, var(--bg-surface))',
  'color-mix(in srgb, var(--chart-output) 52%, var(--bg-surface))',
  'color-mix(in srgb, var(--chart-output) 76%, var(--bg-surface))',
  'var(--chart-output)',
]

/** 只画最近几周时一格的边长（px）：格子不跟着卡片变宽，右边留给统计 */
const COMPACT_CELL = 13

/**
 * 每天用量（docs/ui/usage-learn.md §2）：最近 53 周，一列一周、周一开头，单色四档；悬停看当天。
 * 本机记录的旧日子是空的：记录以前只留 90 天，速度从这个版本才开始记。
 * 最早的记录还在最近 18 周里时只画这 18 周（heatmap.ts compactStart），右边放活跃天数、最长连续、最高的一天、活跃日平均；
 * 攒够了自动变回 53 周。
 */
export function UsageHeatmap({
  days: allDays,
  metric,
  account = false,
  custom = false,
}: {
  days: UsageBucket[]
  metric: UsageMetric
  account?: boolean
  custom?: boolean
}) {
  useI18n()
  const [hover, setHover] = useState<{ i: number; x: number; y: number; flip: boolean } | null>(null)
  const from = custom ? 0 : compactStart(allDays)
  const days = from > 0 ? allDays.slice(from) : allDays
  const offset = custom && days.length ? (new Date(days[0].start).getDay() + 6) % 7 : 0
  const columns = Math.ceil((days.length + offset) / 7)
  const compact = custom ? columns <= COMPACT_WEEKS : from > 0
  const gridColumns = {
    gridTemplateColumns: compact ? `repeat(${columns}, ${COMPACT_CELL}px)` : `repeat(${columns}, minmax(0, 1fr))`,
  }
  const levels = heatLevels(days.map(d => metricValue(metric, d)))
  const locale = getLocale()
  const months = monthLabels(
    days,
    start => new Intl.DateTimeFormat(locale, { month: 'short' }).format(new Date(start)),
    offset,
  )
  const sum = emptyTotals()
  for (const d of days) mergeTotals(sum, d)
  const firstUsed = days.findIndex(d => d.records > 0)
  const speedHint =
    !account && firstUsed >= 0 && metric === 'speed' && days.some(d => d.records > 0 && outputSpeed(d) === null)
  const retentionHint =
    !custom && !account && firstUsed >= 0 && !speedHint && allDays.length - (from + firstUsed) <= 100
  // 只画最近几周时「慢慢攒满」那句放到右边的统计下面，不单独占一行
  const hint = speedHint
    ? tr('usageColumns.heatSpeed')
    : retentionHint && !compact
      ? tr('usageColumns.heatRetention')
      : null
  const stats = heatStats(days, d => metricValue(metric, d))
  const dayText = (start: number) =>
    new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' }).format(new Date(start))
  // 平均：命中率、速度是比值，直接按合计算；其余把合计摊到有记录的每一天
  const average =
    stats.active === 0
      ? '—'
      : metric === 'hit' || metric === 'speed'
        ? formatMetric(metric, { ...sum, start: 0 })
        : metric === 'turns'
          ? (sum.turns / stats.active).toFixed(1)
          : metric === 'tokens'
            ? formatTokens(totalTokens(sum) / stats.active)
            : formatShortCost({ ...sum, costUsd: sum.costUsd / stats.active })
  const summary = tr(account ? 'usageColumns.heatSumAccount' : 'usageColumns.heatSum', {
    p0: formatTokens(totalTokens(sum)),
    p1: (account ? sum.requests : sum.turns).toLocaleString('en-US'),
    p2: formatShortCost(sum),
  })
  const shown = hover && days[hover.i]
  // 周一、周三、周五、周日：2024-01-01 是周一
  const weekday = (offset: number) =>
    new Intl.DateTimeFormat(locale, { weekday: 'narrow' }).format(new Date(2024, 0, 1 + offset))

  return (
    <div data-usage-heatmap className="min-w-0">
      <div className="mb-3 flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <h4 className="text-ui font-medium text-fg">{tr('usageColumns.heatTitle')}</h4>
        <span className="text-meta text-fg-muted">
          {custom
            ? dayText(days[0].start) + ' → ' + dayText(days[days.length - 1].start)
            : compact
              ? tr('usageColumns.heatNoteWeeks', { p0: COMPACT_WEEKS })
              : tr(account ? 'usageColumns.heatNoteAccount' : 'usageColumns.heatNote')}{' '}
          · {metricLabel(metric, account)}
        </span>
      </div>
      {hint && <p className="mb-2 rounded-md bg-subtle px-2.5 py-1.5 text-meta text-fg-secondary">{hint}</p>}
      <div className={cn(compact && 'flex items-start gap-x-8 gap-y-3 @max-[700px]:flex-col')}>
        <div
          className={cn('relative', compact && 'shrink-0')}
          onMouseMove={e => {
            const index = (e.target as HTMLElement).dataset?.heatDay
            if (index === undefined) return setHover(null)
            const box = e.currentTarget.getBoundingClientRect()
            const x = e.clientX - box.left
            setHover({ i: Number(index), x, y: e.clientY - box.top, flip: x > box.width / 2 })
          }}
          onMouseLeave={() => setHover(null)}
        >
          <div aria-hidden className="mb-1 ml-5 grid h-4 gap-[3px] text-label text-fg-muted" style={gridColumns}>
            {months.map((label, i) => (
              <span key={i} className="overflow-visible whitespace-nowrap">
                {label}
              </span>
            ))}
          </div>
          <div className="flex">
            <div aria-hidden className="grid w-5 shrink-0 grid-rows-7 gap-[3px] text-label text-fg-muted">
              {[0, 1, 2, 3, 4, 5, 6].map(i => (
                <span key={i} className="flex items-center leading-none">
                  {i % 2 === 0 ? weekday(i) : ''}
                </span>
              ))}
            </div>
            <div
              role="img"
              aria-label={`${tr('usageColumns.heatTitle')}，${summary}`}
              className={cn('grid grid-flow-col grid-rows-7 gap-[3px]', !compact && 'flex-1')}
              style={gridColumns}
            >
              {days.map((d, i) => (
                <i
                  key={d.start}
                  data-heat-day={i}
                  className="aspect-square rounded-[2px]"
                  style={{ background: LEVEL_BG[levels[i]], gridRowStart: i === 0 && offset ? offset + 1 : undefined }}
                />
              ))}
            </div>
          </div>
          {shown && hover && (
            <div
              aria-hidden
              className="pointer-events-none absolute z-10 min-w-36 rounded-lg border border-line bg-popover px-3 py-2 text-meta whitespace-nowrap shadow-popover"
              style={{
                left: hover.x,
                top: hover.y,
                transform: `translate(${hover.flip ? 'calc(-100% - 12px)' : '12px'}, -100%)`,
              }}
            >
              <div className="mb-1 font-medium text-fg">{dayText(shown.start)}</div>
              {shown.records === 0 ? (
                <div className="text-fg-muted">{tr('usageColumns.heatEmpty')}</div>
              ) : (
                <div className="grid grid-cols-[auto_auto] gap-x-4 gap-y-0.5">
                  {[
                    ['Token', formatTokens(totalTokens(shown))],
                    [metricLabel('turns', account), String(shown.turns)],
                    [tr('settings.replyStats.cost'), formatShortCost(shown)],
                    [tr('settings.usage.KpiCards.cacheHit'), formatPercent(cacheHitRate(shown))],
                    ...(account ? [] : [[tr('usageColumns.tokenSpeed'), formatMetric('speed', shown)]]),
                  ].map(([name, value]) => (
                    <div key={name} className="contents">
                      <span className="text-fg-muted">{name}</span>
                      <span className="text-right text-fg tabular-nums">{value}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
        {compact && (
          <div className="grid min-w-0 flex-1 grid-cols-2 gap-x-6 gap-y-3 pt-5 @max-[700px]:pt-0">
            <HeatStat
              name={tr('usageColumns.heatActiveDays')}
              value={String(stats.active)}
              note={tr('usageColumns.heatOfDays', { p0: days.length })}
            />
            <HeatStat
              name={tr('usageColumns.heatStreak')}
              value={String(stats.streak)}
              note={tr('usageColumns.heatDays')}
            />
            <HeatStat
              name={tr('usageColumns.heatBest')}
              value={stats.best < 0 ? '—' : formatMetric(metric, days[stats.best])}
              note={stats.best < 0 ? undefined : dayText(days[stats.best].start)}
            />
            <HeatStat name={tr('usageColumns.heatAverage')} value={average} />
            {retentionHint && <p className="col-span-2 text-meta text-fg-faint">{tr('usageColumns.heatRetention')}</p>}
          </div>
        )}
      </div>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-meta text-fg-muted tabular-nums">
        <span>{summary}</span>
        <span aria-hidden className="inline-flex items-center gap-[3px]">
          {tr('usageColumns.heatLess')}
          {LEVEL_BG.map(bg => (
            <i key={bg} className="size-2.5 rounded-[2px]" style={{ background: bg }} />
          ))}
          {tr('usageColumns.heatMore')}
        </span>
      </div>
    </div>
  )
}

function HeatStat({ name, value, note }: { name: string; value: string; note?: string }) {
  return (
    <div className="min-w-0 text-meta text-fg-muted">
      <div className="truncate">{name}</div>
      <div className="mt-0.5 truncate text-ui font-medium text-fg tabular-nums">
        {value}
        {note && <span className="ml-1.5 text-meta font-normal text-fg-muted">{note}</span>}
      </div>
    </div>
  )
}
