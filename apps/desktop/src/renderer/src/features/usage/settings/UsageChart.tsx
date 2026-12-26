import { useI18n } from '@/i18n/I18nProvider'
import { tr, getLocale } from '../../../i18n/core'
import { useLayoutEffect, useState, type KeyboardEvent } from 'react'
import { ChartColumn, ChartLine } from 'lucide-react'
import { cn } from '@/ui'
import { scrollPaneOf } from '@/ui/scrollInPane'
import { averageFirstToken, cacheHitRate, outputSpeed } from '@/features/usage/aggregate'
import {
  formatFirstToken,
  formatPercent,
  formatShortCost,
  formatTokens,
  formatTotalCost,
} from '@/features/usage/format'
import type { UsageBucket } from '@/features/usage/types'
import {
  BAR_COLOR,
  SERIES_COLOR,
  SERIES_KEYS,
  SERIES_VALUE,
  axisTicks,
  columnCenter,
  lineMax,
  metricValue,
  nearestColumn,
  niceMax,
  stackMax,
  type PlotSeries,
  type SeriesKey,
  type UsageMetric,
} from '@/features/usage/chartGeometry'
import {
  setChartStyle,
  setChartView,
  toggleSeries,
  useChartPrefs,
  type ChartStyle,
  type ChartView,
} from '@/features/usage/chartStyle'
import { TOKEN_KINDS, type TokenKind } from '@/features/usage/tokenKinds'
import { LinePlot } from './LineChart'
import { BarPlot } from './DailyChart'

const SERIES_LABEL: Record<SeriesKey, () => string> = {
  input: () => tr('session.turnStatsData.input'),
  cache: () => tr('session.turnStatsData.cacheRead'),
  output: () => tr('session.live.SessionStrips.output'),
}

const STYLES: Array<{ value: ChartStyle; icon: typeof ChartLine; label: () => string }> = [
  { value: 'line', icon: ChartLine, label: () => tr('settings.usage.UsageChart.line') },
  { value: 'bar', icon: ChartColumn, label: () => tr('settings.usage.UsageChart.bar') },
]

const VIEWS: Array<{ value: ChartView; label: () => string }> = [
  { value: 'split', label: () => tr('usageColumns.split') },
  { value: 'stack', label: () => tr('usageColumns.combined') },
]

const HEIGHT = 140
/** 分项时每张小图的高度 */
const SPLIT_HEIGHT = 88
export function metricLabel(metric: UsageMetric, account = false): string {
  if (metric === 'tokens') return 'Token'
  if (metric === 'turns')
    return tr(account ? 'settings.usage.Distribution.requests' : 'settings.usage.Distribution.turns')
  if (metric === 'cost') return tr('settings.replyStats.cost')
  return tr(metric === 'hit' ? 'settings.usage.KpiCards.cacheHit' : 'usageColumns.tokenSpeed')
}

/** 一格的数值写成字；null 是「—」 */
export function formatMetric(metric: UsageMetric, b: UsageBucket): string {
  const v = metricValue(metric, b)
  if (v === null) return '—'
  if (metric === 'tokens') return formatTokens(v)
  if (metric === 'turns') return String(v)
  if (metric === 'cost') return formatShortCost(b)
  return metric === 'hit' ? formatPercent(v) : `${Math.round(v)} tok/s`
}

function formatAxis(metric: UsageMetric, v: number): string {
  if (metric === 'tokens') return formatTokens(v)
  if (metric === 'cost') return `$${v >= 100 ? Math.round(v) : v}`
  if (metric === 'hit') return formatPercent(v)
  return String(Math.round(v))
}

/** 设置搜索按这个标题找到图表（searchIndex.ts） */
export const CHART_SETTING_TITLE = '用量图表样式'

function bucketLabel(start: number, bucket: 'hour' | 'day'): string {
  return new Intl.DateTimeFormat(
    getLocale(),
    bucket === 'hour' ? { hour: 'numeric' } : { month: 'short', day: 'numeric' },
  ).format(new Date(start))
}

function useWidth<T extends HTMLElement>(): [(el: T | null) => void, number] {
  // 元素存在 state 里：分项 / 合计换着挂载时，换了元素要重新量
  const [el, setEl] = useState<T | null>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    if (!el) return
    setWidth(el.clientWidth)
    const observer = new ResizeObserver(() => setWidth(el.clientWidth))
    // 查看调用明细时，屏幕外的图表不用跟着窗口逐帧重绘。滚回图表前恢复测量。
    const visible = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) observer.observe(el)
        else observer.unobserve(el)
      },
      { root: scrollPaneOf(el), rootMargin: '64px 0px' },
    )
    visible.observe(el)
    return () => {
      visible.disconnect()
      observer.disconnect()
    }
  }, [el])
  return [setEl, width]
}

