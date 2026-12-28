import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronDown, X } from 'lucide-react'
import { QUOTA_WINDOW_MINS, type QuotaChange, type RouteProgress } from '@pixelsky/protocol'
import { getLocale, tr } from '@/i18n/core'
import { formatBalance } from '@/features/account/format'
import { machineOf } from '@/features/machines/store'
import {
  QuotaChanges,
  quotaChangeTitle,
  quotaDrop,
  useQuotaChangesEnabled,
} from '@/features/usage/settings/QuotaChanges'
import { useEngineState } from '@/features/engine'
import { EngineIcon, IconButton, Logo, Popover, Button } from '@/ui'
import { motionEnabled } from '@/ui/motion'
import { useMinuteNow, useQuotaSnapshot, useQuotaSource } from '@/features/session/quota/quotaStore'
import { quotaEntries, resetFull, windowShort, type QuotaEntry } from '@/features/session/quota/quotaModel'
import { useNow } from '@/features/session/live/stepClock'
import { formatDuration } from '@/features/usage/format'
import { SpeedCell, UsageDetailCard } from '@/features/usage/settings/UsageTable'
import { agentName, groupName, routePhase, type RouteAccount, type RoutePath } from './routeModel'

type OnOpen = (sessionId: string) => void

/** 只让数值单元格订阅增量，避免每次输出都重测连线、重画整张表。 */
function useProgress(path: RoutePath) {
  const latest = useEngineState(s => s.routeProgress[path.id])
  return latest && latest.turnId === path.turnId ? latest : path.progress
}

function outputText(progress?: RouteProgress) {
  if (progress?.output == null) return '—'
  return (progress.estimated ? '≈ ' : '') + progress.output.toLocaleString('en-US')
}

function speedText({ value, estimated }: { value: number | null; estimated: boolean }) {
  return value == null ? '—' : (estimated ? '≈ ' : '') + Math.round(value) + ' tok/s'
}

function routeSpeed(path: RoutePath, progress?: RouteProgress) {
  const current = path.waiting ? null : (progress?.speed ?? null)
  const average = progress?.turnSpeed ?? progress?.estimatedTurnSpeed
  const generating = progress?.phase === 'generating'
  if (average != null && (!generating || current == null)) {
    const estimated = progress?.turnSpeed == null
    return {
      value: average,
      estimated,
      average: true,
      label: tr('route.turnSpeed'),
      help: estimated ? tr('route.estimatedTurnSpeed') : tr('route.turnSpeedHelp'),
    }
  }
  return {
    value: current,
    estimated: generating && current != null,
    average: false,
    label: tr('route.requestSpeed'),
    help: current == null ? '' : generating ? tr('route.estimatedSpeed') : tr('route.measuredSpeed'),
  }
}

export function LiveOutputCells({ path }: { path: RoutePath }) {
  const progress = useProgress(path)
  const speed = routeSpeed(path, progress)
  return (
    <>
      <span title={progress?.estimated ? tr('route.estimatedOutput') : tr('route.reportedOutput')}>
        {outputText(progress)}
      </span>
      <span className="rt-rate" title={[routePhase(path, progress), speed.help].filter(Boolean).join(' · ')}>
        {speedText(speed)}
      </span>
    </>
  )
}

function Equalizer() {
  return (
    <span className="rt-eq" aria-hidden="true">
      <i />
      <i />
      <i />
      <i />
    </span>
  )
}

function Sparkline({ values = [] }: { values?: number[] }) {
  const id = useId()
  if (values.length < 2)
    return (
      <svg aria-hidden="true" className="rt-spark" width="66" height="26" viewBox="0 0 66 26">
        <path d="M0 13H63" stroke="currentColor" strokeDasharray="3 3" opacity=".5" />
        {values.length === 1 && <circle r="2.2" cx="63" cy="13" fill="currentColor" />}
      </svg>
    )
  const min = Math.min(...values)
  const max = Math.max(...values)
  const heights = values.map(value => (max === min ? 13 : 21 - (16 * (value - min)) / (max - min)))
  const points = heights.map((y, i) => (63 * i) / (values.length - 1) + ',' + y).join(' ')
  return (
    <svg aria-hidden="true" className="rt-spark" width="66" height="26" viewBox="0 0 66 26">
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop stopColor="currentColor" stopOpacity=".20" />
          <stop offset="1" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      <polygon points={'0,26 ' + points + ' 63,26'} fill={'url(#' + id + ')'} />
      <polyline points={points} stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" fill="none" />
      <circle r="2.2" cx="63" cy={heights[heights.length - 1]} fill="currentColor" />
    </svg>
  )
}

