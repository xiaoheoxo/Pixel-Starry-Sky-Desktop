import { useEffect, useRef, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { tr } from '@/i18n/core'
import { useI18n } from '@/i18n/I18nProvider'
import { Button, Popover, Select, cn } from '@/ui'
import { FIELD } from '@/features/panel/ToolsUi'
import { DIMENSION_LABEL, dimLabel } from '../format'
import { readUsageSummary, type UsageQuery } from '../source'
import type { UsageSummary } from '../types'
import { customRangeProblem, customRangeText, dayTime, dayValue, parseRange, rangeFields } from './customRangeText'

interface Props {
  query: UsageQuery
  onChange: (next: UsageQuery) => void
  summary: UsageSummary | null
  /** 账号调用只支持按日期、账单模型查询。 */
  accountModels?: string[]
}

export function CustomRangeButton(props: Props) {
  useI18n()
  const anchor = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const { range } = props.query
  const custom = typeof range !== 'string'
  return (
    <>
      <button
        ref={anchor}
        type="button"
        data-usage-custom-range
        aria-pressed={custom}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className={cn(
          'press inline-flex h-8 max-w-full items-center gap-1 whitespace-nowrap rounded-lg border px-3 text-ui tabular-nums',
          custom
            ? 'border-line bg-surface font-medium text-fg shadow-sm'
            : 'border-transparent bg-subtle text-fg-muted hover:text-fg',
        )}
      >
        <span className="truncate">{custom ? customRangeText(range) : tr('usage.range.custom')}</span>
        <ChevronDown size={14} strokeWidth={1.5} className="shrink-0" />
      </button>
      <Popover
        open={open}
        onClose={() => setOpen(false)}
        anchor={anchor}
        layer="dialog"
        role="dialog"
        aria-label={tr('usage.range.customTitle')}
        className="w-[368px] p-4"
      >
        <FilterForm
          {...props}
          onChange={next => {
            props.onChange(next)
            setOpen(false)
          }}
        />
      </Popover>
    </>
  )
}

const localFields = ['route', 'engine', 'model', 'account'] as const
const accountFields = ['model'] as const

function FilterForm({ query, onChange, summary, accountModels }: Props) {
  const local = accountModels === undefined
  const now = Date.now()
  const [dates, setDates] = useState(() => rangeFields(query.range, now))
  const [filter, setFilter] = useState(query.filter)
  const { from, to } = dates
  const [preset, setPreset] = useState(query.range)
  const range = parseRange(dates, preset, now)
  const problem = range ? null : (customRangeProblem(from, to) ?? tr('usage.range.invalidTime'))
  const initial = rangeFields(query.range, now)
  const reuse =
    initial.from === from &&
    initial.to === to &&
    !(typeof query.range === 'object' && query.range.exact) &&
    Object.values(query.filter).every(v => v === undefined)
  const [choices, setChoices] = useState(summary?.groups)
  const [failed, setFailed] = useState(false)
  // 用整个日期范围的分组，不能从当前一页或已经筛选过的结果推断选项。
  useEffect(() => {
    if (!local || reuse || customRangeProblem(from, to) || to > dayValue(Date.now())) return
    let cancelled = false
    const timer = setTimeout(() => {
      readUsageSummary({ from: dayTime(from)!, to: dayTime(to)! })
        .then(result => {
          if (!cancelled) {
            setChoices(result.groups)
            setFailed(false)
          }
        })
        .catch(() => !cancelled && setFailed(true))
    }, 180)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [local, reuse, from, to])

  const groups = reuse ? summary?.groups : choices
  return (
    <form
      onSubmit={e => {
        e.preventDefault()
        if (range) onChange({ range, filter })
      }}
      className="flex flex-col gap-3 text-meta text-fg-secondary"
    >
      <div className="flex items-center justify-between gap-2">
        <strong className="text-ui font-medium text-fg">{tr('usage.range.customTitle')}</strong>
        <button
          type="button"
          className="text-fg-muted hover:text-fg"
          onClick={() => {
            setPreset('7d')
            setDates(rangeFields('7d', Date.now()))
            setFilter({})
          }}
        >
          {tr('usage.range.reset')}
        </button>
      </div>
      {(['from', 'to'] as const).map(side => {
        const start = side === 'from'
        const clock = start ? 'start' : 'end'
        const label = tr(start ? 'usage.range.from' : 'usage.range.to')
        return (
          <div key={side} className="flex items-center gap-2">
            <span className="w-16 shrink-0">{label}</span>
            <input
              aria-label={label}
              type="date"
              value={dates[side]}
              min={start ? undefined : from}
              max={start && to ? to : dayValue(now)}
              onChange={e => setDates({ ...dates, [side]: e.target.value })}
              className={cn(FIELD, 'flex-1 px-2! tabular-nums')}
            />
            {local && (
              <input
                aria-label={label}
                type="time"
                value={dates[clock]}
                onChange={e => setDates({ ...dates, [clock]: e.target.value })}
                className={cn(FIELD, 'w-28! px-2! tabular-nums')}
              />
            )}
          </div>
        )
      })}
      <div className="flex flex-col gap-3 border-y border-line py-3">
        {(local ? localFields : accountFields).map(dim => {
          const label = dim === 'model' ? tr(local ? 'usage.range.model' : 'usageCalls.bill') : DIMENSION_LABEL[dim]
          const keys = new Set(accountModels ?? groups?.[dim]?.map(row => row.key))
          const value = filter[dim]
          if (value !== undefined) keys.add(value)
          // 空串是旧记录的「未知账号」，与「全部」分开编码。
          const options = [
            { value: '', label: tr('usageCalls.all') },
            ...Array.from(keys, key => ({ value: ':' + key, label: dimLabel(dim, key) })),
          ]
          return (
            <div key={dim} className="flex items-center gap-2">
              <span className="w-16 shrink-0">{label}</span>
              <Select
                label={label}
                className="w-full!"
                fitContent
                value={value === undefined ? '' : ':' + value}
                options={options}
                onChange={v => setFilter({ ...filter, [dim]: v ? v.slice(1) : undefined })}
              />
            </div>
          )
        })}
      </div>
      <div className="flex items-center justify-between gap-2">
        <span role="status" className={problem || failed ? 'text-danger' : 'text-fg-muted'}>
          {problem ?? (failed ? tr('usage.range.optionsFailed') : local && tr('usage.range.ended'))}
        </span>
        <Button type="submit" variant="primary" disabled={!range}>
          {tr('usage.range.apply')}
        </Button>
      </div>
    </form>
  )
}
