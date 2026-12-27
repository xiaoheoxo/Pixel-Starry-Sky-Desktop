import { useI18n } from '@/i18n/I18nProvider'
import type { HTMLAttributes, ReactNode } from 'react'
import { CircleHelp } from 'lucide-react'
import { cn } from '@/ui'

/** 用量分布表与明细共用的单元格定义。 */
export interface UsageColumn<T> {
  key: string
  label: string
  /** 表头后面的「?」，悬停看说明 */
  help?: string
  /** 所属分组的名字，相邻同名的算一组；空串是没有组名但要和两边隔开；不写表示不分组 */
  group?: string
  /** 名称列：内容可以省略，占 26% 宽，最窄留 11em */
  fill?: boolean
  align?: 'left' | 'right'
  /** 表格宽度小于这个值时隐藏这一列（em）；不写表示一直显示。明细表隐藏的列要在展开详情里还能看到 */
  hideBelow?: UsageBreakpoint
  /** 额外样式，加在表头和单元格上 */
  className?: string
  /** 单元格样式（颜色、等宽字体等） */
  cellClass?: (row: T) => string
  render: (row: T) => ReactNode
  /** 悬停提示 */
  title?: (row: T) => string | undefined
}

// 类名要写全，Tailwind 才扫得到。阈值按英文（比中文宽）在真实界面量的
const HIDE_BELOW = {
  36: '@max-[36em]:hidden',
  40: '@max-[40em]:hidden',
  44: '@max-[44em]:hidden',
  50: '@max-[50em]:hidden',
  56: '@max-[56em]:hidden',
  58: '@max-[58em]:hidden',
  64: '@max-[64em]:hidden',
  70: '@max-[70em]:hidden',
} as const
const HIDE_FROM: Record<UsageBreakpoint, string> = {
  36: '@min-[36em]:hidden',
  40: '@min-[40em]:hidden',
  44: '@min-[44em]:hidden',
  50: '@min-[50em]:hidden',
  56: '@min-[56em]:hidden',
  58: '@min-[58em]:hidden',
  64: '@min-[64em]:hidden',
  70: '@min-[70em]:hidden',
}
export type UsageBreakpoint = keyof typeof HIDE_BELOW

const CELL_PAD = 'px-[1.08em] first:pl-2 last:pr-2 @max-[80em]:px-[0.7em]'
const GROUP_GAP = 'pl-[2.6em] @max-[80em]:pl-[1.6em]'
export interface GroupCell {
  key: string
  label: string
  colSpan: number
  /** 这个格子只在表格宽度 from ≤ w < to 时显示（列隐藏后跨的列数不同，每段一个格子） */
  from?: UsageBreakpoint
  to?: UsageBreakpoint
  gap: boolean
}

/** 组名那一行的格子 */
export function groupCells<T>(columns: Array<UsageColumn<T>>): GroupCell[] {
  const runs: Array<Array<UsageColumn<T>>> = []
  for (const c of columns) {
    const last = runs.at(-1)
    if (last && last[0].group === c.group) last.push(c)
    else runs.push([c])
  }
  return runs.flatMap((run, r) => {
    const cuts = [...new Set(run.flatMap(c => c.hideBelow ?? []))].sort((a, b) => a - b)
    return [undefined, ...cuts].flatMap((from, i) => {
      const colSpan = run.filter(c => !c.hideBelow || (from !== undefined && c.hideBelow <= from)).length
      if (!colSpan) return []
      return {
        key: `${r}-${from ?? 0}`,
        label: run[0].group ?? '',
        colSpan,
        from,
        to: cuts[i],
        gap: run[0].group !== undefined,
      }
    })
  })
}

/** 列表头和单元格共用的留白：一组的第一列多留一段 */
function columnClass<T>(columns: Array<UsageColumn<T>>, i: number): string {
  const c = columns[i]
  const startsGroup = i > 0 && c.group !== undefined && columns[i - 1].group !== c.group
  return cn(
    CELL_PAD,
    startsGroup && GROUP_GAP,
    c.align === 'right' ? 'text-right' : 'text-left',
    c.hideBelow && HIDE_BELOW[c.hideBelow],
    c.className,
  )
}

