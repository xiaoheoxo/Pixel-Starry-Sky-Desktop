import { Fragment, useMemo, useRef, useState, type CSSProperties } from 'react'
import {
  CalendarDays,
  ChevronDown,
  ChevronRight,
  ChevronLeft,
  ArrowUp,
  ArrowDown,
  ArrowRight,
  Zap,
  ChevronsUpDown,
  Columns3,
  Check,
  CloudOff,
  Monitor,
  Terminal,
  CodeXml,
  CircleHelp,
} from 'lucide-react'
import { CopyButton, EngineIcon, IconButton, Popover, Segmented, Select } from '@/ui'
import { scrollInPane, scrollPaneOf } from '@/ui/scrollInPane'
import { useI18n } from '@/i18n/I18nProvider'
import { tr, getLocale, type TranslationKey } from '@/i18n/core'
import { prettyModelName } from '@/features/settings/models/menuModelRules'
import { cacheHitRate } from '../aggregate'
import { callSpeed } from '../remoteSummary'
import { actualMoney, dimLabel, formatCost, formatDuration, formatTokens, formatFirstToken } from '../format'
import { tokenMixText } from '../tokenKinds'
import type { RemoteCall, RemoteCallPage, CallStatus } from '../remote-types'
import type { UsageRange, UsageRangeId } from '../types'
import { SpeedCell, UsageDetailCard, type UsageColumn } from './UsageTable'
import './remoteCalls.css'

const CLIENT_LABEL: Record<RemoteCall['client'], string> = {
  get 'pixelsky-desktop'() {
    return tr('settings.usage.RemoteCallsTable.desktop')
  },
  'jucode-cli': 'CLI',
  get api() {
    return tr('settings.usage.RemoteCallsTable.directApiKey')
  },
  get unknown() {
    return tr('settings.usage.RemoteCallsTable.unknown')
  },
}

const statuses: Record<CallStatus, TranslationKey> = {
  success: 'settings.usage.RemoteCallsTable.succeeded',
  rate_limited: 'settings.usage.RemoteCallsTable.rateLimited',
  error: 'session.live.agentTrace.failed',
}
const clientIcons = { 'pixelsky-desktop': Monitor, 'jucode-cli': Terminal, api: CodeXml, unknown: CircleHelp }
const count = (n: number) => n.toLocaleString('en-US')
const short = (n: number) => formatTokens(n).replace('k', 'K')
const input = (c: RemoteCall) => c.input + c.cacheRead + c.cacheWrite
const agent = (c: RemoteCall) =>
  c.engine ? dimLabel('engine', c.engine) : (CLIENT_LABEL[c.client] ?? CLIENT_LABEL.unknown)
const requested = (c: RemoteCall) => c.requestedModel || c.model
const actual = (c: RemoteCall) => c.actualModel || (c.requestedModel ? c.model : null)
const protocol = (c: RemoteCall) =>
  [
    c.protocol,
    c.stream
      ? c.protocol
        ? 'SSE'
        : tr('settings.usage.RemoteCallsTable.streaming')
      : tr('settings.usage.RemoteCallsTable.nonStreaming'),
  ]
    .filter(Boolean)
    .join(' · ')
const plan = (c: RemoteCall) =>
  c.billing === 'subscription' ? tr('usageCalls.plan') : c.billing === 'balance' ? tr('usageCalls.balance') : null
// 平台创建的 Key 名已带供应商前缀，详情里的 Key 仍显示原名。
const profile = (c: RemoteCall) => c.keyName?.replace(/^像素星空 · /, '') || tr('usageCalls.account')
const provider = (c: RemoteCall) => tr('modelChannels.short.platform') + ' · ' + profile(c)
const money = (c: RemoteCall) => (c.status === 'success' ? c.costUsd : null)
const timestamp = (c: RemoteCall) => new Date(c.createdAt).toLocaleString(getLocale(), { hour12: false })
const datePart = (t: number) =>
  new Date(t).toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' }).replace('/', '-')

