import { useState, type PointerEvent, type ReactNode } from 'react'
import type { Element } from 'hast'
import {
  barGeometry,
  columnCenter,
  nearestColumn,
  niceMax,
  showAllNodes,
  SERIES_COLOR,
} from '@/features/usage/chartGeometry'
import { tr } from '@/i18n/core'
import { Segmented } from '@/ui/Segmented'
import { useHasPrivate } from '@/ui/privacy/store'
import { usePlotWidth } from '@/ui/usePlotWidth'
import { textOf } from './document'

const colors = [SERIES_COLOR.output, SERIES_COLOR.cache, SERIES_COLOR.input]
const elements = (node: Element) => node.children.filter((c): c is Element => c.type === 'element')

// 只接受简单的 GFM 表格。遇到链接、图片、缺项、混合单位等，保留原表，不猜测数值。
function chartData(node: Element) {
  const [head, body] = elements(node)
  if (head?.tagName !== 'thead' || body?.tagName !== 'tbody') return null
  const rows = elements(body)
  const header = elements(head)[0]
  if (!header || rows.length < 2 || rows.length > 48) return null
  const cells = elements(header)
  if (cells.length < 2 || cells.length > 4) return null
  const names = cells.map(c => textOf(c).trim())
  if (names.some(n => !n || n.length > 48) || new Set(names).size !== names.length) return null
  const units = names.slice(1).map(n => {
    const unit = n.match(/[（([]([^()（）[\]]+)[）)\]]$/)?.[1].trim() ?? n.match(/[%％]$/)?.[0]
    return unit === '％' ? '%' : (unit ?? '')
  })
  if (new Set(units).size > 1) return null
  const labels: string[] = []
  const series = names
    .slice(1)
    .map((name, i) => ({ name, color: colors[i], values: [] as number[], raw: [] as string[] }))
  let percent: boolean | undefined
  for (const row of [header, ...rows]) {
    const columns = elements(row)
    if (
      columns.length !== names.length ||
      columns.some(c => elements(c).some(el => !['strong', 'em'].includes(el.tagName) || elements(el).length))
    )
      return null
    if (row === header) continue
    const [label, ...values] = columns.map(c => textOf(c).trim())
    if (!label || label.length > 48 || labels.includes(label)) return null
    labels.push(label)
    for (const [i, raw] of values.entries()) {
      if (raw.length > 24 || !/^[+\-−]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?%?$/.test(raw)) return null
      const value = Number(raw.replaceAll(',', '').replace('−', '-').replace('%', ''))
      if (!Number.isFinite(value) || Math.abs(value) > 1e12 || (value !== 0 && Math.abs(value) < 1e-9)) return null
      percent ??= raw.endsWith('%')
      if (percent !== raw.endsWith('%')) return null
      series[i].values.push(value)
      series[i].raw.push(raw)
    }
  }
  if (percent && units[0] && units[0] !== '%') return null
  return { axis: names[0], series, labels, suffix: percent || units[0] === '%' ? '%' : '' }
}

export function VisualTable({ node, children }: { node?: Element; children: ReactNode }) {
  const data = node && chartData(node)
  const content = data && node ? textOf(node) : ''
  const privateData = useHasPrivate(content)
  if (!data || privateData) return children
  return (
    <Chart key={content} data={data}>
      {children}
    </Chart>
  )
}

const height = 152
type Display = 'bars' | 'lines' | 'table'

