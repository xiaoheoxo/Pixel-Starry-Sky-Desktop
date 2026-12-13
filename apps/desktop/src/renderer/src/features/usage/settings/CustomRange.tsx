// 用量页的自定义日期（docs/ui/feature-gaps-batch3.md §2，样稿 feature-gaps/account.html「usage-dims」）：
// 时间范围旁边一个按钮，选中时写「12-01 → 12-12」；点开填开始、结束两天，最多 USAGE_CUSTOM_MAX_DAYS 天
import { useRef, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import type { UsageCustomRange } from '@pixelsky/protocol'
import { customRangeProblem, customRangeText, dayTime, dayValue } from './customRangeText'
import { tr } from '@/i18n/core'
import { useI18n } from '@/i18n/I18nProvider'
import { Button, Popover, cn } from '@/ui'
import { FIELD } from '@/features/panel/ToolsUi'

export function CustomRangeButton({
  value,
  onChange,
}: {
  /** 现在选的自定义日期；选的是固定范围时为 null */
  value: UsageCustomRange | null
  onChange: (r: UsageCustomRange) => void
}) {
  useI18n()
  const anchor = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const today = dayValue(Date.now())
  const problem = customRangeProblem(from, to)
  const show = (): void => {
    // 打开时填上现在选的；没选过时默认最近 14 天
    const now = Date.now()
    setFrom(dayValue(value?.from ?? now - 13 * 24 * 60 * 60 * 1000))
    setTo(dayValue(value?.to ?? now))
    setOpen(true)
  }
  const apply = (): void => {
    const a = dayTime(from),
      b = dayTime(to)
    if (problem || a === null || b === null) return
    onChange({ from: a, to: b })
    setOpen(false)
  }
  return (
    <>
      <button
        ref={anchor}
        type="button"
        data-usage-custom-range
        aria-pressed={value !== null}
        aria-haspopup="dialog"
        onClick={() => (open ? setOpen(false) : show())}
        className={cn(
          'press inline-flex h-8 items-center gap-1 whitespace-nowrap rounded-lg border px-3 text-ui tabular-nums',
          value
            ? 'border-line bg-surface font-medium text-fg shadow-sm'
            : 'border-transparent bg-subtle text-fg-muted hover:text-fg',
        )}
      >
        {value ? customRangeText(value) : tr('usage.range.custom')}
        <ChevronDown size={14} strokeWidth={1.5} className="shrink-0" />
      </button>
      <Popover
        open={open}
        onClose={() => setOpen(false)}
        anchor={anchor}
        layer="dialog"
        role="dialog"
        aria-label={tr('usage.range.customTitle')}
        className="w-64 p-3"
      >
        <form
          onSubmit={e => {
            e.preventDefault()
            apply()
          }}
          className="flex flex-col gap-2 text-meta text-fg-secondary"
        >
          <label className="flex items-center justify-between gap-2">
            {tr('usage.range.from')}
            <input
              type="date"
              value={from}
              max={to || today}
              onChange={e => setFrom(e.target.value)}
              className={cn(FIELD, 'w-40!')}
            />
          </label>
          <label className="flex items-center justify-between gap-2">
            {tr('usage.range.to')}
            <input
              type="date"
              value={to}
              min={from || undefined}
              max={today}
              onChange={e => setTo(e.target.value)}
              className={cn(FIELD, 'w-40!')}
            />
          </label>
          <div className="flex items-center justify-between gap-2 pt-1">
            <span className="min-w-0 text-danger">{problem}</span>
            <Button type="submit" variant="primary" disabled={problem !== null} className="h-7 px-3 text-meta">
              {tr('usage.range.apply')}
            </Button>
          </div>
        </form>
      </Popover>
    </>
  )
}