function AgentCell({ call }: { call: RemoteCall }) {
  const Icon = clientIcons[call.client] ?? CircleHelp
  return (
    <span className="agent">
      {call.engine === 'codex' ? (
        <CodexMark />
      ) : call.engine ? (
        <EngineIcon engine={call.engine} size={18} />
      ) : (
        <Icon size={17} strokeWidth={1.6} />
      )}
      <span>{agent(call)}</span>
    </span>
  )
}
function CodexMark() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
      <rect width="24" height="24" rx="6.5" fill="#607ef2" />
      <path d="M7.1 17.5a4.9 4.9 0 0 1-1-9.6A6 6 0 0 1 17.7 9a4.35 4.35 0 0 1-.25 8.5Z" fill="#fff" />
      <path
        d="m8.2 10.5 2.4 2.2-2.4 2.1M12.5 14.8h3.3"
        fill="none"
        stroke="#5269df"
        strokeWidth="1.65"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}
function ProviderCell({ call: c }: { call: RemoteCall }) {
  return (
    <div className="account">
      <div className="provider">
        <EngineIcon engine="pixel" size={15} />
        <span>
          {tr('modelChannels.short.platform')}
          <span className="profile"> · {profile(c)}</span>
        </span>
      </div>
      <div className="protocol">
        {plan(c) && <span className={c.billing === 'subscription' ? 'plan' : 'plan pixel'}>{plan(c)}</span>}
        <span>{protocol(c)}</span>
      </div>
    </div>
  )
}

type CallColumn = UsageColumn<RemoteCall> & {
  weight: number
  compact: number
  value: (c: RemoteCall) => number | string | null
}
function column(
  key: string,
  label: TranslationKey | 'AGENT',
  weight: number,
  compact: number,
  value: CallColumn['value'],
  render: CallColumn['render'],
  title?: CallColumn['title'],
  help?: TranslationKey,
): CallColumn {
  return {
    key,
    get label() {
      return label === 'AGENT' ? label : tr(label)
    },
    weight,
    compact,
    value,
    render,
    title,
    get help() {
      return help ? tr(help) : undefined
    },
  }
}
// 表头、列选择、行内容与排序共用同一列定义。按原始数值排序，缺失值始终在末尾。
export const COLUMNS: CallColumn[] = [
  column(
    'time',
    'settings.usage.RecordsTable.time',
    0.84,
    4,
    c => c.createdAt,
    c => {
      const d = new Date(c.createdAt)
      return (
        <span className="time-value">
          {d.toDateString() !== new Date().toDateString() && <small>{datePart(c.createdAt)}</small>}
          {d.toTimeString().slice(0, 8)}
        </span>
      )
    },
    timestamp,
  ),
  column('agent', 'AGENT', 1.54, 7.85, agent, c => <AgentCell call={c} />, agent, 'usageCalls.agent'),
  column(
    'requested',
    'usageCalls.request',
    1.5,
    7.35,
    requested,
    c => <span>{prettyModelName(requested(c))}</span>,
    c => c.requestedModel || tr('usageCalls.bill') + ' · ' + c.model,
  ),
  column(
    'provider',
    'usageCalls.provider',
    2.48,
    12.1,
    provider,
    c => <ProviderCell call={c} />,
    c => [provider(c), plan(c), protocol(c)].filter(Boolean).join(' · '),
  ),
  column(
    'actual',
    'usageCalls.actual',
    1.56,
    7.4,
    actual,
    c => (
      <span className="effective">
        <span>{actual(c) ? prettyModelName(actual(c)!) : '—'}</span>
        {c.fast && <Zap size={12} fill="currentColor" aria-label={tr('usageCalls.fast')} />}
      </span>
    ),
    c => c.actualModel || (c.requestedModel ? tr('usageCalls.bill') + ' · ' + c.model : tr('usageCalls.noActual')),
  ),
  column(
    'total',
    'usageCalls.input',
    1.3,
    6.6,
    input,
    c => short(input(c)),
    c => tokenMixText(c, count, '\n'),
    'usageCalls.inputHint',
  ),
  column(
    'output',
    'session.live.SessionStrips.output',
    0.56,
    2.65,
    c => c.output,
    c => short(c.output),
    c => count(c.output),
  ),
  column(
    'hit',
    'settings.replyStats.cacheHitRate',
    1.03,
    4.75,
    cacheHitRate,
    c => {
      const rate = cacheHitRate(c)
      return rate === null ? '—' : (rate * 100).toFixed(2) + '%'
    },
    c => count(c.cacheRead) + ' / ' + count(input(c)),
    'usageColumns.cacheHitHelp',
  ),
  column(
    'costUsd',
    'settings.replyStats.cost',
    1.08,
    5.35,
    money,
    c => (money(c) === null ? '—' : <span className="money">{actualMoney(c.costUsd!)}</span>),
    c => formatCost(money(c), 'platform', c.billing),
  ),
  column(
    'firstTokenMs',
    'usageCalls.first',
    0.84,
    4,
    c => c.firstTokenMs,
    c => formatFirstToken(c.firstTokenMs),
    c => (c.firstTokenMs == null ? '—' : count(c.firstTokenMs) + ' ms'),
    'usageColumns.firstTokenHelp',
  ),
  column(
    'durationMs',
    'session.live.AgentTracePanel.duration',
    0.6,
    2.66,
    c => c.durationMs,
    c => (
      <span className={c.durationMs >= 30000 ? 'slow' : c.durationMs >= 18000 ? 'warm' : ''}>
        {c.durationMs < 10000 ? formatFirstToken(c.durationMs) : formatDuration(c.durationMs)}
      </span>
    ),
    c => count(c.durationMs) + ' ms',
    'usageColumns.durationHelp',
  ),
  column(
    'speed',
    'usageColumns.speed',
    0.93,
    4.55,
    callSpeed,
    c => (
      <span>
        <SpeedCell speed={callSpeed(c)} />
      </span>
    ),
    c => {
      const v = callSpeed(c)
      return v === null ? '—' : v.toFixed(2) + ' tok/s'
    },
    'usageColumns.speedHelp',
  ),
  column(
    'httpStatus',
    'usageCalls.status',
    0.61,
    3,
    c => c.httpStatus,
    c => (
      <span className={'result ' + c.status}>
        <i />
        {c.httpStatus || '—'}
      </span>
    ),
    c => tr(statuses[c.status] ?? statuses.error),
    'usageCalls.statusHint',
  ),
]

