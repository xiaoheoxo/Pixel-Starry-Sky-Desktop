import type { KeyboardEvent, ReactNode, Ref } from 'react'
import { Check, ChevronRight, ExternalLink, RefreshCw, Settings, X } from 'lucide-react'
import { QUOTA_WINDOW_MINS, type AccountQuota, type QuotaProvider, type QuotaResetCredits } from '@pixelsky/protocol'
import { translateMessage, tr } from '@/i18n/core'
import { useI18n } from '@/i18n/I18nProvider'
import { cn, PlanBadge } from '@/ui'
import {
  QUOTA_LINKS,
  clockText,
  maskAccount,
  percentText,
  planBadge,
  resetClock,
  providerTitle,
  quotaEntries,
  quotaLayout,
  type PlanLimit,
  type QuotaCard,
  type QuotaEntry,
  type QuotaLevel,
  type QuotaRow,
} from './quotaModel'
import type { WindowEstimate } from './estimate'
import { budgetLine, forecastBasis, forecastCollectionText, forecastLine, localValueLine } from './forecastPresentation'
import type { QuotaEstimate } from './useQuotaEstimate'

const TEXT: Record<QuotaLevel, string> = { normal: 'text-fg', warn: 'text-warn', full: 'text-danger' }
const FILL: Record<QuotaLevel, string> = { normal: 'bg-accent', warn: 'bg-warn', full: 'bg-danger' }

export interface QuotaPanelProps {
  provider: QuotaProvider
  quota: AccountQuota | null
  /** 正在读取（没有任何数据时显示占位卡片，有数据时刷新图标转） */
  loading?: boolean
  /** 刚刷新完：右上角图标短暂变成对勾 */
  refreshed?: boolean
  now: number
  /** 平台余额的显示文字 */
  balanceText?: string | null
  planLimits?: readonly PlanLimit[]
  demo?: boolean
  panelRef?: Ref<HTMLDivElement>
  onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void
  onRefresh?: () => void
  onClose?: () => void
  onSwitchChannel?: () => void
  /** 「额度按钮设置」 */
  onOpenSettings?: () => void
  /** 平台的「账号设置」 */
  onOpenAccount?: () => void
  /** Codex 重置卡：「使用一张」（弹确认框由外壳做）；不传不显示按钮 */
  onUseResetCredit?: () => void
  /** 正在用卡 */
  resetBusy?: boolean
  /** 自动使用的阈值（%）；没开为 null */
  resetAuto?: number | null
  /** 订阅额度估算（docs/ui/quota-estimate.md）；不支持或数据没到为 null */
  estimate?: QuotaEstimate | null
  /** 折合月费的几倍（一位小数）；月费认不出为 null */
  feeRatio?: string | null
  /** 「明细」：打开概况 */
  onOpenDetail?: () => void
  /** 多个订阅账号时每个账号的已用和恢复时间（QuotaAccounts，docs/ui/feature-gaps-batch3.md §1） */
  accounts?: ReactNode
}

/**
 * 额度弹窗的内容（样稿 v3，docs/ui/account-quota.md §6.6）：纯展示，数据和回调都从 props 进来，便于静态渲染测试。
 * 不带 aria-modal：右侧内置浏览器只在弹层压到它时才藏（features/panel/browserOverlay.ts）。
 */
