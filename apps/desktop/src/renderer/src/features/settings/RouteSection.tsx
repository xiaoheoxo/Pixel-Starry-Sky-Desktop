import { useMemo, useState } from 'react'
import { Activity, ArrowRight, ChevronRight, CircleCheck, CirclePause, CircleX, Pause, Play, Split } from 'lucide-react'
import { outputSpeed, type EngineId, type UsageRecord } from '@pixelsky/protocol'
import { useI18n } from '@/i18n/I18nProvider'
import { getLocale, tr } from '@/i18n/core'
import { EngineIcon, Segmented, Select, type SegmentedOption } from '@/ui'
import { useAccount } from '@/features/account'
import { useProviders } from '@/features/account/providers'
import { useEngineState } from '@/features/engine'
import { machineOf, useMachines } from '@/features/machines/store'
import { useAccounts } from '@/features/model-channels/accountsStore'
import { useNow } from '@/features/session/live/stepClock'
import { dimLabel, formatDuration, formatTime, formatTokens } from '@/features/usage/format'
import { PAGE_SIZE, useUsage } from '@/features/usage/source'
import { defaultCallView } from '@/features/usage/settings/CallsTable'
import { outcomes, RecordDetail, sessionTitle } from '@/features/usage/settings/LocalRecord'
import { prettyModelName } from './models/menuModelRules'
import { SpeedCell } from '@/features/usage/settings/UsageTable'
import { QuotaChangeSwitch, RecordQuotaChanges } from '@/features/usage/settings/QuotaChanges'
import { LiveOutputCells, LiveQuotaChanges, RouteBoard, RouteDetails } from './RouteBoard'
import { agentName, agents, routePaths, type RoutePath } from './routeModel'
import './route.css'

type OnOpen = (sessionId: string) => void
const noRecords: UsageRecord[] = []

function usePaths() {
  const i18n = useI18n()
  const sessions = useEngineState(s => s.sessions)
  const engines = useEngineState(s => s.engines)
  const codex = useAccounts('codex')
  const claude = useAccounts('claude')
  const { status, user, account } = useAccount()
  const { providers } = useProviders()
  const { currentId } = useMachines()
  return useMemo(
    () =>
      routePaths(
        sessions.filter(s => machineOf(s.record.id) === currentId),
        {
          codex,
          claude,
          engines,
          providers,
          platform: status === 'signed-in' ? user : null,
          plan: account?.plan?.name,
          local: currentId === 'local',
          t: i18n.t,
        },
      ),
    [sessions, engines, codex, claude, status, user, account, providers, currentId, i18n],
  )
}

function Elapsed({ startedAt }: { startedAt: number }) {
  const now = useNow(true)
  return <>{formatDuration(Math.max(0, now - startedAt))}</>
}

function History({
  paths,
  records,
  onOpenSession,
  message,
}: {
  paths: RoutePath[]
  records: UsageRecord[]
  onOpenSession: OnOpen
  message: string | null
}) {
  const statuses: SegmentedOption<'all' | 'live' | 'completed' | 'failed'>[] = [
    { value: 'all', label: tr('usageCalls.all') },
    { value: 'live', label: tr('settings.usage.UsageChart.inProgress') },
    { value: 'completed', label: tr('session.live.agentTrace.completed') },
    { value: 'failed', label: tr('session.live.agentTrace.failed') },
  ]
  const [filter, setFilter] = useState<(typeof statuses)[number]['value']>('all')
  const [picked, setPicked] = useState('')
  const live = paths.filter(p => p.live && (filter === 'all' || filter === 'live'))
  const past = records.filter(r => filter === 'all' || r.outcome === filter)
  return (
    <section className="rt-history" data-usage-details="" data-call-table="">
      <div className="rt-history-head">
        <h3 title={tr('route.recent', { count: PAGE_SIZE })}>{tr('usageCalls.details')}</h3>
        <Segmented label={tr('route.callStatus')} value={filter} options={statuses} onChange={setFilter} size="sm" />
      </div>
      <div className="rt-list" role="list">
        <div className="rt-line rt-labels">
          <span>{tr('route.started')}</span>
          <span>{tr('settings.usage.RecordsTable.conversation')}</span>
          <span>{tr('route.agent')}</span>
          <span>{tr('session.ModelSourceMenu.model')}</span>
          <span>{tr('usage.dim.account')}</span>
          <span>{tr('session.live.AgentTracePanel.duration')}</span>
          <span>{tr('session.turnStatsData.outputTokens')}</span>
          <span className="rt-rate">{tr('route.outputSpeed')}</span>
          <span>{tr('usageCalls.status')}</span>
          <span />
        </div>
        {[...live, ...past].map(row => {
          const r = 'outcome' in row ? row : null
          const task = 'task' in row ? row.task : sessionTitle(row)
          const name = 'task' in row ? row.account.name : dimLabel('account', row.account ?? '')
          const engine = agents.find(e => e === row.engine)
          const open = picked === row.id
          const State = !r
            ? Activity
            : r.outcome === 'failed'
              ? CircleX
              : r.outcome === 'interrupted'
                ? CirclePause
                : CircleCheck
          return (
            <div role="listitem" key={row.id}>
              <button
                type="button"
                className="rt-line"
                onClick={() => setPicked(open ? '' : row.id)}
                aria-expanded={open}
              >
                <span title={row.startedAt ? new Date(row.startedAt).toLocaleString(getLocale()) : undefined}>
                  {row.startedAt ? formatTime(row.startedAt) : '—'}
                </span>
                <span title={task}>{task}</span>
                <span>
                  {engine && <EngineIcon engine={engine} size={16} />}
                  {engine ? agentName(engine) : row.engine}
                </span>
                <span title={row.model ?? undefined}>
                  {row.model ? prettyModelName(row.model) : tr('route.defaultModel')}
                </span>
                <span className="rt-identity" title={name}>
                  <span>{name}</span>
                  {'outcome' in row ? <RecordQuotaChanges record={row} /> : <LiveQuotaChanges path={row} />}
                </span>
                <span>
                  {r ? formatDuration(r.durationMs) : row.startedAt ? <Elapsed startedAt={row.startedAt} /> : '—'}
                </span>
                {'outcome' in row ? (
                  <>
                    <span>{formatTokens(row.output)}</span>
                    <span className="rt-rate">
                      <SpeedCell speed={outputSpeed(row)} />
                    </span>
                  </>
                ) : (
                  <LiveOutputCells path={row} />
                )}
                <span className={!r ? 'rt-live' : r.outcome === 'failed' ? 'rt-failed' : undefined}>
                  <State size={14} />
                  {r ? tr(outcomes[r.outcome]) : tr('settings.usage.UsageChart.inProgress')}
                </span>
                <ChevronRight size={14} />
              </button>
              {open && (
                <div className="rt-expand">
                  {'outcome' in row ? (
                    <RecordDetail r={row} onOpenSession={onOpenSession} />
                  ) : (
                    <RouteDetails path={row} onOpenSession={onOpenSession} />
                  )}
                </div>
              )}
            </div>
          )
        })}
        {message && filter !== 'live' && <div className="rt-empty">{message}</div>}
        {!live.length && !past.length && (!message || filter === 'live') && (
          <div className="rt-empty">{tr('usageCalls.noRows')}</div>
        )}
      </div>
    </section>
  )
}

