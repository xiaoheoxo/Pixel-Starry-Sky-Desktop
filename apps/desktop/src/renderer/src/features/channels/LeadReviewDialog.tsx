import { useState } from 'react'
import { CHAT_PROJECT_ID, isChatProject } from '@pixelsky/protocol'
import type { AgentMember, Channel } from '@/data/types'
import { useEngineState } from '@/features/engine'
import { machineOf } from '@/features/machines/store'
import { useI18n } from '@/i18n/I18nProvider'
import { tr, translateMessage } from '@/i18n/core'
import { Select, Switch } from '@/ui'
import { ConfirmDialog } from '@/ui/ConfirmDialog'
import { DEFAULT_LEAD_REVIEW, type LeadReviewRules } from '../../../../shared/types/channels'
import { DIGEST_HOUR } from '../../../../shared/channels/alerts'
import { reviewScope, threadSettings } from '../../../../shared/channels/leadReview'
import { channelActions } from './store'

export function LeadReviewDialog({
  channel,
  leader,
  onClose,
}: {
  channel: Channel
  leader: AgentMember
  onClose: () => void
}) {
  useI18n()
  const projects = useEngineState(s => s.projects)
  const config = useEngineState(s => s.config)
  const settings = threadSettings(leader.engine, config)
  const original = channel.leadReview ?? DEFAULT_LEAD_REVIEW
  const [rules, setRules] = useState(original)
  const [hour, setHour] = useState(channel.digestHour ?? DIGEST_HOUR)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const effective = reviewScope(rules, leader.engine, config)
  const enabled = rules.scope !== 'off'
  const patch = (changes: Partial<LeadReviewRules>) => setRules(prev => ({ ...prev, ...changes }))
  const save = async (run: boolean) => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await channelActions.updateChannel(channel.id, {
        leadReview: rules,
        ...(rules.daily && enabled ? { digestHour: hour } : {}),
      })
      if (run) await channelActions.review(channel.id, leader.id, rules.days)
      onClose()
    } catch (e) {
      setError(translateMessage(e instanceof Error ? e.message : String(e)))
      setBusy(false)
    }
  }
  const toggle = (key: 'read' | 'unfinished' | 'conflicts' | 'daily' | 'send', hint?: string) => (
    <div className="flex min-h-9 items-center gap-3 py-1">
      <div className="min-w-0 flex-1">
        <span className="block text-list text-fg">{tr(`channels.review.${key}`)}</span>
        {hint && <span className="block text-meta text-fg-muted">{hint}</span>}
      </div>
      {key === 'daily' && rules.daily && (
        <Select
          label={tr('alerts.rule.digest')}
          value={String(hour)}
          className="h-7 w-auto"
          fitContent
          options={Array.from({ length: 24 }, (_, h) => ({
            value: String(h),
            label: tr('alerts.digestAt', { hour: h }),
          }))}
          onChange={v => setHour(Number(v))}
        />
      )}
      <Switch
        size="sm"
        label={tr(`channels.review.${key}`)}
        checked={rules[key]}
        onChange={on => patch({ [key]: on })}
      />
    </div>
  )
  const local = projects.filter(p => machineOf(p.id) === 'local' && !isChatProject(p.id))
  const options = [{ id: CHAT_PROJECT_ID, name: tr('channels.review.chat'), path: '' }, ...local]
  return (
    <ConfirmDialog
      title={tr('channels.review.for', { name: leader.name })}
      confirmLabel={tr('channels.dialog.save')}
      cancelLabel={tr('channels.dialog.cancel')}
      onCancel={onClose}
      onConfirm={() => void save(false)}
      extra={effective !== 'off' ? { label: tr('channels.review.run'), onClick: () => void save(true) } : undefined}
      dirty={rules !== original || hour !== (channel.digestHour ?? DIGEST_HOUR)}
      error={error}
      busy={busy}
      description={
        <div data-lead-review="" className="flex flex-col gap-3">
          <p className="text-meta text-fg-muted">{tr('channels.review.intro')}</p>
          <div className="flex flex-col gap-2 rounded-lg border border-line-subtle bg-subtle/40 p-3">
            <div className="flex items-center justify-between gap-3">
              <span>{tr('channels.review.scope')}</span>
              <Select
                label={tr('channels.review.scope')}
                value={rules.scope}
                className="h-8"
                options={(['off', 'project', 'all'] as const).map(value => ({
                  value,
                  label: tr(`channels.review.${value}`),
                }))}
                onChange={scope => patch({ scope })}
              />
            </div>
            {enabled && (
              <div className="flex items-center justify-between gap-3">
                <span>{tr('channels.review.range')}</span>
                <Select
                  label={tr('channels.review.range')}
                  value={String(rules.days)}
                  className="h-8"
                  options={[1, 3, 7, 14, 30].map(n => ({ value: String(n), label: tr('channels.review.days', { n }) }))}
                  onChange={v => patch({ days: Number(v) })}
                />
              </div>
            )}
            {!settings ? (
              <p className="text-meta text-warn">{tr('channels.review.unsupported')}</p>
            ) : (
              effective !== rules.scope && (
                <p className="text-meta text-warn">
                  {tr('channels.review.limit', { scope: tr(`channels.review.${effective}`) })}
                </p>
              )
            )}
          </div>
          {enabled && (
            <>
              <div className="divide-y divide-line-subtle">
                {toggle('read')}
                {toggle('unfinished')}
                {toggle('conflicts')}
                {toggle('daily', rules.daily ? tr('channels.review.dailyHint') : undefined)}
                {toggle(
                  'send',
                  rules.send && !settings?.peerSend ? tr('channels.review.sendOff') : tr('channels.review.sendHint'),
                )}
              </div>
              <details className="rounded-lg border border-line-subtle px-3 py-2">
                <summary className="cursor-pointer text-list text-fg">
                  {tr('channels.review.exclude', { n: rules.excluded.length })}
                </summary>
                <div className="mt-2 max-h-40 overflow-y-auto [scrollbar-width:thin]">
                  {options.map(p => (
                    <label
                      key={p.id}
                      title={p.path}
                      className="flex min-h-8 cursor-pointer items-center gap-2 text-list"
                    >
                      <input
                        type="checkbox"
                        checked={rules.excluded.includes(p.id)}
                        onChange={e =>
                          patch({
                            excluded: e.target.checked
                              ? [...rules.excluded, p.id]
                              : rules.excluded.filter(id => id !== p.id),
                          })
                        }
                      />
                      <span className="truncate">{p.name}</span>
                    </label>
                  ))}
                </div>
              </details>
              <p className="text-meta text-fg-muted">{tr('channels.review.hint')}</p>
            </>
          )}
        </div>
      }
    />
  )
}