export function QuotaPanel({
  provider,
  quota,
  loading = false,
  refreshed = false,
  now,
  balanceText,
  planLimits,
  demo = false,
  panelRef,
  onKeyDown,
  onRefresh,
  onClose,
  onSwitchChannel,
  onOpenSettings,
  onOpenAccount,
  onUseResetCredit,
  resetBusy = false,
  resetAuto = null,
  estimate = null,
  feeRatio = null,
  onOpenDetail,
  accounts = null,
}: QuotaPanelProps) {
  useI18n()
  const title = providerTitle(provider)
  const layout =
    quota && quota.status !== 'unsupported' ? quotaLayout(quota, { provider, now, balanceText, planLimits }) : null
  const hasData = !!layout && (layout.cards.length > 0 || layout.rows.length > 0)
  const forecastWindows =
    quota && layout && provider !== 'platform'
      ? quotaEntries(quota, now).filter(
          entry =>
            entry.kind === 'window' &&
            (entry.durationMins === QUOTA_WINDOW_MINS.fiveHour || entry.durationMins === QUOTA_WINDOW_MINS.week),
        )
      : []

  const failed = quota?.status === 'error'
  const waiting = !hasData && loading
  const plan = quota ? planBadge(provider, quota.plan) : null
  const notRefreshable = quota?.refreshable === false
  const refreshing = loading && hasData
  const updated = quota?.observedAt != null ? tr('quota.updatedAt', { p0: clockText(quota.observedAt) }) : ''
  const who = [maskAccount(quota?.account), updated].filter(Boolean).join(' · ')
  const reason = quota?.error ? translateMessage(quota.error.message) : ''
  // failed / timeout 的原因本身就是完整的一句（「读取额度失败：…」「读取额度超时」），不再套前缀；network / engine-unavailable 只是一个名词短语，要套
  const selfContained = quota?.error?.code === 'failed' || quota?.error?.code === 'timeout'
  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-label={title}
      tabIndex={-1}
      data-quota-popover
      onKeyDown={onKeyDown}
      className="pop-in no-drag fixed z-50 w-[344px] max-w-[calc(100vw-16px)] rounded-xl border border-line-card bg-popover p-3 pb-2.5 text-ui text-fg shadow-menu outline-none"
    >
      <div className="flex items-center gap-1.5 pl-0.5">
        <h2 className="text-ui font-medium">{title}</h2>
        {plan && <PlanBadge label={plan.label} tone={plan.tone} />}
        <span className="flex-1" />
        {!waiting && (
          <button
            type="button"
            aria-label={refreshed ? tr('quota.refresh.done') : tr('quota.refresh.label')}
            aria-disabled={notRefreshable || refreshing || undefined}
            title={
              notRefreshable
                ? tr('quota.refresh.unavailable')
                : refreshed
                  ? tr('quota.refresh.done')
                  : tr('quota.refresh.label')
            }
            onClick={notRefreshable || refreshing ? undefined : onRefresh}
            className={cn(
              'inline-flex size-6 items-center justify-center rounded-md hover:bg-hover',
              refreshed ? 'text-success' : 'text-fg-muted hover:text-fg',
              (notRefreshable || refreshing) && 'cursor-default opacity-50 hover:bg-transparent',
            )}
          >
            {refreshed ? (
              <Check size={14} aria-hidden />
            ) : (
              <RefreshCw
                size={14}
                aria-hidden
                className={cn(refreshing && 'animate-spin motion-reduce:animate-none')}
              />
            )}
          </button>
        )}
        <button
          type="button"
          aria-label={tr('quota.close')}
          onClick={onClose}
          className="inline-flex size-6 items-center justify-center rounded-md text-fg-muted hover:bg-hover hover:text-fg"
        >
          <X size={14} aria-hidden />
        </button>
      </div>
      {who && (
        <p title={quota?.account ?? undefined} className="mb-2.5 truncate pl-0.5 text-label text-fg-faint">
          {who}
        </p>
      )}
      <div aria-busy={loading || undefined} className={who ? undefined : 'mt-2.5'}>
        {waiting ? (
          <div aria-hidden className="grid grid-cols-2 gap-2">
            <div className="h-[78px] animate-pulse rounded-[10px] bg-subtle motion-reduce:animate-none" />
            <div className="h-[78px] animate-pulse rounded-[10px] bg-subtle motion-reduce:animate-none" />
          </div>
        ) : failed && !hasData ? (
          <div role="status">
            <p className="mx-0.5 mt-0.5 text-meta text-danger">
              {selfContained ? reason : tr('quota.error.noData', { p0: reason })}
            </p>
            <p className="mx-0.5 mt-0.5 text-meta text-fg-muted">{tr('quota.error.hint')}</p>
          </div>
        ) : !hasData ? (
          <p className="mx-0.5 mt-0.5 text-meta text-fg-muted">
            {tr(notRefreshable ? 'quota.empty.eventsOnly' : 'quota.empty.none')}
          </p>
        ) : (
          <>
            {layout.side && layout.cards.length > 0 && (
              <PoolHead name={tr('quota.pool.main')} first>
                <PlanBadge label={tr('quota.pool.inUse')} tone="std" />
              </PoolHead>
            )}
            {layout.cards.length > 0 && (
              <div className={cn('grid gap-2', layout.cards.length === 1 ? 'grid-cols-1' : 'grid-cols-2')}>
                {layout.cards.map(card => (
                  <Tile
                    key={card.id}
                    card={card}
                    est={estimate?.windows[card.id]}
                    now={now}
                    separateForecast={forecastWindows.some(window => window.id === card.id)}
                  />
                ))}
              </div>
            )}
            {forecastWindows.length > 0 && <ForecastWindows windows={forecastWindows} estimate={estimate} now={now} />}
            {estimate?.month && (
              <div
                title={tr('quotaEst.fine')}
                className="mt-2 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 px-0.5 text-label text-fg-muted tabular-nums"
              >
                <span>{localValueLine(estimate.month)}</span>
                {feeRatio && (
                  <span className="ml-auto shrink-0 text-fg-faint">{tr('quotaEst.ratio', { n: feeRatio })}</span>
                )}
              </div>
            )}
            {layout.side && (
              <div data-quota-side>
                <PoolHead name={tr('quota.pool.side')}>
                  <span className="ml-auto font-normal text-fg-faint">{tr('quota.pool.sideHint')}</span>
                </PoolHead>
                <div className="rounded-[10px] bg-subtle px-2.5 py-0.5">
                  {layout.side.map(row => (
                    <Row key={row.id} row={row} />
                  ))}
                </div>
                {layout.side.some(row => row.level === 'full') && (
                  <p className="mx-0.5 mt-1 text-label text-fg-muted">{tr('quota.pool.sideFull')}</p>
                )}
              </div>
            )}
            {layout.rows.length > 0 && (
              <div className="mt-2.5 px-0.5">
                <div className="mb-0.5 text-label text-fg-faint">{tr('quota.rows.title')}</div>
                {layout.rows.map(row => (
                  <Row key={row.id} row={row} />
                ))}
              </div>
            )}
            {layout.alert && (
              <div
                role="status"
                className={cn(
                  'mt-2.5 flex items-start gap-2 rounded-lg px-2.5 py-2 text-meta text-fg-secondary',
                  layout.alert.kind === 'full' ? 'bg-danger/10' : 'bg-warn/10',
                )}
              >
                <span className="min-w-0 flex-1">
                  {layout.alert.strong && (
                    <b className={cn('font-semibold', layout.alert.kind === 'full' ? 'text-danger' : 'text-warn')}>
                      {layout.alert.strong}
                    </b>
                  )}
                  {layout.alert.rest}
                </span>
                {layout.alert.switchChannel && (
                  <button
                    type="button"
                    onClick={onSwitchChannel}
                    className="press shrink-0 self-center rounded-md border border-line-card bg-surface px-2 py-0.5 text-label font-medium text-fg hover:bg-hover"
                  >
                    {tr('quota.action.switchChannel')}
                  </button>
                )}
              </div>
            )}
            {provider === 'chatgpt' && !!quota?.extras.resetCredits?.available && (
              <ResetCredits
                credits={quota.extras.resetCredits}
                now={now}
                busy={resetBusy}
                auto={resetAuto}
                onUse={onUseResetCredit}
              />
            )}
            {failed && (
              <p role="status" className="mx-0.5 mt-2 text-meta text-danger">
                {selfContained ? reason : tr('quota.error.stale', { p0: reason })}
              </p>
            )}
          </>
        )}
      </div>
      {accounts}
      <div className="mt-2.5 flex items-center gap-2.5 border-t border-line px-0.5 pt-2 text-label">
        {provider === 'platform' ? (
          <FootButton onClick={onOpenAccount} tone="accent">
            {tr('quota.link.platform')}
          </FootButton>
        ) : QUOTA_LINKS[provider] ? (
          <a
            href={QUOTA_LINKS[provider]}
            target="_blank"
            rel="noreferrer noopener"
            className="inline-flex items-center gap-[3px] whitespace-nowrap text-accent-fg hover:underline"
          >
            {tr(provider === 'claude' ? 'quota.link.claude' : 'quota.link.chatgpt')}
            <ExternalLink size={12} aria-hidden />
          </a>
        ) : null}
        <span className="flex-1">{demo && <span className="text-fg-faint">{tr('quota.demoData')}</span>}</span>
        {estimate && onOpenDetail && (
          <FootButton onClick={onOpenDetail} tone="quiet">
            {tr('quotaEst.detail')}
            <ChevronRight size={12} aria-hidden />
          </FootButton>
        )}
        <FootButton onClick={onOpenSettings} tone="quiet">
          <Settings size={12} aria-hidden />
          {tr('quota.action.settings')}
        </FootButton>
      </div>
    </div>
  )
}