/** ← → Home End 换格，Esc 收起明细 */
function moveHover(
  e: KeyboardEvent,
  count: number,
  hover: number | null,
  setHover: (next: number | null) => void,
): void {
  if (!count) return
  const last = count - 1
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    e.preventDefault()
    const step = e.key === 'ArrowLeft' ? -1 : 1
    setHover(Math.min(last, Math.max(0, (hover ?? (step < 0 ? count : -1)) + step)))
  } else if (e.key === 'Home' || e.key === 'End') {
    e.preventDefault()
    setHover(e.key === 'Home' ? 0 : last)
  } else if (e.key === 'Escape' && hover !== null) {
    e.stopPropagation()
    setHover(null)
  }
}

/** 横轴的日期 / 小时：两头靠边对齐，中间的对着格子中心 */
function AxisLabels({ ticks, count, text }: { ticks: number[]; count: number; text: (i: number) => string }) {
  const last = count - 1
  return (
    <div aria-hidden className="relative mt-1.5 h-4 text-label text-fg-faint tabular-nums">
      {ticks.map(i => (
        <span
          key={i}
          className="absolute top-0 whitespace-nowrap"
          style={
            i === 0
              ? { left: 0 }
              : i === last
                ? { right: 0 }
                : { left: `${((i + 0.5) / count) * 100}%`, transform: 'translateX(-50%)' }
          }
        >
          {text(i)}
        </span>
      ))}
    </div>
  )
}

/**
 * 用量图表（docs/ui/usage-chart-style.md）：折线节点图（默认）或堆叠柱状图，右上角切换；
 * 图例可以关掉系列，纵轴按剩下的重新取整；悬停 / 键盘 ← → 显示浮动明细。只有一条纵轴。
 * 看 Token 时可以选「分项」（默认）：四类 Token 各一张小图、各用自己的纵轴，新增输入和输出不会被缓存读压到贴底（SplitCharts）。
 */