export function RouteSection({ onOpenSession }: { onOpenSession: OnOpen }) {
  const modes: SegmentedOption<'parallel' | 'single'>[] = [
    { value: 'parallel', label: tr('route.parallel'), icon: Split },
    { value: 'single', label: tr('route.single'), icon: ArrowRight },
  ]
  const paths = usePaths()
  const [mode, setMode] = useState<'parallel' | 'single'>('parallel')
  const [scope, setScope] = useState<EngineId | 'all'>('all')
  const [selected, setSelected] = useState('')
  const [paused, setPaused] = useState(false)
  const single = mode === 'single'
  const current = paths.find(p => p.id === selected) ?? paths[0]
  const engine = single ? (current?.engine ?? 'all') : scope
  const visible = useMemo(
    () => (single ? (current ? [current] : []) : paths.filter(p => scope === 'all' || p.engine === scope)),
    [paths, single, current, scope],
  )
  const { page, error, loading } = useUsage(
    { range: '30d', filter: engine === 'all' ? {} : { engine } },
    0,
    defaultCallView,
  )
  const records = error ? noRecords : (page?.records ?? noRecords)
  const choices = agents.filter(
    e =>
      (e !== 'dot' && e !== 'omp') ||
      paths.some(p => p.engine === e) ||
      records.some(r => r.engine === e) ||
      e === scope,
  )
  const live = visible.filter(p => p.live)
  return (
    <section className="rt" data-paused={paused} data-setting-title={tr('projectTools.pick.route')}>
      <div className="rt-tools">
        <Segmented
          label={tr('route.mode')}
          value={mode}
          options={modes}
          onChange={value => {
            setMode(value)
            if (value === 'single') setSelected(visible[0]?.id ?? '')
            else setScope('all')
          }}
        />
        {single ? (
          <Select
            label={tr('route.path')}
            className="rt-scope"
            options={paths.map(p => ({
              value: p.id,
              label: agentName(p.engine),
              description: paths.some(other => other.engine === p.engine && other !== p)
                ? p.task + ' · ' + p.account.name
                : undefined,
            }))}
            value={current?.id ?? ''}
            onChange={setSelected}
            fitContent
          />
        ) : (
          <Select<EngineId | 'all'>
            label={tr('route.agent')}
            className="rt-scope"
            options={[
              { value: 'all', label: tr('route.allAgents') },
              ...choices.map(e => ({ value: e, label: agentName(e) })),
            ]}
            value={scope}
            onChange={setScope}
            fitContent
          />
        )}
        <QuotaChangeSwitch />
        <div className="rt-updates">
          <span>{live.length ? tr('route.live') : tr('modelChannels.menu.current')}</span>
          <button type="button" onClick={() => setPaused(!paused)} aria-pressed={paused}>
            {paused ? <Play size={14} /> : <Pause size={14} />} {paused ? tr('route.resume') : tr('route.pause')}
          </button>
        </div>
      </div>
      {visible.length ? (
        <RouteBoard paths={visible} onOpenSession={onOpenSession} />
      ) : (
        <div className="rt-stage rt-empty">{tr('route.noAccounts')}</div>
      )}
      <History
        paths={visible}
        records={engine === 'all' ? records : records.filter(r => r.engine === engine)}
        onOpenSession={onOpenSession}
        message={error ? tr('route.loadFailed') : loading && !page ? tr('usageCalls.loading') : null}
      />
    </section>
  )
}
