// 概况 › 额度（「状态」里的一格）：最紧的那个窗口和照这个速度会不会提前用完。点开：账号的每个窗口（和输入框的额度按钮同一份数据），
// 条上竖线是这个窗口过了多少时间；本会话的轮次、用时、Token、费用（算得出才显示）、每轮 Token 的小柱图、按模型合计
import { useMemo, useRef } from 'react'
import { Activity } from 'lucide-react'
import type { Item } from '@pixelsky/protocol'
import { cn, Select } from '@/ui'
import { useI18n } from '@/i18n/I18nProvider'
import { tr } from '@/i18n/core'
import { useAccount } from '@/features/account/useAccount'
import { useEngineState } from '@/features/engine'
import { shortModel } from '@/features/session/live/agentTrace'
import {
  isSidePool,
  percentText,
  planEntries,
  quotaEntries,
  quotaLayout,
  resetShort,
  tightestEntry,
  type QuotaEntry,
} from '@/features/session/quota/quotaModel'
import { useMinuteNow } from '@/features/session/quota/quotaStore'
import { usdText } from '@/features/session/quota/estimate'
import { budgetLine, forecastBasis, forecastLine, localValueLine } from '@/features/session/quota/forecastPresentation'
import { feeRatio, usePlanFee, useQuotaEstimate, type QuotaEstimate } from '@/features/session/quota/useQuotaEstimate'
import { replyStatParts } from '@/features/session/turnStatsData'
import { useSettings } from '@/features/settings/SettingsProvider'
import { formatTokens } from '@/features/usage/format'
import { LEVEL_TONE } from './ContextSection'
import { useSessionQuota } from './overviewData'
import { countsForUsage, modelUsage, quotaRows, sessionUsage, windowElapsed, type SessionUsage } from './overviewModel'
import type { SectionProps } from './OverviewPanel'
import { Meter, NOTE, SECTION_LINKS, SectionLink, StatusTile, SUB_LABEL } from './Section'

/** 小柱图最多画最近这么多轮 */
const SPARK_TURNS = 12

export function UsageSection({ sessionId, active }: SectionProps) {
  return active ? <UsageBody sessionId={sessionId} /> : null
}

export function useSessionUsage(sessionId: string): SessionUsage | null {
  const kept = useRef<readonly Item[]>([])
  // 流式输出时 items 每来一个字都变，要算的这几条不变：引用都没变就不重算、不重新渲染
  const items = useEngineState(s => {
    const next = (s.snapshots[sessionId]?.items ?? []).filter(countsForUsage)
    const same = next.length === kept.current.length && next.every((item, i) => item === kept.current[i])
    return same ? kept.current : (kept.current = next)
  })
  return useMemo(() => sessionUsage(items), [items])
}

/** 条加一道竖线：这个窗口已经过去的时间 */
function PaceBar({ entry, now, className }: { entry: QuotaEntry; now: number; className?: string }) {
  const elapsed = windowElapsed(entry, now)
  return (
    <span className={cn('relative block', className)}>
      <Meter percent={entry.percent} level={entry.level} label={entry.name} />
      {elapsed !== null && (
        <i
          title={tr('overview.paceElapsed', { percent: percentText(elapsed * 100) })}
          className="absolute -inset-y-0.5 -ml-px w-0.5 rounded-sm bg-fg opacity-55"
          style={{ left: `${elapsed * 100}%` }}
        />
      )}
    </span>
  )
}

