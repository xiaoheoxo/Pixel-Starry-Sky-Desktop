import { ExternalLink, Plug } from 'lucide-react'
import {
  USAGE_ACCOUNT_PIXELSKY,
  displayedUsageOutcome,
  usageHttpStatus,
  type EngineId,
  type UsageOutcome,
} from '@pixelsky/protocol'
import { useI18n } from '@/i18n/I18nProvider'
import { tr, type TranslationKey } from '@/i18n/core'
import { Button, EngineIcon } from '@/ui'
import { prettyModelName } from '@/features/settings/models/menuModelRules'
import { cacheHitRate, costState, outputSpeed } from '../aggregate'
import { costHint, dimLabel, formatFirstToken, formatRecordCost } from '../format'
import type { UsageRecord } from '../types'
import { UsageDetailCard } from './UsageTable'
import { RecordQuotaChanges } from './QuotaChanges'

export const outcomes: Record<UsageOutcome, TranslationKey> = {
  unknown: 'settings.usage.RemoteCallsTable.unknown',
  completed: 'settings.usage.RecordsTable.completed',
  interrupted: 'settings.usage.RecordsTable.interrupted',
  rate_limited: 'settings.usage.RemoteCallsTable.rateLimited',
  failed: 'session.live.agentTrace.failed',
}

export function sessionTitle(r: UsageRecord) {
  return r.sessionTitle || tr('settings.usage.RecordsTable.untitledConversation')
}

// 旧记录只有线路和账号，不根据当前登录状态补写历史数据。
function localProvider(r: UsageRecord): { brand: string; icon?: EngineId | 'platform' } {
  if (r.route === 'pixelsky') return { brand: tr('modelChannels.short.platform'), icon: 'platform' }
  if (r.route === 'cli') {
    if (r.engine === 'codex' || r.engine === 'dot') return { brand: 'OpenAI', icon: 'codex' }
    if (r.engine === 'claude') return { brand: 'Anthropic', icon: 'claude' }
    if (r.engine === 'antigravity') return { brand: 'Google', icon: 'antigravity' }
  }
  return { brand: dimLabel('route', r.route) }
}
export function RecordProvider({ record: r }: { record: UsageRecord }) {
  const { brand, icon } = localProvider(r)
  const account = r.account && r.account !== USAGE_ACCOUNT_PIXELSKY ? r.account : ''
  const plan =
    r.billing === 'balance'
      ? tr('usageCalls.balance')
      : r.billing === 'subscription'
        ? tr('usageCalls.plan')
        : dimLabel('route', r.route)
  const tier = r.tier && dimLabel('tier', r.tier)
  return (
    <div className="account" title={[brand, account, plan, tier].filter(Boolean).join(' · ')}>
      <div className="provider">
        {icon ? <EngineIcon engine={icon} size={15} /> : <Plug size={15} />}
        <span>
          {brand}
          {account && <span className="profile"> · {account}</span>}
        </span>
      </div>
      <div className="protocol">
        {plan !== brand && <span className="plan pixel">{plan}</span>}
        {tier && <span>{tier}</span>}
      </div>
      <RecordQuotaChanges record={r} />
    </div>
  )
}

export function RecordDetail({ r, onOpenSession }: { r: UsageRecord; onOpenSession: (id: string) => void }) {
  useI18n()
  const rate = cacheHitRate(r)
  return (
    <UsageDetailCard
      fields={[
        [tr('settings.usage.RecordsTable.conversation'), sessionTitle(r)],
        [tr('usageCalls.request'), prettyModelName(r.model)],
        [tr('sidebar.Sidebar.projects'), dimLabel('project', r.project ?? '')],
        [tr('session.ModelSourceMenu.engine'), dimLabel('engine', r.engine)],
        [tr('session.ModelSourceMenu.route'), dimLabel('route', r.route)],
        [tr('usage.dim.account'), dimLabel('account', r.account ?? '')],
        [tr('usage.dim.tier'), dimLabel('tier', r.tier ?? '')],
        ...(r.actualModel ? [[tr('usage.actualModel'), r.actualModel] as [string, string]] : []),
        [tr('settings.usage.RecordsTable.requestCount'), String(r.requests ?? '—')],
        ...(r.requestIndex
          ? [
              [tr('usageCalls.statusHint'), String(usageHttpStatus(r.httpStatus) ?? '—')] as [string, string],
              [tr('settings.usage.RecordsTable.outcome'), tr(outcomes[displayedUsageOutcome(r)])] as [string, string],
            ]
          : []),
        [tr('settings.usage.RecordsTable.inputCacheMisses'), r.input.toLocaleString('en-US')],
        [tr('session.turnStatsData.cacheWrite'), r.cacheWrite.toLocaleString('en-US')],
        [tr('session.turnStatsData.cacheRead'), r.cacheRead.toLocaleString('en-US')],
        [tr('session.live.SessionStrips.output'), r.output.toLocaleString('en-US')],
        [tr('settings.replyStats.cost'), formatRecordCost(r)],
        ...(r.costUsd === null ? [[tr('usageCost.reason'), costHint(costState(r))] as [string, string]] : []),
        [tr('settings.usage.KpiCards.cacheHit'), rate === null ? '—' : (rate * 100).toFixed(2) + '%'],
        [tr('usageColumns.tokenSpeed'), outputSpeed(r) === null ? '—' : `${Math.round(outputSpeed(r) ?? 0)} tok/s`],
        [tr('settings.usage.RemoteCallsTable.firstToken'), formatFirstToken(r.firstTokenMs)],
        r.requestIndex
          ? [tr('usageCalls.requestIndex'), String(r.requestIndex)]
          : [tr('settings.usage.RecordsTable.started'), new Date(r.startedAt).toLocaleString('zh-CN')],
        [
          tr(r.requestIndex ? 'usageCalls.observedAt' : 'settings.usage.RecordsTable.ended'),
          new Date(r.endedAt).toLocaleString('zh-CN'),
        ],
      ]}
      footer={
        <>
          <span className="selectable min-w-0 truncate font-mono text-label text-fg-faint" title={r.id}>
            {r.id}
          </span>
          <Button variant="ghost" icon={ExternalLink} onClick={() => onOpenSession(r.sessionId)}>
            {tr('settings.usage.RecordsTable.openConversation')}{' '}
          </Button>
        </>
      }
    />
  )
}