export interface CallView {
  status: CallStatus | 'all'
  sort: string
  dir: number
}
export const defaultCallView: CallView = { status: 'all', sort: 'time', dir: -1 }
export const needsCallRange = (v: CallView) => v.status !== 'all' || v.sort !== 'time' || v.dir !== -1

function sortedCalls(calls: RemoteCall[], view: CallView, locale: string) {
  const field = COLUMNS.find(c => c.key === view.sort) ?? COLUMNS[0]
  return calls
    .filter(c => view.status === 'all' || c.status === view.status)
    .map(c => ({ call: c, v: field.value(c) }))
    .sort(({ v: x }, { v: y }) => {
      if (x == null || y == null) return x == null && y == null ? 0 : x == null ? 1 : -1
      return (
        view.dir * (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), locale))
      )
    })
    .map(r => r.call)
}
const allKeys = COLUMNS.map(c => c.key)
const columnPreference = 'pixelsky.usage-hidden-columns'
function readColumns(): string[] {
  try {
    const hidden: unknown = JSON.parse(localStorage.getItem(columnPreference) ?? '[]')
    if (Array.isArray(hidden)) return allKeys.filter(k => !hidden.includes(k))
  } catch {
    /* 损坏的配置使用默认列。 */
  }
  return allKeys
}
const pairs = [[0, 1], [2, 4], [3], [5], [6], [7], [8], [9, 10], [11], [12]]
const pairWeights = [7.8, 7.65, 12.24, 6.65, 3, 5.15, 4.6, 4.43, 4.56, 2.97]
function pairLabel(first: CallColumn, second: CallColumn) {
  if (first.key === 'requested') return tr('usageCalls.modelPair')
  if (first.key === 'firstTokenMs') return tr('usageCalls.timingPair')
  return first.label + ' / ' + second.label
}
function layout(cols: string[]) {
  const present = (i: number) => cols.includes(COLUMNS[i].key)
  const tracks = (key: 'weight' | 'compact') => COLUMNS.flatMap((c, i) => (present(i) ? [c[key] + 'fr'] : [])).join(' ')
  const folded: Record<number, { label: string | null; extra: boolean; style: CSSProperties }> = {}
  const paired: string[] = []
  for (const [n, group] of pairs.entries()) {
    const visible = group.filter(present)
    if (!visible.length) continue
    paired.push(pairWeights[n] + 'fr')
    const label = visible.length === 2 ? pairLabel(COLUMNS[visible[0]], COLUMNS[visible[1]]) : null
    visible.forEach((i, k) => {
      folded[i] = {
        label,
        extra: k === 1,
        style: {
          '--where': paired.length,
          '--slot': visible.length === 1 ? '1 / span 2' : k + 1,
          '--alignment': visible.length === 1 ? 'center' : k ? 'start' : 'end',
        } as CSSProperties,
      }
    })
  }
  return {
    present,
    folded,
    cols,
    style: { '--shown': tracks('weight'), '--tight': tracks('compact'), '--folded': paired.join(' ') } as CSSProperties,
  }
}
type CallGrid = ReturnType<typeof layout>
function ColumnChooser({
  cols,
  update,
  status,
  onStatus,
}: {
  cols: string[]
  update: (v: string[]) => void
  status: CallView['status']
  onStatus: (v: CallView['status']) => void
}) {
  const displayOptions: Array<{ value: CallView['status']; label: string }> = [
    { value: 'all', label: tr('usageCalls.all') },
    ...(['success', 'rate_limited', 'error'] as const).map(value => ({ value, label: tr(statuses[value]) })),
  ]
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  const isAll = cols.length === allKeys.length
  function toggle(id: string) {
    update(cols.includes(id) ? cols.filter(k => k !== id) : [...cols, id])
  }
  return (
    <>
      <button
        ref={anchor}
        className={'choose-cols scope-select ' + (!isAll || status !== 'all' ? 'active-filter' : '')}
        type="button"
        aria-label={tr('usageCalls.columns')}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Columns3 size={14} strokeWidth={1.7} />
        <span>{tr('usageCalls.columns')}</span>
        {!isAll && <span className="chosen-count">{cols.length}</span>}
        {status !== 'all' && <span className="current-status">{tr(statuses[status])}</span>}
        <ChevronDown size={14} strokeWidth={1.5} />
      </button>
      <Popover
        open={open}
        onClose={() => setOpen(false)}
        anchor={anchor}
        align="end"
        offset={6}
        bare
        role="dialog"
        layer="dialog"
        aria-label={tr('usageCalls.columns')}
        className="usage-column-menu choose-menu"
      >
        <div className="choose-heading">
          <strong>{tr('usageCalls.columns')}</strong>
          <span aria-live="polite">
            {cols.length} / {allKeys.length}
          </span>
          <button type="button" disabled={isAll} onClick={() => update(allKeys)}>
            {tr('usageCalls.restore')}
          </button>
        </div>
        <div className="check-grid">
          {COLUMNS.map(({ key: id, label, help: desc }) => (
            <label key={id} title={desc}>
              <input type="checkbox" checked={cols.includes(id)} onChange={() => toggle(id)} />
              <span aria-hidden="true">
                <Check size={12} strokeWidth={2.8} />
              </span>
              {label}
            </label>
          ))}
        </div>
        <div className="status-control">
          <span>{tr('usageCalls.statusFilter')}</span>
          <Segmented
            label={tr('usageCalls.statusFilter')}
            options={displayOptions}
            value={status}
            size="sm"
            onChange={s => {
              onStatus(s)
              setOpen(false)
            }}
          />
        </div>
      </Popover>
    </>
  )
}