/** 表格本体：表头（组名 + 列名）和隔行底色的行 */
export function UsageGrid<T>({
  columns,
  rows,
  rowKey,
  rowProps,
}: {
  columns: Array<UsageColumn<T>>
  rows: T[]
  rowKey: (row: T) => string
  rowProps?: (row: T) => HTMLAttributes<HTMLTableRowElement>
}) {
  return (
    // 字号调到最大、窗口又最小时才用得上横向滚动，其余宽度靠隐藏列放下
    <div className="overflow-x-auto">
      <table className="w-full whitespace-nowrap text-list tabular-nums">
        <thead>
          {columns.some(c => c.group) && (
            <tr>
              {groupCells(columns).map(g => (
                <th
                  key={g.key}
                  colSpan={g.colSpan}
                  className={cn(
                    CELL_PAD,
                    g.gap && GROUP_GAP,
                    'pb-0.5 text-left font-normal',
                    g.from && HIDE_BELOW[g.from],
                    g.to && HIDE_FROM[g.to],
                  )}
                >
                  <span className="text-label text-fg-faint">{g.label}</span>
                </th>
              ))}
            </tr>
          )}
          <tr>
            {columns.map((c, i) => (
              <th key={c.key} className={cn('pb-2 font-normal', columnClass(columns, i))}>
                <span className="text-meta text-fg-muted">
                  {c.label}
                  {c.help && <HelpMark text={c.help} />}
                </span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, r) => {
            const { className, ...props } = rowProps?.(row) ?? {}
            return (
              <tr key={rowKey(row)} {...props} className={cn('cursor-default', r % 2 === 0 && 'bg-subtle', className)}>
                {columns.map((c, i) => (
                  <td
                    key={c.key}
                    title={c.title?.(row)}
                    className={cn(
                      'h-[2.9em] py-0.5',
                      columnClass(columns, i),
                      c.fill && 'w-[26%] max-w-0 min-w-[11em] truncate',
                      c.cellClass?.(row) ?? 'text-fg-secondary',
                    )}
                  >
                    {c.render(row)}
                  </td>
                ))}
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

/** 表头后面的「?」 */
export function HelpMark({ text }: { text: string }) {
  return (
    <span role="img" aria-label={text} title={text} className="ml-0.5 inline-block align-[-1.5px] text-fg-faint">
      <CircleHelp size={11} strokeWidth={1.5} aria-hidden />
    </span>
  )
}

/** 速度：287 tok/s，单位小一号；没有时「—」 */
export function SpeedCell({ speed }: { speed: number | null }) {
  if (speed === null) return <>—</>
  return (
    <>
      {Math.round(speed)} <span className="text-label text-fg-muted">tok/s</span>
    </>
  )
}

/** 费用：金额突出，前面的 ≈ / ≥ 调淡 */
export function CostCell({ text }: { text: string }) {
  const prefix = /^[≈≥] /.exec(text)?.[0]
  return (
    <>
      {prefix && <span className="font-normal text-fg-muted">{prefix}</span>}
      {prefix ? text.slice(prefix.length) : text}
    </>
  )
}
export const COST_CELL_CLASS = 'font-semibold text-fg'

/** 详情卡片：字段网格（窄时两列）+ 底部一行（ID、按钮） */
export function UsageDetailCard({
  fields,
  footer,
}: {
  fields: Array<[label: string, value: string, layout?: 'wrap']>
  footer: ReactNode
}) {
  useI18n()
  return (
    <div className="@container rounded-lg bg-subtle/75 p-3.5">
      <dl className="grid grid-cols-3 gap-x-6 gap-y-2 text-meta @max-[520px]:grid-cols-2">
        {fields.map(([k, v, layout]) => (
          <div key={k} className="min-w-0">
            <dt className="truncate text-fg-muted">{k}</dt>
            <dd className={cn('text-fg tabular-nums', layout === 'wrap' ? 'whitespace-normal' : 'truncate')} title={v}>
              {v}
            </dd>
          </div>
        ))}
      </dl>
      <div className="mt-3 flex min-w-0 items-center justify-between gap-3 border-t border-line-subtle/55 pt-2.5">
        {footer}
      </div>
    </div>
  )
}