function UsageBody({ sessionId }: { sessionId: string }) {
  useI18n()
  const settings = useSettings()
  const { provider, quota, planLimits } = useSessionQuota(sessionId)
  const now = useMinuteNow()
  const { balanceText } = useAccount()
  const usage = useSessionUsage(sessionId)
  const estimate = useQuotaEstimate(provider, quota, now)
  const supported = !!provider && !!quota && quota.status !== 'unsupported'
  const entries = supported ? [...quotaEntries(quota, now), ...planEntries(planLimits, now)] : []
  const layout = supported ? quotaLayout(quota, { provider, now, balanceText, planLimits }) : null
  const rows = layout ? quotaRows(layout) : []
  // Antigravity 的 Claude / GPT 池：单独一节，不参与挑最紧的一项（docs/ui/antigravity-quota-pools.md）
  const side = layout?.side ?? []
  if (!rows.length && !usage) return null
  const parts = usage ? replyStatParts(usage.usage).parts : []
  const cost = parts.find(p => p.key === 'cost')
  const elapsed = usage && usage.usage.durationMs > 0 ? parts.find(p => p.key === 'elapsed') : undefined
  const tight = tightestEntry(entries.filter(e => !isSidePool(e)))
  const tightEstimate = tight ? estimate?.windows[tight.id] : undefined
  return (
    <StatusTile
      id="usage"
      icon={Activity}
      title={tight ? `${tr('overview.quota')} · ${tight.name}` : tr('overview.quota')}
      value={tight ? percentText(tight.percent) : (cost?.text ?? (usage?.tokens ? formatTokens(usage.tokens) : '—'))}
      folded={tight ? `${tr('overview.quota')} ${percentText(tight.percent)}` : undefined}
      tone={tight ? LEVEL_TONE[tight.level] : undefined}
      visual={tight && <PaceBar entry={tight} now={now} className="mt-[3px]" />}
      subTone={tightEstimate?.emptyAt != null ? 'warn' : undefined}
      sub={
        tightEstimate?.emptyAt != null
          ? (forecastLine(tightEstimate, now) ?? undefined)
          : tight?.resetsAt != null
            ? resetShort(tight.resetsAt, now)
            : usage
              ? tr('overview.sessionTurns', { count: usage.turns })
              : undefined
      }
    >
      {side.length > 0 && rows.length > 0 && (
        <div className={cn(SUB_LABEL, 'pt-0')}>
          {tr('quota.pool.main')} · {tr('quota.pool.inUse')}
        </div>
      )}
      {rows.map(row => {
        const entry = row.percent !== null ? entries.find(e => e.id === row.id) : undefined
        if (!entry)
          return (
            <div key={row.id} title={row.hover} className="flex min-h-6 items-center gap-[7px] text-fg-secondary">
              <span className="min-w-0 flex-1 truncate">{row.name}</span>
              <span className="whitespace-nowrap text-fg-muted tabular-nums">{row.value}</span>
            </div>
          )
        const est = estimate?.windows[entry.id]
        const forecast = est ? forecastLine(est, now) : null
        const budget = est ? budgetLine(est) : null
        return (
          <div key={row.id} title={row.hover} className="[&+&]:mt-2.5">
            <div className="flex min-w-0 items-baseline gap-1.5">
              <span className="font-medium whitespace-nowrap text-fg">{entry.name}</span>
              <b className="text-list font-medium tabular-nums">{percentText(entry.percent)}</b>
              <span className="ml-auto truncate text-label text-fg-muted">
                {entry.resetsAt !== null ? resetShort(entry.resetsAt, now) : row.value}
              </span>
            </div>
            <PaceBar entry={entry} now={now} className="mt-[5px] [&>[role=progressbar]]:h-1.5" />
            {forecast && est && (
              <div
                title={forecastBasis(est)}
                className={cn('mt-1 text-label tabular-nums', est.emptyAt !== null ? 'text-warn-fg' : 'text-fg-muted')}
              >
                {forecast}
              </div>
            )}
            {budget && <div className="mt-1 text-label text-fg-muted tabular-nums">{budget}</div>}
          </div>
        )
      })}
      {side.length > 0 && (
        <>
          <div className={SUB_LABEL}>
            {tr('quota.pool.side')} · {tr('quota.pool.sideHint')}
          </div>
          {side.map(row => {
            const entry = entries.find(e => e.id === row.id)
            if (!entry) return null
            return (
              <div key={row.id} className="[&+&]:mt-2.5">
                <div className="flex min-w-0 items-baseline gap-1.5">
                  <span className="font-medium whitespace-nowrap text-fg-secondary">{row.name}</span>
                  <b
                    className={cn(
                      'text-list font-medium tabular-nums',
                      row.level === 'full' ? 'text-danger' : row.level === 'warn' && 'text-warn-fg',
                    )}
                  >
                    {row.value}
                  </b>
                  <span className="ml-auto truncate text-label text-fg-muted">{row.note}</span>
                </div>
                <PaceBar entry={entry} now={now} className="mt-[5px] [&>[role=progressbar]]:h-1.5" />
              </div>
            )
          })}
        </>
      )}
      {entries.some(e => windowElapsed(e, now) !== null) && <p className={NOTE}>{tr('overview.paceNote')}</p>}
      {estimate?.month && <MonthWorth provider={provider} plan={quota?.plan ?? null} estimate={estimate} />}
      {usage && <SessionStats usage={usage} elapsed={elapsed?.text} cost={cost} />}
      <div className={SECTION_LINKS}>
        <SectionLink onClick={() => settings.openSettings('usage')}>{tr('overview.usagePage')}</SectionLink>
      </div>
    </StatusTile>
  )
}