function Head({ view, change, grid }: { view: CallView; change: (v: CallView) => void; grid: CallGrid }) {
  return (
    <div role="row" className="record-grid record-head">
      {COLUMNS.map(({ key: id, label, help }, i) => {
        if (!grid.present(i)) return null
        const active = view.sort === id
        const Icon = active ? (view.dir === 1 ? ArrowUp : ArrowDown) : ChevronsUpDown
        const { label: folded, extra, style } = grid.folded[i]
        return (
          <div
            role="columnheader"
            className={'col-' + id + (i >= 5 ? ' numeric' : '') + (extra ? ' paired-secondary' : '')}
            key={id}
            style={style}
            aria-sort={!active ? 'none' : view.dir === 1 ? 'ascending' : 'descending'}
          >
            <button
              type="button"
              onClick={() => change({ ...view, sort: id, dir: active ? -view.dir : i > 0 && i < 5 ? 1 : -1 })}
              title={[help || label, tr('usageCalls.sort')].join(' · ')}
            >
              <span className={folded ? 'full-label' : ''}>{label}</span>
              {folded && <span className="folded-label">{folded}</span>}
              <Icon className={active ? 'sort-mark chosen' : 'sort-mark'} size={12} strokeWidth={2} />
            </button>
          </div>
        )
      })}
    </div>
  )
}