/** 最多列几张；更多的写「还有 N 张」 */
const RESET_LIST_MAX = 3
const SOON_MS = 3 * 86_400_000

/** Codex 重置卡（docs/ui/codex-reset-card.md §2）：张数、到期日、「使用一张」、自动使用的状态 */
function ResetCredits({
  credits,
  now,
  busy,
  auto,
  onUse,
}: {
  credits: QuotaResetCredits
  now: number
  busy: boolean
  auto: number | null
  onUse?: () => void
}) {
  const list = credits.credits ?? []
  const shown = list.slice(0, RESET_LIST_MAX)
  const more = Math.max(credits.available, list.length) - shown.length
  return (
    <div data-reset-credits className="mt-2.5 rounded-lg bg-subtle px-2.5 py-2 text-meta">
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <div className="text-ui text-fg">{tr('resetCard.title', { n: credits.available })}</div>
          {credits.available > 0 && <div className="text-fg-muted">{tr('resetCard.hint')}</div>}
        </div>
        {onUse && credits.available > 0 && (
          <button
            type="button"
            disabled={busy}
            onClick={onUse}
            className="press shrink-0 rounded-md border border-line-card bg-surface px-2 py-0.5 text-label font-medium text-fg hover:bg-hover disabled:cursor-default disabled:opacity-50"
          >
            {tr('resetCard.use')}
          </button>
        )}
      </div>
      {shown.length > 0 && (
        <ul className="mt-1.5">
          {shown.map((c, i) => {
            const soon = c.expiresAt !== null && c.expiresAt - now < SOON_MS
            return (
              <li key={c.id} className="flex justify-between gap-2 border-t border-line-subtle py-1 text-fg-muted">
                <span className="min-w-0 truncate">{i === 0 ? tr('resetCard.next') : (c.title ?? '')}</span>
                <span className={cn('shrink-0 tabular-nums', soon && 'text-warn')}>
                  {c.expiresAt === null
                    ? tr('resetCard.never')
                    : tr('resetCard.expires', { date: resetClock(c.expiresAt, now) })}
                  {soon && ` · ${tr('resetCard.soon')}`}
                </span>
              </li>
            )
          })}
          {more > 0 && (
            <li className="border-t border-line-subtle py-1 text-fg-faint">{tr('resetCard.more', { n: more })}</li>
          )}
        </ul>
      )}
      <div className="mt-1 text-fg-faint">
        {auto === null ? tr('resetCard.autoOff') : tr('resetCard.autoOn', { p: auto })}
      </div>
    </div>
  )
}