function SessionStats({
  usage,
  elapsed,
  cost,
}: {
  usage: SessionUsage
  elapsed?: string
  cost?: { text: string; title?: string }
}) {
  const turns = usage.perTurn.slice(-SPARK_TURNS)
  const top = Math.max(...turns)
  const peak = usage.perTurn.indexOf(Math.max(...usage.perTurn))
  const models = modelUsage(usage.usage)
  const most = Math.max(...models.map(m => m.tokens))
  // 平台结算的费用是整轮的，分不到模型上：只在没有结算时按模型写费用
  const perModelCost = !usage.usage.settlement
  const stats = [
    { label: tr('overview.statTurns'), value: String(usage.turns) },
    elapsed && { label: tr('overview.statTime'), value: elapsed },
    usage.tokens !== null && { label: 'Token', value: formatTokens(usage.tokens) },
    cost && { label: tr('overview.statCost'), value: cost.text, title: cost.title },
  ].filter(s => !!s)
  return (
    <>
      <div className={SUB_LABEL}>{tr('overview.thisSession')}</div>
      <div className="grid grid-cols-4 gap-1.5 pt-0.5 pb-0.5">
        {stats.map(s => (
          <div
            key={s.label}
            title={'title' in s ? s.title : undefined}
            className="min-w-0 rounded-lg bg-ov-chip px-2 py-[5px]"
          >
            <b className="block truncate text-prose leading-[1.25] font-medium tabular-nums">{s.value}</b>
            <span className="block truncate text-label text-fg-muted">{s.label}</span>
          </div>
        ))}
      </div>
      {turns.length > 1 && (
        <>
          <div aria-label={tr('overview.perTurn')} className="mt-2 mb-0.5 flex h-[38px] items-end gap-1">
            {turns.map((t, i) => (
              <i
                key={i}
                title={formatTokens(t)}
                className={cn(
                  'min-h-[3px] flex-1 rounded-t-[4px] rounded-b-[2px]',
                  i === turns.length - 1 ? 'bg-accent' : 'bg-fg/16',
                )}
                style={{ height: `${Math.round((t / top) * 100)}%` }}
              />
            ))}
          </div>
          <div className="flex justify-between text-label text-fg-faint">
            <span>{tr('overview.perTurn')}</span>
            <span>{tr('overview.perTurnMax', { n: peak + 1, tokens: formatTokens(usage.perTurn[peak]!) })}</span>
          </div>
        </>
      )}
      {models.length > 0 && (
        <div className="mt-1.5 grid grid-cols-[max-content_minmax(20px,1fr)_auto_auto] items-center gap-x-2 gap-y-1 text-fg-secondary">
          {models.map(m => {
            const c = perModelCost ? replyStatParts(m.usage).parts.find(p => p.key === 'cost') : undefined
            return (
              <div key={m.model} className="contents">
                <span title={m.model}>{shortModel(m.model)}</span>
                <Meter percent={(m.tokens / most) * 100} muted />
                <span className="text-right text-fg-muted tabular-nums">{formatTokens(m.tokens)}</span>
                <span title={c?.title} className="text-right text-fg tabular-nums">
                  {c?.text}
                </span>
              </div>
            )
          })}
        </div>
      )}
    </>
  )
}

/** 近 30 天按 API 价折合多少、是月费的几倍（月费可选，存本机）、按模型（默认收起）、只算本机的说明 */
function MonthWorth({
  provider,
  plan,
  estimate,
}: {
  provider: Parameters<typeof usePlanFee>[0]
  plan: string | null
  estimate: QuotaEstimate
}) {
  const month = estimate.month!
  const { options, fee, pick } = usePlanFee(provider, plan)
  const ratio = feeRatio(month, fee)
  return (
    <>
      <div className="mt-2.5 flex min-h-7 flex-wrap items-center gap-x-1.5 gap-y-1 text-fg-secondary tabular-nums">
        <span>{localValueLine(month)}</span>
        {ratio && <span className="text-fg-muted">· {tr('quotaEst.ratio', { n: ratio })}</span>}
        {options.length > 0 && (
          <Select
            label={tr('quotaEst.fee')}
            value={fee?.id ?? ''}
            placeholder={tr('quotaEst.feeNone')}
            options={options.map(o => ({ value: o.id, label: o.label }))}
            onChange={pick}
            fitContent
            className="ml-auto h-6! w-auto gap-1 px-2! text-label!"
          />
        )}
      </div>
      {month.models.length > 1 && (
        <details className="mt-1 text-label text-fg-muted">
          <summary className="cursor-pointer select-none hover:text-fg">{tr('quotaEst.byModel')}</summary>
          {month.models.map(m => (
            <div key={m.model} className="flex justify-between gap-2 py-px">
              <span title={m.model} className="truncate">
                {shortModel(m.model)}
              </span>
              <span className="tabular-nums">{usdText(m.usd)}</span>
            </div>
          ))}
        </details>
      )}
      {month.unpricedModels > 0 && <p className={NOTE}>{tr('quotaEst.unpriced', { n: month.unpricedModels })}</p>}
      <p className={NOTE}>{tr('quotaEst.fine')}</p>
    </>
  )
}