function meterName(entry: QuotaEntry) {
  if (entry.durationMins === QUOTA_WINDOW_MINS.fiveHour) return tr('quota.duration.hour', { p0: 5 })
  if (entry.durationMins === QUOTA_WINDOW_MINS.week) return tr('quota.duration.day', { p0: 7 })
  return windowShort(entry.durationMins) || entry.label
}

function useRouteChanges(path?: RoutePath, accountRow = false) {
  return useEngineState(s => {
    if (!path?.live || !path.account.quota || path.account.quota === 'platform' || machineOf(path.id) !== 'local')
      return undefined
    const latest = s.routeProgress[path.id]
    const progress = latest?.turnId === path.turnId ? latest : path.progress
    return progress?.sharedQuota && !accountRow ? undefined : progress?.quotaChanges
  })
}

export function LiveQuotaChanges({ path }: { path: RoutePath }) {
  return <QuotaChanges changes={useRouteChanges(path)} />
}

function QuotaMeter({ entry, change, now }: { entry: QuotaEntry; change?: QuotaChange; now: number }) {
  const label = meterName(entry)
  const pct = Math.round(entry.percent) + '%'
  const pip = useRef<HTMLSpanElement>(null)
  const prev = useRef(change)
  useLayoutEffect(() => {
    const last = prev.current
    // 路由进度与额度快照分开发送，相差一帧时仍要从上次已显示的读数起算。
    if (change) prev.current = change
    const el = pip.current
    if (!el || !change || last?.to === change.to || !motionEnabled() || el.closest('[data-paused="true"]')) return
    const drop = quotaDrop(last?.from === change.from ? last.to : change.from, change.to)
    if (drop <= 0) return
    el.textContent = '−' + drop + '%'
    // 中途暂停或关掉动画也要清掉浮标，恢复时不补播旧扣减。
    el.onanimationend = el.onanimationcancel = () => {
      el.classList.remove('rt-pop')
      el.textContent = ''
    }
    el.classList.add('rt-pop')
  }, [change])
  const title =
    tr('quota.line.used', { p0: label, p1: pct }) + (entry.resetsAt ? ' · ' + resetFull(entry.resetsAt, now) : '')
  return (
    <span
      className="rt-quota"
      title={change ? title + '\n' + quotaChangeTitle(change) + '\n' + tr('route.quotaNote') : title}
    >
      <span>
        {label}
        <span className="rt-used">
          {getLocale() === 'en-US' ? ' ' : ''}
          {tr('quota.card.used')}
        </span>
      </span>
      <i>
        <b style={{ transform: 'scaleX(' + entry.percent / 100 + ')' }} />
        {change && <span key={change.to} aria-hidden="true" ref={pip} className="rt-drop" />}
      </i>
      <span className="rt-reading">
        {pct}
        {change && (
          <span className="rt-delta" key={change.to}>
            −{quotaDrop(change.from, change.to)}%
          </span>
        )}
      </span>
    </span>
  )
}