function FootButton({
  tone,
  onClick,
  children,
}: {
  tone: 'accent' | 'quiet'
  onClick?: () => void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'inline-flex items-center gap-[3px] whitespace-nowrap hover:underline',
        tone === 'accent' ? 'text-accent-fg' : 'text-fg-muted hover:text-fg',
      )}
    >
      {children}
    </button>
  )
}

/** Separate forecasts from reported use and the local API comparison. */
function ForecastWindows({
  windows,
  estimate,
  now,
}: {
  windows: QuotaEntry[]
  estimate: QuotaEstimate | null
  now: number
}) {
  return (
    <ul aria-label={tr('quotaEst.rows.label')} className="mt-2 divide-y divide-line-subtle rounded-lg bg-subtle px-2.5">
      {windows.map(window => {
        const forecast = estimate?.windows[window.id]
        const line = !window.expired && forecast ? forecastLine(forecast, now) : null
        const collection = !window.expired ? forecast?.collection : undefined
        const collecting = collection?.state === 'collecting' ? collection : null
        const detail = collection ? forecastCollectionText(collection) : null
        const missing = tr(window.expired ? 'quotaEst.rows.awaiting' : 'quotaEst.rows.unavailable')
        const pct =
          collecting && !collecting.rounded
            ? Math.floor(
                Math.min(
                  1,
                  collecting.samples / collecting.requiredSamples,
                  collecting.spanMs / collecting.requiredSpanMs,
                ) * 100,
              )
            : null
        return (
          <li
            key={window.id}
            data-quota-forecast={window.id}
            className="min-w-0 py-1.5 text-label tabular-nums"
            title={line && forecast ? forecastBasis(forecast) : undefined}
          >
            <div className="flex min-w-0 items-center justify-between gap-x-2">
              <span className="shrink-0 font-medium">
                {tr(
                  window.durationMins === QUOTA_WINDOW_MINS.fiveHour ? 'quotaEst.rows.fiveHour' : 'quotaEst.rows.week',
                )}
              </span>
              <span
                className={cn('min-w-0 text-right', line && forecast?.emptyAt != null ? 'text-warn' : 'text-fg-muted')}
              >
                {line ?? (collecting ? tr('quotaEst.collection.collecting') : (detail ?? missing))}
              </span>
            </div>
            {collecting && (
              <div data-quota-collection className="mt-1 space-y-1 text-fg-muted">
                <div>{detail}</div>
                {pct !== null && (
                  <div
                    role="progressbar"
                    aria-label={tr('quotaEst.collection.progress')}
                    aria-valuenow={pct}
                    aria-valuetext={detail ?? undefined}
                    className="h-[3px] overflow-hidden rounded-full bg-line"
                  >
                    <div className="h-full rounded-full bg-accent" style={{ width: `${pct}%` }} />
                  </div>
                )}
              </div>
            )}
          </li>
        )
      })}
    </ul>
  )
}

