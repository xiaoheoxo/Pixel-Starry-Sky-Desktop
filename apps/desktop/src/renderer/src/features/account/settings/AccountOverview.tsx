import { translateMessage } from '../../../i18n/core'
import { useI18n } from '@/i18n/I18nProvider'
import { tr } from '../../../i18n/core'
import { useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { formatBillingSource, formatDate, formatUpdatedAt, formatWindow } from '@/features/account'
import { planTimeLeft, type PlanTimeLeft } from '@/features/account/format'
import { QuotaMeter } from '@/features/account/QuotaBar'
import { Button, cn } from '@/ui'
import { useSettings } from '../../settings/SettingsProvider'
import type { AccountInfo, Quota } from '../../../../../shared/types/account'
import type { AccountTab } from './AccountSection'

interface AccountOverviewProps {
  account: AccountInfo
  balanceText: string
  error: string | null
  refreshing: boolean
  onRefresh: () => void
  onNavigate: (tab: AccountTab) => void
}

/** 账号 → 概览：余额、当前套餐、限额、刷新（docs/ui/settings.md §9.3）。
 *  余额横条（金额、分组在左，充值和刷新在右）+ 通栏额度卡（套餐、到期、额度和限额，宽时一行 4 格、窄了 2×2、再窄单列），
 *  docs/ui/settings-page-templates.md §7 */
export function AccountOverview({
  account,
  balanceText,
  error,
  refreshing,
  onRefresh,
  onNavigate,
}: AccountOverviewProps) {
  useI18n()
  const settings = useSettings()
  const { plan, rateLimits, currency, group } = account
  const expires = formatDate(plan?.expiresAt)
  const quotas: Array<[string, Quota | null]> = plan
    ? [
        [tr('account.AccountMenu.today'), plan.daily],
        [tr('account.AccountMenu.thisWeek'), plan.weekly],
        [tr('account.AccountMenu.thisMonth'), plan.monthly],
      ]
    : []
  const shownQuotas = quotas.filter((q): q is [string, Quota] => q[1] !== null)

  // 「更新于 …」每 30 秒重新计算一次
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(t)
  }, [])

  const refreshButton = (
    <button
      type="button"
      onClick={onRefresh}
      disabled={refreshing}
      aria-label={tr('settings.account.AccountOverview.refreshBalanceAndCredits')}
      title={tr('settings.account.AccountOverview.refreshBalanceAndCredits')}
      className="press no-drag -mr-1.5 flex h-7 min-w-0 items-center gap-1.5 rounded-md px-1.5 text-meta text-fg-muted hover:bg-hover hover:text-fg disabled:opacity-70 @max-[34em]/balance:-ml-1.5"
    >
      <RefreshCw size={13} strokeWidth={1.5} className={cn('shrink-0', refreshing && 'animate-spin')} />
      <span className="truncate">
        {refreshing
          ? tr('settings.account.AccountOverview.updating')
          : tr('account.AccountMenu.updated', { p0: formatUpdatedAt(account.updatedAt, now) })}
      </span>
    </button>
  )
  const routesLink = (
    <button
      type="button"
      onClick={() => settings.openSettings('models')}
      className="text-accent-fg hover:underline"
      title={tr('settings.account.AccountOverview.manageRoutesInModels')}
    >
      {tr('settings.account.AccountOverview.manageRoutes')} ›
    </button>
  )
  const left = planTimeLeft(plan?.expiresAt, now)
  const expired = left?.kind === 'expired'

  return (
    <>
      {error && (
        <p role="alert" className="rounded-md bg-subtle px-3 py-2 text-meta text-danger">
          {translateMessage(error)}
        </p>
      )}

      {/* 余额横条：一个主按钮「充值」，刷新跟在它下面；放不下时整块换到金额下面、靠左。
          断点按 em 算（跟字号走）：金额一栏至少 16em + 右边一栏约 13em + 边距，约 34em 时开始换行 */}
      <div className="@container/balance rounded-xl bg-surface shadow-sm">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3 px-5 py-4.5">
          <div className="min-w-0 flex-[1_1_16em]">
            <div className="text-meta font-medium text-fg-muted">{tr('account.AccountMenu.balance')}</div>
            <div className="mt-0.5 text-title font-semibold text-fg tabular-nums">{balanceText}</div>
            {account.balance === null && (
              <p className="mt-1 text-meta text-fg-muted">
                {tr('account.AccountMenu.balanceIsTemporarilyUnavailable')}
              </p>
            )}
            <p className="mt-1 text-meta text-fg-muted">
              {group && (
                <>
                  {tr('settings.account.AccountOverview.groups')} {group.name} ·{' '}
                  {formatBillingSource(group.billingSource)} ·{' '}
                </>
              )}
              {routesLink}
            </p>
          </div>
          <div className="ml-auto flex flex-col items-end gap-1 @max-[34em]/balance:ml-0 @max-[34em]/balance:items-start">
            <Button variant="primary" onClick={() => onNavigate('topup')}>
              {tr('settings.account.AccountOverview.addCredits')}{' '}
            </Button>
            {refreshButton}
          </div>
        </div>
      </div>

      {/* 额度卡：套餐一行，下面额度格；限额（每 5 小时）也是一格，标「限额」 */}
      <div className="@container/quota rounded-xl bg-surface pb-4.5 shadow-sm">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-5 pt-4">
          {plan ? (
            <>
              <span className="min-w-0 truncate text-ui font-semibold text-fg">{plan.name}</span>
              {expires && (
                <span className="text-meta text-fg-muted">
                  {tr('account.AccountMenu.expires')} {expires}
                  {left && (
                    <>
                      {' · '}
                      <span className={cn(left.soon && 'font-medium text-warn-fg')}>{timeLeftText(left)}</span>
                    </>
                  )}
                </span>
              )}
            </>
          ) : (
            <span className="text-ui font-semibold text-fg">
              {tr('settings.account.AccountOverview.noSubscription')}
            </span>
          )}
          <Button variant="outline" className="ml-auto h-7 px-2.5 text-meta" onClick={() => onNavigate('plans')}>
            {!plan
              ? tr('settings.account.AccountOverview.viewPlans')
              : expired
                ? tr('settings.account.AccountOverview.renew')
                : tr('settings.account.AccountOverview.changePlan')}{' '}
          </Button>
        </div>
        {!plan && (
          <p className="mt-1 px-5 text-meta text-fg-muted">
            {tr('settings.account.AccountOverview.subscriptionsIncludeDailyAnd')}
          </p>
        )}
        {(shownQuotas.length > 0 || rateLimits.length > 0) && (
          <div className="mt-4 grid grid-cols-4 gap-x-6 gap-y-4 px-5 @max-[46em]/quota:grid-cols-2 @max-[24em]/quota:grid-cols-1">
            {shownQuotas.map(([label, q]) => (
              <QuotaMeter key={label} label={label} quota={q} currency={currency} />
            ))}
            {rateLimits.map(r => (
              <QuotaMeter
                key={r.window}
                label={tr('account.AccountMenu.every', { p0: formatWindow(r.window) })}
                note={tr('account.AccountMenu.limit')}
                quota={r}
                currency={currency}
              />
            ))}
          </div>
        )}
      </div>
    </>
  )
}

/** 到期后面那一小段：已过期 / 不到 1 天 / 还有 N 天（不到 3 天时调用方标警告色） */
function timeLeftText(left: PlanTimeLeft): string {
  if (left.kind === 'expired') return tr('settings.account.AccountOverview.expired')
  if (left.kind === 'underDay') return tr('settings.account.AccountOverview.underDayLeft')
  return left.days === 1
    ? tr('settings.account.AccountOverview.oneDayLeft')
    : tr('settings.account.AccountOverview.daysLeft', { p0: left.days })
}