function Quotas({ account, path, details = false }: { account: RouteAccount; path?: RoutePath; details?: boolean }) {
  const changes = useRouteChanges(path, true)
  const enabled = useQuotaChangesEnabled()
  // 没有邮箱的 Antigravity 本机登录只订阅已有快照，不为路由图启动 /usage。
  const cachedOnly = account.quota === 'google' && !account.email
  const cached = useQuotaSnapshot(cachedOnly ? 'google' : null, null)
  const source = useQuotaSource(cachedOnly ? null : (account.quota ?? null), account.email ?? null, account.accountId)
  const quota = cachedOnly ? cached : source.quota
  const loading = source.loading
  const now = useMinuteNow()
  const entries = quota ? quotaEntries(quota, now) : []
  const balance = quota?.extras.balance
  const balanceRow = account.quota === 'platform' && (
    <span className="rt-no-meter">
      {balance ? (
        <>
          {tr('quota.card.balance')}{' '}
          <strong className="font-medium text-fg tabular-nums">
            {formatBalance(balance.amount, balance.currency)}
          </strong>
        </>
      ) : loading ? (
        tr('quota.balance.loading')
      ) : (
        tr('account.AccountMenu.balanceIsTemporarilyUnavailable')
      )}
    </span>
  )
  const message = loading ? tr('route.loadingQuota') : tr('route.noQuota')
  if (details)
    return (
      <div className="rt-resets">
        <b>{[groupName(account.group), account.name, account.plan].filter(Boolean).join(' · ')}</b>
        {balanceRow}
        {entries.map(e => (
          <div key={e.id}>
            <span>
              {tr(e.model ? 'quota.line.usedModel' : 'quota.line.used', {
                p0: e.model ? e.label : meterName(e),
                p1: Math.round(e.percent) + '%',
              })}
            </span>
            {e.resetsAt && <span>{resetFull(e.resetsAt, now)}</span>}
          </div>
        ))}
        {!entries.length && account.quota && !balanceRow && <span>{message}</span>}
      </div>
    )
  const meters = entries.filter(e => e.kind === 'window')
  const short = meters.find(e => e.durationMins === QUOTA_WINDOW_MINS.fiveHour)
  const week = meters.find(e => e.durationMins === QUOTA_WINDOW_MINS.week)
  const shown = short && week ? [short, week] : meters.slice(0, 2)
  if (!shown.length)
    return balanceRow || <span className="rt-no-meter">{entries.length ? tr('route.modelQuota') : message}</span>
  return (
    <>
      {balanceRow}
      <span className="rt-meters">
        {shown.map(e => (
          <QuotaMeter
            key={path?.turnId + ':' + e.id + ':' + e.resetsAt + ':' + enabled}
            entry={e}
            now={now}
            change={
              enabled && quota?.status === 'ok' && !e.expired
                ? changes?.find(
                    c => c.durationMins === e.durationMins && c.resetsAt === e.resetsAt && c.to === e.percent,
                  )
                : undefined
            }
          />
        ))}
      </span>
    </>
  )
}

export function RouteDetails({ path, onOpenSession }: { path: RoutePath; onOpenSession: OnOpen }) {
  const now = useNow(!!path.startedAt)
  const progress = useProgress(path)
  const speed = routeSpeed(path, progress)
  return (
    <UsageDetailCard
      fields={[
        [tr('route.agent'), agentName(path.engine)],
        [tr('session.ModelSourceMenu.model'), path.model || tr('route.defaultModel')],
        [tr('session.Composer.reasoningEffort'), path.effort || tr('engine.labels.default')],
        [tr('route.callAccount'), path.account.name],
        [tr('route.started'), path.startedAt ? new Date(path.startedAt).toLocaleTimeString(getLocale()) : '—'],
        [
          tr('session.live.AgentTracePanel.duration'),
          path.startedAt ? formatDuration(Math.max(0, now - path.startedAt)) : '—',
        ],
        [tr('route.turnOutput'), outputText(progress)],
        [speed.label, speedText(speed)],
      ]}
      footer={
        <div className="rt-foot">
          <span>{routePhase(path, progress)}</span>
          <Button variant="ghost" onClick={() => onOpenSession(path.id)}>
            {tr('sidebar.status.openChat')}
          </Button>
        </div>
      }
    />
  )
}

