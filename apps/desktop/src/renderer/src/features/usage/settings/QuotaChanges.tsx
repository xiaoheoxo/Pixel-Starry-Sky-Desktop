import { QUOTA_WINDOW_MINS, type QuotaChange, type UsageRecord } from '@pixelsky/protocol'
import { tr } from '@/i18n/core'
import { Switch } from '@/ui'
import { withoutMachine } from '@/features/session/copyableId'
import { storedFlag } from '@/features/settings/storedValue'
import './quotaChanges.css'

const display = storedFlag('pixelsky.usage-show-quota-changes', true)
export const useQuotaChangesEnabled = display.useValue

export function QuotaChangeSwitch() {
  const checked = useQuotaChangesEnabled()
  const label = tr('usageCalls.showQuota')
  return (
    <label className="quota-toggle" title={tr('usageCalls.quotaHint')}>
      {label}
      <Switch label={label} size="sm" checked={checked} onChange={display.set} />
    </label>
  )
}

export const quotaDrop = (from: number, to: number) => Number((to - from).toFixed(2))
const windowName = (c: QuotaChange) => (c.durationMins === QUOTA_WINDOW_MINS.fiveHour ? '5h' : '7d')

export function quotaChangeTitle(c: QuotaChange) {
  return tr('usageCalls.quotaChange', { window: windowName(c), from: c.from, to: c.to, delta: quotaDrop(c.from, c.to) })
}

export function RecordQuotaChanges({ record }: { record: UsageRecord }) {
  if (
    record.route !== 'cli' ||
    !record.account?.trim() ||
    !record.quotaChanges?.length ||
    withoutMachine(record.sessionId) !== record.sessionId
  )
    return null
  return <QuotaChanges changes={record.quotaChanges} />
}

export function QuotaChanges({ changes }: { changes?: QuotaChange[] }) {
  const enabled = useQuotaChangesEnabled()
  if (!enabled || !changes?.length) return null
  return (
    <span className="quota-changes" title={[...changes.map(quotaChangeTitle), tr('usageCalls.quotaHint')].join('\n')}>
      {changes.map(c => (
        <span key={c.durationMins + ':' + c.to}>
          <span>{windowName(c)}</span> −{quotaDrop(c.from, c.to)}%
        </span>
      ))}
    </span>
  )
}
