// 自动压缩触发点：几档比例 + 自定义（比例或 token 数），docs/ui/compact-threshold-custom.md §1
import { useEffect, useState } from 'react'
import { AUTO_COMPACT_PCTS, autoCompactError, type EngineId } from '@pixelsky/protocol'
import { useI18n } from '@/i18n/I18nProvider'
import { tr } from '@/i18n/core'
import { Segmented, Select, cn } from '@/ui'
import { ContextWindowInput } from '../models/ContextWindowInput'

type Unit = 'tokens' | 'pct'
type Patch = { autoCompactPct: number | null; autoCompactTokens: number | null }

const PRESETS: readonly number[] = AUTO_COMPACT_PCTS
const isCustom = (pct: number | null, tokens: number | null) =>
  tokens !== null || (pct !== null && !PRESETS.includes(pct))

const ERROR_TEXT = {
  pct: 'contextWindow.compactPctRange',
  tokens: 'contextWindow.compactTokensRange',
  claudeTokens: 'contextWindow.compactClaudeMin',
} as const

export function AutoCompactControl({
  engine,
  pct,
  tokens,
  label,
  onChange,
}: {
  engine: EngineId
  pct: number | null
  tokens: number | null
  label: string
  onChange(patch: Patch): void
}) {
  useI18n()
  const [custom, setCustom] = useState(isCustom(pct, tokens))
  const [unit, setUnit] = useState<Unit>(pct !== null && tokens === null && custom ? 'pct' : 'tokens')
  const [error, setError] = useState<keyof typeof ERROR_TEXT | null>(null)
  const [pctDraft, setPctDraft] = useState(pct === null ? '' : String(pct))
  // 外面改了（设置同步、别的窗口）：跟着显示
  useEffect(() => {
    if (isCustom(pct, tokens)) setCustom(true)
    if (tokens !== null) setUnit('tokens')
    else if (pct !== null && !PRESETS.includes(pct)) setUnit('pct')
    setPctDraft(pct === null ? '' : String(pct))
  }, [pct, tokens])

  const save = (next: Patch) => {
    const err = autoCompactError({ pct: next.autoCompactPct, tokens: next.autoCompactTokens }, engine)
    setError(err)
    if (!err && (next.autoCompactPct !== pct || next.autoCompactTokens !== tokens)) onChange(next)
  }
  // 清空自定义框再离开：回到默认（不清的话框是空的、设置还是原来的数）
  const clear = () => {
    setError(null)
    if (pct === null && tokens === null) return
    setCustom(false)
    onChange({ autoCompactPct: null, autoCompactTokens: null })
  }
  const tokenHint = `contextWindow.compactTokensHint.${engine}`

  return (
    <div className="flex flex-col items-end gap-2">
      <Select
        label={label}
        value={custom ? 'custom' : pct === null ? '' : String(pct)}
        onChange={v => {
          setError(null)
          if (v === 'custom') return setCustom(true)
          setCustom(false)
          onChange({ autoCompactPct: v ? Number(v) : null, autoCompactTokens: null })
        }}
        options={[
          { value: '', label: tr('settings.engines.EngineDetail.defaultBuiltInThreshold') },
          ...AUTO_COMPACT_PCTS.map(p => ({
            value: String(p),
            label: tr('settings.engines.EngineDetail.atUsage', { p0: p }),
          })),
          { value: 'custom', label: tr('contextWindow.compactCustom') },
        ]}
      />
      {custom && (
        <div className="flex items-center gap-2">
          {unit === 'tokens' ? (
            <ContextWindowInput
              label={tr('contextWindow.compactTokensLabel')}
              commit="blur"
              placeholder="180K"
              value={tokens}
              // 认不出、小于 1000 的输入框自己标红、不交出来：这里补上原因
              onValidity={ok => setError(ok ? null : 'tokens')}
              onChange={n => (n === null ? clear() : save({ autoCompactPct: null, autoCompactTokens: n }))}
            />
          ) : (
            <label
              className={cn(
                'inline-flex h-7 w-28 items-center gap-1 rounded-md border bg-subtle px-2 text-meta tabular-nums',
                error === 'pct' ? 'border-danger' : 'border-line focus-within:border-line-strong',
              )}
            >
              <input
                aria-label={tr('contextWindow.compactPctLabel')}
                aria-invalid={error === 'pct'}
                inputMode="numeric"
                placeholder="75"
                className="w-full bg-transparent text-right text-fg outline-none placeholder:text-fg-faint"
                value={pctDraft}
                onChange={e => setPctDraft(e.target.value.replace(/[^\d]/g, ''))}
                onKeyDown={e => {
                  if (e.key === 'Enter') e.currentTarget.blur()
                }}
                onBlur={e =>
                  e.currentTarget.value
                    ? save({ autoCompactPct: Number(e.currentTarget.value), autoCompactTokens: null })
                    : clear()
                }
              />
              <span className="text-fg-muted">%</span>
            </label>
          )}
          <Segmented<Unit>
            size="sm"
            label={tr('contextWindow.compactUnit')}
            value={unit}
            onChange={u => {
              setError(null)
              setUnit(u)
            }}
            options={[
              { value: 'tokens', label: tr('contextWindow.compactUnitTokens') },
              { value: 'pct', label: tr('contextWindow.compactUnitPct') },
            ]}
          />
        </div>
      )}
      {custom && (error || unit === 'tokens') && (
        <p className={cn('max-w-72 text-right text-meta', error ? 'text-danger' : 'text-fg-faint')}>
          {error ? tr(ERROR_TEXT[error]) : tr(tokenHint as Parameters<typeof tr>[0])}
        </p>
      )}
    </div>
  )
}