function Info({
  path,
  accountRow = false,
  children,
  onOpenSession,
}: {
  path: RoutePath
  accountRow?: boolean
  children: ReactNode
  onOpenSession: OnOpen
}) {
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  const { account } = path
  return (
    <>
      <button
        type="button"
        ref={anchor}
        className={accountRow ? 'rt-account-btn' : 'rt-agent-btn'}
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        aria-haspopup="dialog"
      >
        {children}
      </button>
      <Popover
        anchor={anchor}
        role="dialog"
        aria-label={accountRow ? tr('route.quota') : tr('route.details')}
        open={open}
        onClose={() => setOpen(false)}
        offset={8}
        align={accountRow ? 'end' : 'start'}
        className="rt-info"
        bare
      >
        <div className="rt-heading">
          <EngineIcon engine={accountRow ? account.icon : path.engine} size={19} />
          <strong>{accountRow ? account.name : path.task}</strong>
          <IconButton icon={X} label={tr('plugins.closeDetails')} onClick={() => setOpen(false)} />
        </div>
        {!accountRow && path.live && <RouteDetails path={path} onOpenSession={onOpenSession} />}
        <Quotas account={account} details />
      </Popover>
    </>
  )
}
type Wire = { d: string; key: string; call: RoutePath }
function Wires({ visible, folded, focus }: { visible: RoutePath[]; folded: string[]; focus: string | null }) {
  const surface = useRef<SVGSVGElement>(null)
  const [paths, setPaths] = useState<Wire[]>([])
  useLayoutEffect(() => {
    const el = surface.current?.parentElement
    if (!el) return
    const draw = () => {
      const rect = el.getBoundingClientRect()
      if (!rect.width) return
      const sx = el.offsetWidth / rect.width,
        sy = el.offsetHeight / rect.height
      const pins = new Map<string, { x: number; y: number }>()
      for (const pin of el.querySelectorAll<HTMLElement>('[data-pin]')) {
        const r = pin.getBoundingClientRect()
        if (r.width)
          pins.set(pin.dataset.pin!, {
            x: ((r.left + r.right) / 2 - rect.left) * sx,
            y: ((r.top + r.bottom) / 2 - rect.top) * sy,
          })
      }
      const next: Wire[] = []
      for (const [index, call] of visible.entries()) {
        for (const [from, to] of [
          ['source', 'in'],
          ['out', 'account'],
        ]) {
          const a = pins.get(call.id + from),
            b = pins.get(call.id + to)
          if (!a || !b) continue
          const mx = (a.x + b.x) / 2
          // 窄窗的起点在任务上方，沿左侧留白绕到任务卡。每条线留在画布内。
          const x = b.x - (8 + index * Math.min(9, rect.width / 44, 20 / visible.length))
          const d =
            from === 'source' && a.x >= b.x - 2
              ? `M${a.x} ${a.y} Q${x} ${a.y} ${x} ${a.y + 12} V${b.y - 12} Q${x} ${b.y} ${b.x} ${b.y}`
              : `M${a.x} ${a.y} C${mx} ${a.y} ${mx} ${b.y} ${b.x} ${b.y}`
          next.push({ d, key: call.id + from, call })
        }
      }
      setPaths(next)
    }
    const ro = new ResizeObserver(draw)
    ro.observe(el)
    for (const node of el.querySelectorAll('.rt-group,.rt-agent,.rt-account,.rt-source')) ro.observe(node)
    draw()
    return () => ro.disconnect()
  }, [visible, folded])
  return (
    <svg ref={surface} className="rt-wires" aria-hidden="true">
      {paths.map(({ key, d, call }) => (
        <g key={key} data-tone={call.tone} data-dim={!!focus && focus !== call.id && focus !== call.account.key}>
          <path d={d} className="rt-wire" />
          {call.live && <path d={d} pathLength={100} className="rt-beam" />}
        </g>
      ))}
    </svg>
  )
}

function Pins({ items, which }: { items: RoutePath[]; which: 'source' | 'account' }) {
  return (
    <span
      className={'rt-pins rt-' + which + '-pins'}
      style={{ height: (items.length - 1) * (which === 'source' ? 25 : 17) }}
      aria-hidden="true"
    >
      {items.map((c, index) => (
        <i
          key={c.id}
          data-pin={c.id + which}
          data-tone={c.tone}
          style={{ top: (index / Math.max(1, items.length - 1)) * 100 + '%' }}
        />
      ))}
    </span>
  )
}

function AccountSpeed({ path }: { path: RoutePath }) {
  const progress = useProgress(path)
  const speed = routeSpeed(path, progress)
  const phase = routePhase(path, progress)
  // 文字流已有估速，但累计输出可能还不够计算本轮均速。
  const last = speed.value == null ? progress?.samples.at(-1) : undefined
  const value = last ?? speed.value
  return (
    <>
      <span className="rt-idle" title={phase}>
        {phase}
      </span>
      <span className="rt-speed" title={last != null ? tr('route.lastSpeed') : speed.help || phase}>
        <Sparkline values={progress?.samples} />
        <b>
          {speed.average && <span>{tr('route.averageShort')} </span>}
          {last != null && <span>{tr('route.lastShort')} </span>}
          {(speed.estimated || last != null) && '≈ '}
          <SpeedCell speed={value} />
          {value == null && <span> tok/s</span>}
        </b>
      </span>
    </>
  )
}