interface TableProps {
  page: RemoteCallPage
  pageSize: number
  offset: number
  loading: boolean
  onPage: (offset: number) => void
  view: CallView
  change: (v: CallView) => void
  model?: string
  models: string[]
  onPickModel: (model?: string) => void
}

export function RemoteCallsTable({
  page,
  pageSize,
  offset,
  loading,
  onPage,
  view,
  change,
  model,
  models,
  onPickModel,
}: TableProps) {
  const { locale } = useI18n()
  const [cols, update] = useState(readColumns)
  const [open, setOpen] = useState<string | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const grid = layout(cols)
  const all = needsCallRange(view)
  const list = useMemo(
    () => (all ? sortedCalls(page.calls, view, locale) : page.calls.slice(0, pageSize)),
    [all, page.calls, view, locale, pageSize],
  )
  const total = all ? list.length : page.total
  const start = all ? offset : page.offset
  const rows = all ? list.slice(start, start + pageSize) : list
  const end = start + rows.length
  const modelOptions = [
    { value: '', label: tr('usageCalls.allModels') },
    ...Array.from(new Set([...models, ...page.calls.map(c => c.model), model]))
      .filter((id): id is string => !!id)
      .map(id => ({ value: id, label: prettyModelName(id) })),
  ]
  function setColumns(v: string[]) {
    update(v)
    try {
      localStorage.setItem(columnPreference, JSON.stringify(allKeys.filter(k => !v.includes(k))))
    } catch {
      /* 当前窗口仍可调整列 */
    }
  }
  function resetPosition() {
    const el = box.current
    const pane = el && scrollPaneOf(el)
    if (el && pane && el.getBoundingClientRect().top < pane.getBoundingClientRect().top)
      scrollInPane(el, 'start', { pane })
    setOpen(null)
  }
  function flip(target: number) {
    resetPosition()
    onPage(target)
  }
  function changeView(next: CallView) {
    resetPosition()
    change(next)
  }
  return (
    <div ref={box} className="call-panel" data-call-table="" aria-busy={loading}>
      <div className="call-toolbar">
        <h3>{tr('settings.usage.RemoteCallsTable.accountRequests')}</h3>
        <div className="filters">
          <Select
            className={'scope-select ' + (model ? 'active-filter' : '')}
            label={tr('usageCalls.modelFilter')}
            options={modelOptions}
            value={model ?? ''}
            onChange={v => {
              resetPosition()
              onPickModel(v || undefined)
            }}
          />
          <ColumnChooser
            cols={cols}
            update={setColumns}
            status={view.status}
            onStatus={v => changeView({ ...view, status: v })}
          />
        </div>
        <div className="paging">
          <span aria-live="polite">{loading ? '…' : (total ? start + 1 : 0) + '–' + end + ' / ' + count(total)}</span>
          <IconButton
            icon={ChevronLeft}
            label={tr('settings.usage.UsageTable.previousPage')}
            disabled={loading || start === 0}
            onClick={() => flip(Math.max(0, start - pageSize))}
          />
          <IconButton
            icon={ChevronRight}
            label={tr('settings.usage.UsageTable.nextPage')}
            disabled={loading || end >= total}
            onClick={() => flip(start + pageSize)}
          />
        </div>
      </div>
      {cols.length === 0 ? (
        <div className="no-hits no-columns">
          {tr('usageCalls.noColumns')}
          <button onClick={() => setColumns(allKeys)}>{tr('usageCalls.restore')}</button>
        </div>
      ) : (
        <>
          <div
            className={
              'calls' +
              (cols.length !== COLUMNS.length ? ' customized' : '') +
              (cols.includes('provider') ? '' : ' lean')
            }
            role="table"
            aria-label={tr('settings.usage.RemoteCallsTable.accountRequests')}
            aria-colcount={cols.length}
            style={grid.style}
          >
            <Head view={view} change={changeView} grid={grid} />
            {loading && (
              <div className="call-busy" role="status">
                {tr('usageCalls.loading')}
                {all && <button onClick={() => changeView(defaultCallView)}>{tr('usageCalls.stop')}</button>}
              </div>
            )}
            {rows.map(c => {
              const active = open === c.id
              const toggle = () => setOpen(active ? null : c.id)
              return (
                <Fragment key={c.id}>
                  <div
                    role="row"
                    className="record-grid record"
                    tabIndex={0}
                    aria-expanded={active}
                    onClick={toggle}
                    onKeyDown={e => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        toggle()
                      }
                      if (e.key === 'Escape' && active) {
                        e.preventDefault()
                        setOpen(null)
                      }
                    }}
                  >
                    {COLUMNS.map(
                      (col, i) =>
                        grid.present(i) && (
                          <div
                            role="cell"
                            className={'col-' + col.key + (i >= 5 ? ' numeric' : '')}
                            style={grid.folded[i].style}
                            data-name={col.label}
                            title={col.title?.(c)}
                            key={col.key}
                          >
                            {col.render(c)}
                          </div>
                        ),
                    )}
                  </div>
                  {active && (
                    <div className="call-detail usage-expand" role="row">
                      <div role="cell" aria-colspan={cols.length}>
                        <CallDetail c={c} />
                      </div>
                    </div>
                  )}
                </Fragment>
              )
            })}
          </div>
          {!rows.length && !loading && (
            <div className="no-hits">
              {tr('usageCalls.noRows')}
              <button onClick={() => changeView(defaultCallView)}>{tr('usageCalls.reset')}</button>
            </div>
          )}
          {rows.length > 10 && (
            <div className="page-end">
              <button onClick={() => scrollInPane(box.current, 'start', { behavior: 'smooth' })}>
                {tr('usageCalls.top')}
                <ArrowUp size={14} />
              </button>
              <button disabled={loading || end >= total} onClick={() => flip(start + pageSize)}>
                {tr('settings.usage.UsageTable.nextPage')}
                <ArrowRight size={14} />
              </button>
            </div>
          )}
        </>
      )}
    </div>
  )
}

