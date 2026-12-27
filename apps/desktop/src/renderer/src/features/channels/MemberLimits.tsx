import { useState } from 'react'
import { ChevronRight, Wallet } from 'lucide-react'
import { ENGINES, type EngineId } from '@pixelsky/protocol'
import { useI18n } from '@/i18n/I18nProvider'
import { tr, translateMessage } from '@/i18n/core'
import { cn, Segmented, Switch, useToast } from '@/ui'
import type { AgentConfig, AgentLimits } from '../../../../shared/types/channels'
import {
  cleanMemberLimits,
  dailyState,
  DAILY_CHOICES,
  DAILY_MAX,
  type LimitBlock,
} from '../../../../shared/channels/memberLimits'
import { channelActions } from './store'

type Choice = 'none' | 'custom' | `${(typeof DAILY_CHOICES)[number]}`

const NUMBER =
  'h-7 w-20 rounded-md border border-line bg-surface px-1.5 text-center text-meta text-fg tabular-nums outline-none focus:border-accent-line'

/**
 * 成员设置页的「花费与守则」（docs/ui/member-page.md §2.3）：每天上限、80% 提醒，到上限和额度用完时怎么办写成说明。
 * 管不了的成员（远端、不报花费又没走平台线路）只显示原因，能走平台时提供切换入口
 */
export function MemberLimitsCard({
  value,
  onChange,
  block,
  engine,
  onSwitchPlatform,
}: {
  onSwitchPlatform?: () => void
  value: AgentLimits | undefined
  onChange: (next: AgentLimits | undefined) => void
  block: LimitBlock
  engine: EngineId
}) {
  useI18n()
  const cap = value?.dailyUsd
  const preset: Choice =
    cap === undefined ? 'none' : (DAILY_CHOICES as readonly number[]).includes(cap) ? (String(cap) as Choice) : 'custom'
  const [custom, setCustom] = useState(preset === 'custom')
  // 自定义金额按输入的文字显示（打到一半的「0.」也留着），合法的才存
  const [text, setText] = useState(cap !== undefined ? String(cap) : '')
  const choice: Choice = custom ? 'custom' : preset
  const set = (patch: Partial<AgentLimits>) => onChange(cleanMemberLimits({ ...value, ...patch }))

  return (
    <div data-member-limits="" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="member-section-title">
          <Wallet />
          {tr('channels.limits.title')}
        </h3>
        {block === 'noCost' && onSwitchPlatform && (
          <button
            type="button"
            onClick={onSwitchPlatform}
            className="press flex items-center gap-1 text-meta text-accent-fg hover:underline"
          >
            {tr('channels.limits.switchPlatform')}
            <ChevronRight size={14} />
          </button>
        )}
      </div>
      {block ? (
        <p data-member-limits-block={block} className="text-meta text-fg-muted">
          {block === 'remote'
            ? tr('channels.limits.remote')
            : tr('channels.limits.noCost', { engine: ENGINES[engine]?.name ?? engine })}
        </p>
      ) : (
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1.5">
            <span className="flex flex-col">
              <span className="text-list text-fg">{tr('channels.limits.daily')}</span>
              <span className="text-meta text-fg-muted">{tr('channels.limits.dailyHint')}</span>
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <Segmented<Choice>
                label={tr('channels.limits.daily')}
                className="max-w-full flex-wrap"
                value={choice}
                options={[
                  { value: 'none', label: tr('channels.limits.none') },
                  ...DAILY_CHOICES.map(n => ({ value: String(n) as Choice, label: `$${n}` })),
                  { value: 'custom', label: tr('channels.limits.custom') },
                ]}
                onChange={v => {
                  setCustom(v === 'custom')
                  if (v === 'custom') setText(cap !== undefined ? String(cap) : '')
                  else if (v === 'none') set({ dailyUsd: undefined })
                  else set({ dailyUsd: Number(v) })
                }}
              />
              {choice === 'custom' && (
                <label className="flex items-center gap-1 text-meta text-fg-secondary">
                  $
                  <input
                    type="number"
                    data-member-limits-custom=""
                    aria-label={tr('channels.limits.daily')}
                    min={0.01}
                    max={DAILY_MAX}
                    step={0.5}
                    className={NUMBER}
                    value={text}
                    onChange={e => {
                      setText(e.target.value)
                      const n = Number(e.target.value)
                      set({ dailyUsd: e.target.value !== '' && n > 0 ? n : undefined })
                    }}
                  />
                </label>
              )}
            </div>
          </div>
          {cap !== undefined && (
            <div className="flex items-center gap-3">
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="text-list text-fg">{tr('channels.limits.warn')}</span>
                <span className="text-meta text-fg-muted">{tr('channels.limits.warnHint')}</span>
              </span>
              <Switch
                label={tr('channels.limits.warn')}
                checked={value?.warnAt80 !== false}
                onChange={on => set({ warnAt80: on ? undefined : false })}
              />
            </div>
          )}
          <ul className="flex list-disc flex-col gap-1 pl-4 text-meta text-fg-muted">
            {cap !== undefined && <li>{tr('channels.limits.onCap')}</li>}
            <li>{tr('channels.limits.onQuota')}</li>
          </ul>
        </div>
      )}
    </div>
  )
}

const usd = (n: number) => `$${n.toFixed(2)}`

/** 成员今天到没到每天上限（列表、整页头部共用）；没设上限或管不了是 null */
export function capOf(config: AgentConfig | undefined, spent: number | undefined) {
  return config ? dailyState(config, spent ?? 0, Date.now()) : null
}

/** 整页头部的「今天 $2.40 / $5」：80% 变黄、到了变红，到了可以今天放开 */
export function MemberCapLine({ config, spent }: { config: AgentConfig; spent: number | undefined }) {
  useI18n()
  const toast = useToast()
  const day = capOf(config, spent)
  if (!day) return null
  const tone = day.hit ? 'hit' : day.warn ? 'warn' : 'ok'
  return (
    <div data-member-cap={tone} className="mt-1 flex min-w-0 items-center gap-2 text-label">
      <span className="h-1 w-24 shrink-0 overflow-hidden rounded-full bg-subtle">
        <span
          className={cn('block h-full rounded-full', day.hit ? 'bg-danger' : day.warn ? 'bg-warn' : 'bg-accent')}
          style={{ width: `${Math.min(100, (day.spent / day.cap) * 100)}%` }}
        />
      </span>
      <span className={cn('tabular-nums', day.hit ? 'text-danger' : day.warn ? 'text-warn' : 'text-fg-muted')}>
        {tr('channels.limits.today', { spent: usd(day.spent), cap: usd(day.cap) })}
      </span>
      {day.hit && (
        <button
          type="button"
          data-member-lift=""
          className="text-accent-fg hover:underline"
          onClick={() =>
            void channelActions
              .liftCap(config.id)
              .catch((e: unknown) => toast(translateMessage((e as Error)?.message ?? String(e))))
          }
        >
          {tr('channels.limits.lift')}
        </button>
      )}
      {day.lifted && <span className="text-fg-faint">{tr('channels.limits.lifted')}</span>}
    </div>
  )
}