export function RouteBoard({ paths, onOpenSession }: { paths: RoutePath[]; onOpenSession: OnOpen }) {
  const [folded, setFolded] = useState<string[]>([])
  const [focus, setFocus] = useState<string | null>(null)
  const focused = paths.find(p => p.id === focus || p.account.key === focus)
  const activeFocus = focused ? focus : null
  const highlight = (p: RoutePath, accountRow = false) => {
    const key = accountRow ? p.account.key : p.id
    const hit = accountRow ? focused?.account.key === key : activeFocus === p.id || activeFocus === p.account.key
    return {
      'data-tone': p.tone,
      'data-dim': !!activeFocus && !hit,
      'data-hit': hit,
      onMouseEnter: () => setFocus(key),
      onMouseLeave: () => setFocus(null),
      onFocus: () => setFocus(key),
      onBlur: () => setFocus(null),
    }
  }
  const groups = new Set(paths.map(p => p.account.group))
  const live = paths.some(p => p.live)
  return (
    <div className="rt-stage">
      <div className="rt-board" data-count={paths.length} data-live={live} aria-label={tr('route.paths')}>
        <Wires visible={paths} folded={folded} focus={activeFocus} />
        <div className="rt-source">
          <Logo size={42} />
          <div>
            <strong>{tr('modelChannels.short.platform')}</strong>
            <span className="rt-total">
              <i />
              {!live
                ? tr('overview.stateIdle')
                : paths.length === 1
                  ? tr('route.single')
                  : tr('route.parallelCount', { count: paths.length })}
            </span>
          </div>
          <Pins items={paths} which="source" />
        </div>
        <div className="rt-agents">
          {paths.map(p => (
            <div key={p.id} className="rt-agent" {...highlight(p)}>
              <i data-pin={p.id + 'in'} />
              <Info path={p} onOpenSession={onOpenSession}>
                <span className="rt-headline">
                  <EngineIcon engine={p.engine} size={21} />
                  <strong>{agentName(p.engine)}</strong>
                  {p.live && <Equalizer />}
                </span>
                <span className="rt-name" title={p.task}>
                  {p.task}
                </span>
                <span className="rt-model" title={p.model ?? undefined}>
                  {p.model ?? (p.live ? tr('route.defaultModel') : groupName(p.account.group))}
                </span>
              </Info>
              <i data-pin={p.id + 'out'} />
            </div>
          ))}
        </div>
        <div className="rt-groups">
          {Array.from(groups, group => {
            const items = paths.filter(p => p.account.group === group)
            const rows = new Set(items.map(p => p.account.key))
            const closed = folded.includes(group)
            return (
              <div key={group} className="rt-group">
                <button
                  type="button"
                  className="rt-provider"
                  aria-expanded={!closed}
                  onClick={() => {
                    setFocus(null)
                    setFolded(closed ? folded.filter(x => x !== group) : [...folded, group])
                  }}
                >
                  <EngineIcon engine={items[0].account.icon} size={20} />
                  <strong>{groupName(group)}</strong>
                  <span>
                    {rows.size === 1 ? tr('route.oneAccount') : tr('route.accountCount', { count: rows.size })}
                  </span>
                  {closed && (
                    <>
                      <Pins items={items} which="account" />
                      <small>
                        {live
                          ? items.length === 1
                            ? tr('route.oneCall')
                            : tr('route.callCount', { count: items.length })
                          : tr('overview.stateIdle')}
                      </small>
                    </>
                  )}
                  <ChevronDown size={16} strokeWidth={1.65} />
                </button>
                {!closed &&
                  Array.from(rows, key => {
                    const attached = items.filter(p => p.account.key === key)
                    const first = attached[0],
                      account = first.account
                    return (
                      <div
                        key={key}
                        className="rt-account"
                        data-route-account={account.icon}
                        data-idle={!live}
                        {...highlight(first, true)}
                      >
                        <Pins items={attached} which="account" />
                        <Info path={first} accountRow onOpenSession={onOpenSession}>
                          <span className="rt-account-line">
                            <b title={account.name}>{account.name}</b>
                            {account.plan && (
                              <span className="rt-plan" title={account.plan}>
                                {account.plan}
                              </span>
                            )}
                            {!first.live ? (
                              <span className="rt-idle">{tr('overview.stateIdle')}</span>
                            ) : attached.length === 1 ? (
                              <AccountSpeed path={first} />
                            ) : (
                              <span className="rt-idle">{tr('route.callCount', { count: attached.length })}</span>
                            )}
                          </span>
                          {attached.length > 1 &&
                            attached.map(path => (
                              <span className="rt-account-line" key={path.id}>
                                <b title={path.task}>{path.task}</b>
                                <AccountSpeed path={path} />
                              </span>
                            ))}
                          <Quotas account={account} path={attached[attached.length - 1]} />
                        </Info>
                      </div>
                    )
                  })}
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