export function AccountRange({ range, onChange }: { range: UsageRange; onChange: (v: UsageRange) => void }) {
  const choices: Array<{ value: UsageRangeId | 'custom'; label: string }> = [
    { value: 'today', label: tr('settings.usage.DailyChart.today') },
    { value: '7d', label: tr('usageCalls.7d') },
    { value: '30d', label: tr('usageCalls.30d') },
    { value: '90d', label: tr('usageCalls.90d') },
  ]
  if (typeof range !== 'string')
    choices.push({ value: 'custom', label: datePart(range.from) + ' – ' + datePart(range.to) })
  return (
    <Select
      icon={<CalendarDays size={14} strokeWidth={1.7} />}
      className="scope-select"
      label={tr('usageCalls.dateRange')}
      options={choices}
      value={typeof range === 'string' ? range : 'custom'}
      onChange={v => {
        if (v !== 'custom') onChange(v)
      }}
    />
  )
}

function CallDetail({ c }: { c: RemoteCall }) {
  useI18n()
  return (
    <UsageDetailCard
      fields={[
        ['AGENT', agent(c)],
        [tr('usageCalls.request'), requested(c)],
        [tr('usageCalls.actual'), c.actualModel ?? '—'],
        [tr('usageCalls.bill'), c.model],
        [tr('usageCalls.provider'), provider(c)],
        [tr('usageCalls.channel'), protocol(c)],
        [tr('settings.usage.RemoteCallsTable.client'), CLIENT_LABEL[c.client]],
        [tr('settings.usage.RemoteCallsTable.device'), c.device ?? '—'],
        ['Key', c.keyName ?? '—'],
        [
          tr('settings.usage.RemoteCallsTable.requestType'),
          c.stream
            ? tr('settings.usage.RemoteCallsTable.streaming')
            : tr('settings.usage.RemoteCallsTable.nonStreaming'),
        ],
        ['HTTP', `${c.httpStatus}`],
        [tr('settings.usage.RecordsTable.inputCacheMisses'), count(c.input)],
        [tr('session.turnStatsData.cacheWrite'), count(c.cacheWrite)],
        [tr('session.turnStatsData.cacheRead'), count(c.cacheRead)],
        [tr('session.live.SessionStrips.output'), count(c.output)],
        [tr('settings.usage.RemoteCallsTable.charge'), formatCost(money(c), 'platform', c.billing)],
        [
          tr('settings.usage.RemoteCallsTable.timeToFirstToken'),
          c.firstTokenMs === null ? '—' : `${c.firstTokenMs} ms`,
        ],
        [tr('usageColumns.tokenSpeed'), callSpeed(c) === null ? '—' : `${Math.round(callSpeed(c) ?? 0)} tok/s`],
        [tr('settings.usage.RemoteCallsTable.relatedTurn'), c.turnId ?? '—'],
        [tr('settings.usage.RemoteCallsTable.requestedAt'), new Date(c.createdAt).toLocaleString('zh-CN')],
      ]}
      footer={
        <div className="flex min-w-0 items-center gap-2">
          <span className="selectable min-w-0 truncate font-mono text-label text-fg-faint" title={c.id}>
            {c.id}
          </span>
          <CopyButton text={c.id} iconOnly label={tr('usageCalls.copy')} />
        </div>
      }
    />
  )
}