function Chart({ data, children }: { data: NonNullable<ReturnType<typeof chartData>>; children: ReactNode }) {
  const { axis, series, labels, suffix } = data
  const count = labels.length
  const [display, setDisplay] = useState<Display>(count > 10 ? 'lines' : 'bars')
  const [current, setCurrent] = useState(count - 1)
  const [hidden, setHidden] = useState<string[]>([])
  const [ref, width] = usePlotWidth<HTMLDivElement>()
  const visible = series.filter(s => !hidden.includes(s.name))
  const values = visible.flatMap(s => s.values)
  const step = niceMax(Math.max(...values.map(Math.abs)) / 2) || 1
  const low = Math.floor(Math.min(0, ...values) / step)
  const high = Math.max(low === 0 ? 1 : 0, Math.ceil(Math.max(...values) / step))
  const ticks = Array.from({ length: high - low + 1 }, (_, i) => (low + i) * step)
  const y = (value: number) => (height * (high - value / step)) / (high - low)
  const x = (i: number) => columnCenter(i, count, width)
  const { bar, slot } = barGeometry(count, width)
  const stride = Math.ceil(count / Math.max(1, Math.floor(width / 60)))
  const readout = visible.map(s => s.name + ' ' + s.raw[current]).join(', ')
  const pointAt = (e: PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect()
    setCurrent(nearestColumn(e.clientX - rect.left, count, rect.width))
  }

  return (
    <div data-visual-table="" className="my-3 min-w-0 rounded-lg border border-line-card bg-surface px-3 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 text-meta text-fg-muted">
          {axis}
          {display !== 'table' && <span className="ml-2 font-medium text-fg">{labels[current]}</span>}
        </div>
        <Segmented<Display>
          label={tr('visual.display')}
          value={display}
          onChange={setDisplay}
          size="sm"
          options={[
            { value: 'bars', label: tr('visual.bars') },
            { value: 'lines', label: tr('visual.lines') },
            { value: 'table', label: tr('visual.table') },
          ]}
        />
      </div>
      {display === 'table' ? (
        children
      ) : (
        <>
          <div role="group" aria-label={tr('visual.series')} className="mt-2 flex flex-wrap gap-x-3 gap-y-1">
            {series.map(s => {
              const on = !hidden.includes(s.name)
              return (
                <button
                  key={s.name}
                  type="button"
                  aria-pressed={on}
                  disabled={on && visible.length === 1}
                  onClick={() => setHidden(on ? [...hidden, s.name] : hidden.filter(k => k !== s.name))}
                  className="inline-flex min-w-0 items-center gap-1.5 rounded px-1 py-0.5 text-meta text-fg-secondary enabled:hover:bg-hover aria-[pressed=false]:opacity-50"
                >
                  <span className="size-2 shrink-0 rounded-full" style={{ background: s.color }} />
                  <span title={s.name} className={on ? 'truncate' : 'truncate line-through'}>
                    {s.name}
                  </span>
                  {on && <span className="font-medium text-fg tabular-nums">{s.raw[current]}</span>}
                </button>
              )
            })}
          </div>
          <div className="mt-4 flex min-w-0 gap-2 text-label text-fg-muted tabular-nums">
            <div className="flex flex-col-reverse justify-between text-right" style={{ height }}>
              {ticks.map(t => (
                <span key={t} className="leading-none" style={{ lineHeight: 0 }}>
                  {Number(t.toPrecision(4))}
                  {suffix}
                </span>
              ))}
            </div>
            <div className="min-w-0 flex-1">
              <div ref={ref} className="relative cursor-crosshair" onPointerMove={pointAt} onPointerDown={pointAt}>
                <svg width="100%" height={height} aria-hidden className="block overflow-visible">
                  {ticks.map(t => (
                    <line key={t} y1={y(t)} y2={y(t)} x2="100%" stroke="currentColor" opacity={t === 0 ? 0.45 : 0.18} />
                  ))}
                  {width > 0 && (
                    <>
                      <line
                        x1={x(current)}
                        x2={x(current)}
                        y2={height}
                        stroke="currentColor"
                        opacity={0.6}
                        strokeDasharray="3 3"
                      />
                      {visible.map((s, k) =>
                        display === 'lines' ? (
                          <g key={s.name} stroke={s.color}>
                            <polyline
                              fill="none"
                              strokeWidth={2}
                              strokeLinejoin="round"
                              points={s.values.map((v, i) => x(i) + ',' + y(v)).join(' ')}
                            />
                            {s.values.map(
                              (v, i) =>
                                (i === current || showAllNodes(count, width)) && (
                                  <circle
                                    key={i}
                                    cx={x(i)}
                                    cy={y(v)}
                                    r={i === current ? 4 : 2}
                                    strokeWidth={2}
                                    fill="var(--bg-surface)"
                                  />
                                ),
                            )}
                          </g>
                        ) : (
                          <g key={s.name} fill={s.color}>
                            {s.values.map((v, i) => (
                              <rect
                                key={i}
                                x={x(i) - bar / 2 + ((k + 0.05) * bar) / visible.length}
                                width={(0.9 * bar) / visible.length}
                                y={Math.min(y(0), y(v))}
                                height={Math.abs(y(v) - y(0))}
                                rx={2}
                                opacity={i === current ? 1 : 0.65}
                              />
                            ))}
                          </g>
                        ),
                      )}
                    </>
                  )}
                </svg>
                {labels.map(
                  (t, i) =>
                    i % stride === Math.floor(stride / 2) && (
                      <span
                        key={i}
                        className="absolute top-full mt-1 -translate-x-1/2 truncate text-center"
                        style={{
                          width: Math.min(slot * stride, 2 * (width - x(i))),
                          left: x(i),
                        }}
                      >
                        {t}
                      </span>
                    ),
                )}
              </div>
              <input
                type="range"
                className="mx-auto mt-7 block h-1.5 max-w-full cursor-pointer accent-accent"
                style={{ width: `calc(${100 - 100 / count}% + 1rem)` }}
                min={0}
                max={count - 1}
                value={current}
                aria-label={axis}
                aria-valuetext={labels[current] + ' · ' + readout}
                onChange={e => setCurrent(e.currentTarget.valueAsNumber)}
              />
            </div>
          </div>
        </>
      )}
    </div>
  )
}