export function UsageChart({
  buckets,
  bucket,
  metric = 'tokens',
  account = false,
}: {
  buckets: UsageBucket[]
  bucket: 'hour' | 'day'
  metric?: UsageMetric
  account?: boolean
}) {
  useI18n()
  const { style, view, hidden } = useChartPrefs()
  const keys = SERIES_KEYS.filter(k => !hidden.includes(k))
  const [plotRef, width] = useWidth<HTMLDivElement>()
  const [hover, setHover] = useState<number | null>(null)
  const n = buckets.length
  const last = n - 1

  const stacked = metric === 'tokens'
  const split = stacked && view === 'split'
  const totals = buckets.map(b =>
    split
      ? b.input + b.cacheRead + b.cacheWrite + b.output
      : stacked
        ? keys.reduce((sum, k) => sum + SERIES_VALUE[k](b), 0)
        : (metricValue(metric, b) ?? 0),
  )
  const peak = totals.indexOf(Math.max(0, ...totals))
  // 命中率的纵轴固定到 100%，不然 90% 和 95% 差得像翻了一倍
  const scale =
    metric === 'hit'
      ? 1
      : stacked
        ? niceMax(style === 'line' ? lineMax(buckets, keys) : stackMax(buckets, keys))
        : niceMax(Math.max(0, ...totals))
  const label = (i: number) => bucketLabel(buckets[i].start, bucket)
  const ticks = axisTicks(n, width, bucket)
  const tickText = (i: number) =>
    i === last ? tr(bucket === 'hour' ? 'settings.usage.DailyChart.now' : 'settings.usage.DailyChart.today') : label(i)
  // 柱状图用同一色系的三档（参考图），折线图三个系列颜色分得开；图例、浮动明细跟着当前样式
  const colors = style === 'bar' ? BAR_COLOR : SERIES_COLOR
  const series: PlotSeries[] = stacked
    ? keys.map(k => ({ key: k, color: colors[k], value: SERIES_VALUE[k] }))
    : [{ key: metric, color: 'var(--chart-output)', value: b => metricValue(metric, b) }]
  const peakText = stacked ? formatTokens(totals[peak] ?? 0) : buckets[peak] ? formatMetric(metric, buckets[peak]) : ''
  const period =
    bucket === 'hour' ? tr('settings.usage.DailyChart.todayByHour') : tr('settings.account.PlanStore.daily')

  return (
    <div data-setting-title={CHART_SETTING_TITLE} className="rounded-md">
      <div className="mb-3 flex min-h-7 flex-wrap items-center justify-between gap-x-3 gap-y-2 text-meta">
        <span className="text-fg-muted tabular-nums">
          {!stacked && `${metricLabel(metric, account)} · `}
          {totals[peak] > 0
            ? tr('settings.usage.DailyChart.peak', { p0: peakText, p1: label(peak) })
            : tr('settings.usage.DailyChart.noUsageInThis')}
        </span>
        <div className="flex shrink-0 items-center gap-3">
          {/* 只有 Token 合在一张图上时有三条线；分项每张小图自己写了名字，其余一条线，上面已经写了名字 */}
          <div
            className={cn('flex items-center gap-1', (!stacked || split) && 'hidden')}
            aria-label={tr('settings.usage.DailyChart.legend')}
            role="group"
          >
            {SERIES_KEYS.map(k => {
              const on = !hidden.includes(k)
              const locked = on && keys.length === 1
              return (
                <button
                  key={k}
                  type="button"
                  aria-pressed={on}
                  aria-disabled={locked || undefined}
                  title={
                    locked
                      ? tr('settings.usage.UsageChart.keepOne')
                      : tr('settings.usage.UsageChart.toggleSeries', { p0: SERIES_LABEL[k]() })
                  }
                  onClick={() => toggleSeries(k)}
                  className={cn(
                    'flex h-6 items-center gap-1 rounded-md px-1.5 hover:bg-hover',
                    on ? 'text-fg-muted' : 'text-fg-faint line-through opacity-60',
                    locked && 'cursor-default hover:bg-transparent',
                  )}
                >
                  <span className="size-2 rounded-[2px]" style={{ background: colors[k] }} />
                  {SERIES_LABEL[k]()}
                </button>
              )
            })}
          </div>
          {stacked && (
            <div
              role="radiogroup"
              aria-label={tr('usageColumns.chartView')}
              className="inline-flex rounded-md bg-subtle p-0.5"
            >
              {VIEWS.map(({ value, label: name }) => (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={view === value}
                  onClick={() => setChartView(value)}
                  className={cn(
                    'press inline-flex h-6 items-center rounded-[5px] border px-2',
                    view === value
                      ? 'border-line bg-surface text-fg shadow-sm'
                      : 'border-transparent text-fg-muted hover:text-fg',
                  )}
                >
                  {name()}
                </button>
              ))}
            </div>
          )}
          <div
            role="radiogroup"
            aria-label={tr('settings.usage.UsageChart.style')}
            className="inline-flex rounded-md bg-subtle p-0.5"
          >
            {STYLES.map(({ value, icon: Icon, label: name }) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={style === value}
                aria-label={name()}
                title={name()}
                onClick={() => setChartStyle(value)}
                className={cn(
                  'press inline-flex size-6 items-center justify-center rounded-[5px] border',
                  style === value
                    ? 'border-line bg-surface text-fg shadow-sm'
                    : 'border-transparent text-fg-muted hover:text-fg',
                )}
              >
                <Icon size={14} strokeWidth={1.5} />
              </button>
            ))}
          </div>
        </div>
      </div>

      {split ? (
        <SplitCharts buckets={buckets} bucket={bucket} style={style} label={label} tickText={tickText} />
      ) : (
        <>
          {/* 纵轴只在右上角写最大值（参考图），不占左边的宽度 */}
          <div aria-hidden className="h-4 text-right text-label text-fg-faint tabular-nums">
            {scale > 0 && formatAxis(metric, scale)}
          </div>
          <div>
            <div
              ref={plotRef}
              role="img"
              tabIndex={0}
              aria-label={tr(
                style === 'line' ? 'settings.usage.UsageChart.lineAria' : 'settings.usage.DailyChart.usageChartPeak',
                { p0: period, p1: peakText },
              )}
              aria-description={tr('settings.usage.UsageChart.keyboardHint')}
              className="relative min-w-0 flex-1 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-accent-line"
              style={{ height: HEIGHT }}
              onMouseMove={e => {
                const rect = e.currentTarget.getBoundingClientRect()
                setHover(nearestColumn(e.clientX - rect.left, n, rect.width))
              }}
              onMouseLeave={() => setHover(null)}
              onBlur={() => setHover(null)}
              onKeyDown={e => moveHover(e, n, hover, setHover)}
            >
              {/* 网格线：一半处一条很淡的线，底边实线 */}
              {scale > 0 && (
                <span
                  aria-hidden
                  className="absolute inset-x-0 border-t border-dashed border-line-subtle opacity-70"
                  style={{ top: HEIGHT / 2 }}
                />
              )}
              <span aria-hidden className="absolute inset-x-0 bottom-0 border-t border-line" />
              {style === 'line' ? (
                <LinePlot buckets={buckets} series={series} scale={scale} width={width} height={HEIGHT} hover={hover} />
              ) : (
                <BarPlot buckets={buckets} series={series} scale={scale} width={width} height={HEIGHT} hover={hover} />
              )}
              {hover !== null && width > 0 && buckets[hover] && (
                <Tooltip
                  colors={colors}
                  account={account}
                  bucket={buckets[hover]}
                  title={label(hover)}
                  current={hover === last}
                  x={columnCenter(hover, n, width)}
                  flip={columnCenter(hover, n, width) > width / 2}
                />
              )}
            </div>
          </div>

          <AxisLabels ticks={ticks} count={n} text={tickText} />

          {/* 键盘换格时读屏读出这一格 */}
          <p className="sr-only" aria-live="polite">
            {hover !== null && buckets[hover] ? summary(buckets[hover], label(hover), hover === last) : ''}
          </p>
        </>
      )}
    </div>
  )
}