/** 远端接口还没上线时的占位（真实模式现在走到这里；docs/ui/usage.md §9.4） */
export function RemoteCallsPlaceholder({ onBack }: { onBack: () => void }) {
  useI18n()
  return (
    <div className="flex flex-col items-center rounded-lg border border-dashed border-line px-6 py-14 text-center">
      <span className="flex size-11 items-center justify-center rounded-xl bg-subtle text-fg-muted">
        <CloudOff size={20} strokeWidth={1.5} />
      </span>
      <div className="mt-3 text-ui font-medium text-fg-secondary">
        {tr('settings.usage.RemoteCallsTable.accountRequestDetailsAre')}
      </div>
      <p className="mt-1 max-w-md text-meta text-fg-muted">
        {tr('settings.usage.RemoteCallsTable.eachModelRequestWill')}{' '}
        <code className="rounded-sm bg-subtle px-1 font-mono">pnpm dev:demo</code>
        {tr('settings.usage.RemoteCallsTable.text')}{' '}
      </p>
      <button type="button" onClick={onBack} className="mt-3 text-meta text-accent-fg hover:underline">
        {tr('settings.usage.RemoteCallsTable.backToLocalRecords')}{' '}
      </button>
    </div>
  )
}

/** 未登录时的占位（docs/ui/usage.md §9.4） */
export function RemoteCallsSignInPlaceholder({ onSignIn }: { onSignIn: () => void }) {
  useI18n()
  return (
    <div className="flex flex-col items-center rounded-lg border border-dashed border-line px-6 py-14 text-center">
      <span className="flex size-11 items-center justify-center rounded-xl bg-subtle text-fg-muted">
        <CloudOff size={20} strokeWidth={1.5} />
      </span>
      <div className="mt-3 text-ui font-medium text-fg-secondary">
        {tr('settings.usage.RemoteCallsTable.signInToView')}
      </div>
      <p className="mt-1 max-w-md text-meta text-fg-muted">{tr('settings.usage.RemoteCallsTable.signInToPixel')}</p>
      <button type="button" onClick={onSignIn} className="mt-3 text-meta text-accent-fg hover:underline">
        {tr('settings.usage.RemoteCallsTable.signIn')}{' '}
      </button>
    </div>
  )
}