/** 大数字卡片：名字、大百分比、进度条、恢复时间（平台是金额）；有估算时加「剩 N%」、浅色的预计段、时间竖线和预估几行 */
function Tile({
  card,
  est,
  now,
  separateForecast,
}: {
  card: QuotaCard
  est?: WindowEstimate
  now: number
  separateForecast: boolean
}) {
  const full = card.level === 'full'
  const e = card.type === 'meter' && !full ? est : undefined
  const hot = e?.emptyAt != null
  const forecast = e && !separateForecast ? forecastLine(e, now) : null
  const budget = e ? budgetLine(e) : null
  return (
    <div
      title={card.hover || undefined}
      className={cn('min-w-0 rounded-[10px] px-[11px] pt-[9px] pb-2.5', full ? 'bg-danger/10' : 'bg-subtle')}
    >
      <div className="flex items-baseline gap-1.5 text-label text-fg-muted">
        <span className="min-w-0 truncate">{card.name}</span>
        {card.type === 'meter' && (
          <span className="ml-auto shrink-0 text-fg-faint tabular-nums">
            {tr('quotaEst.left', { p: percentText(100 - card.percent) })}
          </span>
        )}
      </div>
      <div
        className={cn(
          'mt-px leading-7 font-semibold tracking-[-0.01em] tabular-nums',
          card.type === 'plain' ? 'text-[19px]' : 'text-[21px]',
          TEXT[card.level],
        )}
      >
        {card.value}
        {card.unit && (
          <small className="ml-[3px] text-label font-normal tracking-normal text-fg-muted">{card.unit}</small>
        )}
      </div>
      {card.type === 'meter' && (
        <div className="relative mt-1.5">
          <div
            role="progressbar"
            aria-label={card.name}
            aria-valuenow={Math.round(card.percent)}
            aria-valuemin={0}
            aria-valuemax={100}
            className="relative h-1 overflow-hidden rounded-full bg-selected"
          >
            {!separateForecast && e?.projected != null && e.projected > card.percent && (
              <i
                title={tr('quotaEst.projTip')}
                className={cn('absolute inset-y-0 left-0 rounded-full opacity-30', hot ? 'bg-warn' : FILL[card.level])}
                style={{ width: `${Math.min(100, e.projected)}%` }}
              />
            )}
            <i
              className={cn('relative block h-full rounded-full', FILL[card.level])}
              style={{ width: `${Math.min(100, Math.max(card.percent, 2))}%` }}
            />
          </div>
          {e && (
            <i
              title={tr('quotaEst.paceTip', { p: percentText(e.elapsed * 100) })}
              className="absolute -inset-y-0.5 -ml-px w-0.5 rounded-sm bg-fg opacity-55"
              style={{ left: `${e.elapsed * 100}%` }}
            />
          )}
        </div>
      )}
      {forecast && e && (
        <div
          title={forecastBasis(e)}
          className={cn('mt-1.5 text-label tabular-nums', hot ? 'text-warn' : 'text-fg-muted')}
        >
          {forecast}
        </div>
      )}
      {budget && (
        <div className={cn(forecast ? 'mt-px' : 'mt-1.5', 'text-label text-fg-secondary tabular-nums')}>{budget}</div>
      )}
      <div
        className={cn(
          forecast || budget ? 'mt-px' : 'mt-1.5',
          'text-label tabular-nums',
          full ? 'text-danger' : 'text-fg-faint',
        )}
      >
        {card.note}
      </div>
    </div>
  )
}

