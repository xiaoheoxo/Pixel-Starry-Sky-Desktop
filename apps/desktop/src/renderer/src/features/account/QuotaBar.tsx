import { TriangleAlert } from 'lucide-react'
import { useI18n } from '@/i18n/I18nProvider'
import { tr } from '../../i18n/core'
import { cn } from '@/ui'
import { formatAmount, isQuotaDanger, quotaPercent } from '@/features/account/format'
import type { Quota } from '../../../../shared/types/account'

/** 一条额度：标签 + 已用 / 上限 + 进度条（超过 90% 用 danger 色）。账号菜单和设置 → 账号共用 */
export function QuotaBar({ label, quota, currency }: { label: string; quota: Quota; currency: string }) {
  useI18n()
  const percent = quotaPercent(quota)
  const danger = isQuotaDanger(quota)
  const unlimited = percent === null
  return (
    <div>
      <div className="flex items-baseline justify-between gap-2 text-meta">
        <span className="text-fg-secondary">{label}</span>
        <span className={cn('tabular-nums', danger ? 'text-danger' : 'text-fg-muted')}>
          {formatAmount(quota.used, currency)} /{' '}
          {unlimited ? tr('account.QuotaBar.unlimited') : formatAmount(quota.limit, currency)}
        </span>
      </div>
      {!unlimited && (
        <div
          role="progressbar"
          aria-label={tr('account.QuotaBar.usage', { p0: label })}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(percent)}
          className="mt-1 h-1.5 overflow-hidden rounded-full bg-subtle"
        >
          <div
            className={cn('h-full rounded-full', danger ? 'bg-danger' : 'bg-accent')}
            style={{ width: `${percent}%` }}
          />
        </div>
      )}
    </div>
  )
}

/**
 * 设置 › 账号的额度格（docs/ui/settings-page-templates.md §7）：标签 + 百分比、已用金额加粗、进度条；
 * 超过 90% 条换警告色，金额那行右端再写「快用完」（不只靠颜色，也不多占一行，几格一样高）。重置时间不写：Sub2api 的窗口从首次使用起算，本机算不准
 */
export function QuotaMeter({
  label,
  note,
  quota,
  currency,
}: {
  label: string
  note?: string
  quota: Quota
  currency: string
}) {
  useI18n()
  const percent = quotaPercent(quota)
  const danger = isQuotaDanger(quota)
  const unlimited = percent === null
  return (
    <div className="min-w-0">
      <div className="flex items-baseline justify-between gap-2 text-meta">
        <span className="min-w-0 truncate font-medium text-fg-secondary">
          {label}
          {note && <span className="font-normal text-fg-muted"> · {note}</span>}
        </span>
        {!unlimited && <span className="shrink-0 text-fg-muted tabular-nums">{Math.round(percent)}%</span>}
      </div>
      <div className="mt-0.5 flex flex-wrap items-baseline justify-between gap-x-2">
        <span className="text-ui font-semibold text-fg tabular-nums">
          {formatAmount(quota.used, currency)}{' '}
          <span className="text-meta font-normal text-fg-muted">
            / {unlimited ? tr('account.QuotaBar.unlimited') : formatAmount(quota.limit, currency)}
          </span>
        </span>
        {danger && (
          <span className="flex items-center gap-1 self-center text-meta font-medium text-warn-fg">
            <TriangleAlert size={12} strokeWidth={2} className="shrink-0" />
            {tr('account.QuotaBar.almostUsedUp')}
          </span>
        )}
      </div>
      {!unlimited && (
        <div
          role="progressbar"
          aria-label={tr('account.QuotaBar.usage', { p0: label })}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(percent)}
          className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-subtle"
        >
          <div
            className={cn('h-full rounded-full', danger ? 'bg-warn' : 'bg-accent')}
            style={{ width: `${percent}%` }}
          />
        </div>
      )}
    </div>
  )
}