/**
 * 分项：四类 Token 各一张小图（features/usage/tokenKinds.ts 的顺序和颜色），各用自己的纵轴。
 * 四张图共用悬停的那一格：标题右边的合计换成那一格的数值，日期写在上面一行；键盘 ← → 一样。
 */
function SplitCharts({
  buckets,
  bucket,
  style,
  label,
  tickText,
}: {
  buckets: UsageBucket[]
  bucket: 'hour' | 'day'
  style: ChartStyle
  label: (i: number) => string
  tickText: (i: number) => string
}) {
  useI18n()
  const [hover, setHover] = useState<number | null>(null)
  const n = buckets.length
  const shown = hover !== null ? buckets[hover] : undefined
  return (
    <div>
      <div
        role="group"
        tabIndex={0}
        aria-label={tr('settings.usage.DailyChart.legend')}
        aria-description={tr('settings.usage.UsageChart.keyboardHint')}
        className="grid grid-cols-2 gap-x-6 gap-y-4 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-accent-line @max-[700px]:grid-cols-1"
        onMouseLeave={() => setHover(null)}
        onBlur={() => setHover(null)}
        onKeyDown={e => moveHover(e, n, hover, setHover)}
      >
        {TOKEN_KINDS.map(k => (
          <SplitPanel
            key={k.key}
            kind={k.key}
            color={k.color}
            name={k.label()}
            buckets={buckets}
            bucket={bucket}
            style={style}
            hover={hover}
            onHover={setHover}
            hoverTitle={shown && hover !== null ? label(hover) : undefined}
            tickText={tickText}
          />
        ))}
      </div>
      <p className="mt-2.5 text-meta text-fg-faint">{tr('usageColumns.splitNote')}</p>
      <p className="sr-only" aria-live="polite">
        {shown && hover !== null ? summary(shown, label(hover), hover === n - 1) : ''}
      </p>
    </div>
  )
}

function SplitPanel({
  kind,
  color,
  name,
  buckets,
  bucket,
  style,
  hover,
  onHover,
  hoverTitle,
  tickText,
}: {
  kind: TokenKind
  color: string
  name: string
  buckets: UsageBucket[]
  bucket: 'hour' | 'day'
  style: ChartStyle
  hover: number | null
  onHover: (i: number | null) => void
  /** 悬停那一格的日期 / 小时；没有悬停时不传，右边写这段时间的合计 */
  hoverTitle: string | undefined
  tickText: (i: number) => string
}) {
  const [plotRef, width] = useWidth<HTMLDivElement>()
  const n = buckets.length
  const series: PlotSeries[] = [{ key: kind, color, value: b => b[kind] }]
  const scale = niceMax(Math.max(0, ...buckets.map(b => b[kind])))
  const value = hover !== null && buckets[hover] ? buckets[hover][kind] : buckets.reduce((sum, b) => sum + b[kind], 0)
  return (
    <div className="min-w-0 text-meta">
      <div className="flex items-baseline gap-1.5">
        <span className="size-2 shrink-0 self-center rounded-[2px]" style={{ background: color }} />
        <span className="truncate text-fg-secondary">{name}</span>
        {hoverTitle && <span className="shrink-0 text-fg-faint">{hoverTitle}</span>}
        <b className="ml-auto shrink-0 font-medium text-fg tabular-nums">{formatTokens(value)}</b>
      </div>
      <div aria-hidden className="h-4 text-right text-label text-fg-faint tabular-nums">
        {scale > 0 && formatTokens(scale)}
      </div>
      <div
        ref={plotRef}
        className="relative"
        style={{ height: SPLIT_HEIGHT }}
        onMouseMove={e => {
          const rect = e.currentTarget.getBoundingClientRect()
          onHover(nearestColumn(e.clientX - rect.left, n, rect.width))
        }}
      >
        {scale > 0 && (
          <span
            aria-hidden
            className="absolute inset-x-0 border-t border-dashed border-line-subtle opacity-70"
            style={{ top: SPLIT_HEIGHT / 2 }}
          />
        )}
        <span aria-hidden className="absolute inset-x-0 bottom-0 border-t border-line" />
        {style === 'line' ? (
          <LinePlot buckets={buckets} series={series} scale={scale} width={width} height={SPLIT_HEIGHT} hover={hover} />
        ) : (
          <BarPlot buckets={buckets} series={series} scale={scale} width={width} height={SPLIT_HEIGHT} hover={hover} />
        )}
      </div>
      <AxisLabels ticks={axisTicks(n, width, bucket)} count={n} text={tickText} />
    </div>
  )
}