/** Antigravity 两个额度池各自的小标题（docs/ui/antigravity-quota-pools.md） */
function PoolHead({ name, first = false, children }: { name: string; first?: boolean; children?: ReactNode }) {
  return (
    <div
      className={cn(
        'mx-0.5 mb-1.5 flex items-center gap-1.5 text-label font-medium text-fg-muted',
        first ? 'mt-0' : 'mt-3',
      )}
    >
      <span>{name}</span>
      {children}
    </div>
  )
}

/** 「其它」小列表的一行：名字（后面可带小字）、小进度条、数值 */
function Row({ row }: { row: QuotaRow }) {
  return (
    <div className="flex h-[26px] items-center gap-2.5 text-meta">
      <span className="min-w-0 flex-1 truncate text-fg-secondary">
        {row.name}
        {row.note && <span className="ml-1.5 text-label text-fg-faint tabular-nums">{row.note}</span>}
      </span>
      {row.percent !== null && (
        <span
          role="progressbar"
          aria-label={row.name}
          aria-valuenow={Math.round(row.percent)}
          aria-valuemin={0}
          aria-valuemax={100}
          className="h-1 w-[84px] shrink-0 overflow-hidden rounded-full bg-subtle"
        >
          <i
            className={cn('block h-full rounded-full', FILL[row.level])}
            style={{ width: `${Math.min(100, Math.max(row.percent, 2))}%` }}
          />
        </span>
      )}
      <span
        className={cn('min-w-[76px] text-right tabular-nums', row.level === 'normal' ? 'text-fg' : TEXT[row.level])}
      >
        {row.value}
      </span>
    </div>
  )
}