function summary(b: UsageBucket, title: string, current: boolean): string {
  const parts = SERIES_KEYS.map(k => `${SERIES_LABEL[k]()} ${formatTokens(SERIES_VALUE[k](b))}`)
  return [
    current ? `${title}（${tr('settings.usage.UsageChart.inProgress')}）` : title,
    ...parts,
    `${tr('settings.usage.KpiCards.cacheHit')} ${formatPercent(cacheHitRate(b))}`,
    `${tr('settings.replyStats.cost')} ${formatTotalCost(b)}`,
  ].join('，')
}

/** 浮动明细：数值用正文色，系列只靠左边的色块区分；靠右半边时翻到左侧。
 *  比图高：底边对齐图的底边往上长（卡片 overflow-hidden，图上面有标题行和刻度，下面只有一行日期） */
function Tooltip({
  colors,
  account,
  bucket: b,
  title,
  current,
  x,
  flip,
}: {
  colors: Record<SeriesKey, string>
  account: boolean
  bucket: UsageBucket
  title: string
  current: boolean
  x: number
  flip: boolean
}) {
  useI18n()
  const row = (name: string, value: string, color: string) => (
    <div key={name} className="flex items-center gap-2">
      <span className="size-2 shrink-0 rounded-[2px]" style={{ background: color }} />
      <span className="flex-1 text-fg-secondary">{name}</span>
      <span className="text-fg tabular-nums">{value}</span>
    </div>
  )
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute bottom-0 z-10 min-w-44 rounded-lg border border-line bg-popover px-3 py-2 text-meta whitespace-nowrap shadow-popover"
      style={{ left: x, transform: flip ? 'translateX(calc(-100% - 12px))' : 'translateX(12px)' }}
    >
      <div className="mb-1.5 font-medium text-fg">
        {title}
        {current && (
          <span className="ml-1.5 font-normal text-fg-muted">{tr('settings.usage.UsageChart.inProgress')}</span>
        )}
      </div>
      <div className="flex flex-col gap-0.5">
        {SERIES_KEYS.map(k => row(SERIES_LABEL[k](), formatTokens(SERIES_VALUE[k](b)), colors[k]))}
      </div>
      {/* 不画在图上的几项：两列排，明细不至于比图还高 */}
      <div className="mt-1.5 grid grid-cols-[auto_auto] gap-x-4 gap-y-0.5 border-t border-line-subtle pt-1.5">
        {[
          [tr('settings.usage.DailyChart.total'), formatTokens(b.input + b.cacheRead + b.cacheWrite + b.output)],
          [tr('settings.usage.UsageChart.cacheWriteIncluded'), formatTokens(b.cacheWrite)],
          [tr('settings.usage.KpiCards.cacheHit'), formatPercent(cacheHitRate(b))],
          [tr('settings.replyStats.cost'), formatShortCost(b)],
          [metricLabel('turns', account), String(b.turns)],
          ...(outputSpeed(b) === null ? [] : [[tr('usageColumns.tokenSpeed'), formatMetric('speed', b)]]),
          ...(averageFirstToken(b) === null
            ? []
            : [[tr('settings.usage.RemoteCallsTable.firstToken'), formatFirstToken(averageFirstToken(b))]]),
        ].map(([name, value]) => (
          <div key={name} className="flex justify-between gap-2">
            <span className="text-fg-muted">{name}</span>
            <span className="text-fg tabular-nums">{value}</span>
          </div>
        ))}
      </div>
    </div>
  )
}
