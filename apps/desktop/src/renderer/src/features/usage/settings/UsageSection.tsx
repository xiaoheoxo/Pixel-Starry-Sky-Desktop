import { translateMessage } from '../../../i18n/core'
import { useI18n } from '@/i18n/I18nProvider'
import { tr } from '../../../i18n/core'
import { useRef, useState, useEffect } from 'react'
import { scrollInPane } from '@/ui/scrollInPane'
import { ChartColumn, Download, Ellipsis, Trash2, X } from 'lucide-react'
import { Button, IconButton, Popover, PopoverItem, Segmented, type SegmentedOption } from '@/ui'
import { SessionUsagePopover } from '@/features/session/SessionUsage'
import { useAccount } from '@/features/account'
import { PAGE_SIZE, useUsage, useUsageActions, useUsageDaily, type UsageQuery } from '@/features/usage/source'
import {
  remoteCallsAvailable,
  useRemoteCallTiming,
  useRemoteCalls,
  useRemoteDaily,
  useRemoteSummary,
} from '@/features/usage/remote'
import { withCallTiming } from '@/features/usage/remoteSummary'
import { USAGE_METRICS, type UsageMetric } from '@/features/usage/chartGeometry'
import { setChartMetric, useChartPrefs } from '@/features/usage/chartStyle'
import { COST_MISSING, type UsageRecordView } from '@pixelsky/protocol'
import { DIMENSION_LABEL, dimLabel } from '@/features/usage/format'
import type {
  UsageBucket,
  UsageDimension,
  UsageFilter,
  UsageRange,
  UsageRangeId,
  UsageSummary,
} from '@/features/usage/types'
import { CustomRangeButton } from './CustomRange'
import { filterKeys, filterValue } from '../aggregate'
import { SectionTitle } from '../../settings/SettingRow'
import { UsageChart, metricLabel } from './UsageChart'
import { UsageHeatmap } from './UsageHeatmap'
import { Distribution } from './Distribution'
import { KpiCards } from './KpiCards'
import {
  RecordsTable,
  RemoteCallsPlaceholder,
  RemoteCallsSignInPlaceholder,
  RemoteCallsTable,
  AccountRange,
  defaultCallView,
  needsCallRange,
  type CallView,
} from './CallsTable'

const MODE_OPTIONS: Array<SegmentedOption<'local' | 'account'>> = [
  {
    value: 'local',
    get label() {
      return tr('settings.usage.UsageSection.localRecords')
    },
  },
  {
    value: 'account',
    get label() {
      return tr('settings.usage.RemoteCallsTable.accountRequests')
    },
  },
]

const RANGE_OPTIONS: Array<SegmentedOption<UsageRangeId>> = [
  {
    value: 'today',
    get label() {
      return tr('settings.usage.DailyChart.today')
    },
  },
  {
    value: '7d',
    get label() {
      return tr('settings.usage.UsageSection.n7Days')
    },
  },
  {
    value: '30d',
    get label() {
      return tr('settings.usage.UsageSection.n30Days')
    },
  },
  {
    value: '90d',
    get label() {
      return tr('settings.usage.UsageSection.n90Days')
    },
  },
]

/**
 * 设置 › 用量（docs/ui/usage.md §3 + §9）：
 * 「本机记录」是引擎在本机每轮记账；「账号调用」展示平台每次模型请求的账单，旧版接口不可用时显示占位。
 * 最上面一行：左边是所有筛选（记录来源、时间范围、筛选条件），右边是导出和「更多操作」（清空在里面，不和导出并排）。
 * 「图表看什么」只管热力图和趋势图，放在这两张图的上面（MetricRow），不和筛选混在一起。
 */
export function UsageSection({ onOpenSession }: { onOpenSession: (sessionId: string) => void }) {
  const acc = useAccount()
  const [chosenMode, setMode] = useState<'local' | 'account' | null>(null)
  const [ranges, setRanges] = useState<Record<'local' | 'account', UsageRange>>({ local: '7d', account: '7d' })
  // 换号时卸载旧账号的请求、分页和筛选，保留来源和各自的时间范围。
  return (
    <UsageContent
      key={acc.user?.email ?? null}
      acc={acc}
      chosenMode={chosenMode}
      setMode={setMode}
      ranges={ranges}
      setRanges={setRanges}
      onOpenSession={onOpenSession}
    />
  )
}

function UsageContent({
  acc,
  chosenMode,
  setMode,
  ranges,
  setRanges,
  onOpenSession,
}: {
  acc: ReturnType<typeof useAccount>
  chosenMode: 'local' | 'account' | null
  setMode: (mode: 'local' | 'account') => void
  ranges: Record<'local' | 'account', UsageRange>
  setRanges: (ranges: Record<'local' | 'account', UsageRange>) => void
  onOpenSession: (sessionId: string) => void
}) {
  useI18n()
  const [local, setLocal] = useState<UsageQuery>({ range: ranges.local, filter: {} })
  const [account, setAccount] = useState<UsageQuery>({ range: ranges.account, filter: {} })
  const [dim, setDim] = useState<UsageDimension>('model')
  /** 费用明细「按模型分布 ›」滚到分布表 */
  const distRef = useRef<HTMLDivElement>(null)
  const [offset, setOffset] = useState(0)
  const [view, setView] = useState<CallView>(defaultCallView)
  const [localView, setLocalView] = useState<UsageRecordView>(defaultCallView)
  const [detail, setDetail] = useState<'requests' | 'turns'>('requests')
  const [accountOffset, setAccountOffset] = useState(0)
  const [confirmClear, setConfirmClear] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const moreAnchor = useRef<HTMLButtonElement>(null)
  /** 分布表里点开的那个对话；弹层挂在那一行上 */
  const [usageFor, setUsageFor] = useState<{ id: string; title?: string } | null>(null)
  const usageAnchor = useRef<HTMLElement | null>(null)
  const [busy, setBusy] = useState(false)
  /** 导出 / 清空没做成的原因（清空失败时记录还在，不能看起来像清掉了） */
  const [actionError, setActionError] = useState<string | null>(null)
  const { exportCsv, clear } = useUsageActions()
  const signedIn = acc.status === 'signed-in' || (acc.status === 'signing-in' && acc.user !== null)
  const mode = chosenMode ?? (signedIn && remoteCallsAvailable() ? 'account' : 'local')
  const { summary, page, error, loading, models } = useUsage(
    { ...local, detail: mode === 'local' ? detail : undefined },
    offset,
    localView,
  )
  const query = mode === 'local' ? local : account
  const setQuery = mode === 'local' ? setLocal : setAccount
  const { range, filter } = query
  const accountModel = typeof account.filter.model === 'string' ? account.filter.model : undefined
  const accountEnabled = mode === 'account' && signedIn
  const remoteQuery = { range: account.range, model: accountModel ?? null }
  const rm = useRemoteCalls(
    { ...remoteQuery, offset: accountOffset, limit: PAGE_SIZE },
    needsCallRange(view),
    accountEnabled ? acc.user?.email || 'signed-in' : undefined,
  )
  const rs = useRemoteSummary(remoteQuery, accountEnabled)
  const [modelChoices, setModelChoices] = useState<string[]>([])
  useEffect(() => {
    if (rs.status === 'ready' && rs.summary && !accountModel) setModelChoices(rs.summary.groups.model.map(r => r.key))
  }, [rs, accountModel])
  const localDays = useUsageDaily(local.filter, mode === 'local' && typeof range === 'string')
  const accountDays = useRemoteDaily(remoteQuery.model, accountEnabled && typeof range === 'string')
  const timing = useRemoteCallTiming(remoteQuery, accountEnabled)
  const { metric: savedMetric } = useChartPrefs()
  // 账号调用没有按天的速度：看不了这一项时不改保存的选择，切回本机记录还在
  const metric: UsageMetric = mode === 'account' && savedMetric === 'speed' ? 'tokens' : savedMetric
  const metricOptions: Array<SegmentedOption<UsageMetric>> = USAGE_METRICS.filter(
    m => mode === 'local' || m !== 'speed',
  ).map(m => ({ value: m, label: metricLabel(m, mode === 'account') }))

  const metricRow = (
    <div className="-mb-1 flex justify-end">
      <Segmented label={tr('usageColumns.metric')} options={metricOptions} value={metric} onChange={setChartMetric} />
    </div>
  )

  const changeQuery = (next: UsageQuery) => {
    setLocalView(defaultCallView)
    setRanges({ ...ranges, [mode]: next.range })
    setQuery(next)
    setOffset(0)
    setAccountOffset(0)
    setView(defaultCallView)
  }
  const changeRange = (range: UsageRange) => changeQuery({ range, filter })
  const changeFilter = (next: UsageFilter) => {
    setQuery({ range, filter: next })
    setOffset(0)
    setAccountOffset(0)
  }
  const changeMode = (m: 'local' | 'account') => {
    setLocalView(defaultCallView)
    setMode(m)
    setView(defaultCallView)
    setOffset(0)
    setAccountOffset(0)
    setConfirmClear(false)
  }

  const chips = (Object.keys(filter) as UsageDimension[]).flatMap(dim =>
    filterKeys(filter[dim]).map(key => ({ dim, key })),
  )
  function removeFilter(dim: UsageDimension, key: string) {
    const remaining = filterKeys(filter[dim]).filter(value => value !== key)
    changeFilter({ ...filter, [dim]: filterValue(remaining) })
  }
  const empty = mode === 'local' && summary !== null && summary.totals.records === 0
  const detailToolbar = page && (
    <div className="flex flex-wrap items-center justify-between gap-2">
      {page.detail ? (
        <Segmented<'requests' | 'turns'>
          label={tr('usageCalls.detailMode')}
          options={[
            { value: 'requests', label: tr('usageCalls.byRequest') },
            { value: 'turns', label: tr('usageCalls.byTurn') },
          ]}
          value={detail}
          onChange={v => {
            setDetail(v)
            setLocalView(defaultCallView)
            setOffset(0)
          }}
        />
      ) : (
        <span className="text-meta text-fg-muted">{tr('usageCalls.turnsOnly')}</span>
      )}
      {!!page.omitted && (
        <span className="text-meta text-fg-muted">{tr('usageCalls.missingRequests', { p0: page.omitted })}</span>
      )}
    </div>
  )
  const accountEmpty = mode === 'account' && rm.page !== null && rm.page.total === 0

  return (
    <section>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2 [&_h3]:mr-1 [&_h3]:mb-0">
          <SectionTitle>{tr('nav.TopNav.usage')}</SectionTitle>
          <Segmented
            label={tr('settings.usage.UsageSection.recordSource')}
            options={MODE_OPTIONS}
            value={mode}
            onChange={changeMode}
          />
          <Segmented
            label={tr('settings.usage.UsageSection.timeRange')}
            options={RANGE_OPTIONS}
            value={typeof range === 'string' ? range : ('' as UsageRangeId)}
            onChange={changeRange}
          />
          <CustomRangeButton
            key={mode}
            query={query}
            summary={mode === 'local' ? summary : rs.summary}
            accountModels={
              mode === 'account' ? [...modelChoices, ...(rm.page?.calls.map(c => c.model) ?? [])] : undefined
            }
            onChange={changeQuery}
          />
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button
            icon={Download}
            disabled={
              busy ||
              loading ||
              empty ||
              mode !== 'local' ||
              !page ||
              (page.detail === 'requests' && page.omitted === summary?.totals.records)
            }
            onClick={async () => {
              setBusy(true)
              setActionError(null)
              try {
                await exportCsv({ ...query, detail: page?.detail })
              } catch (e) {
                setActionError(tr('settings.usage.UsageSection.exportFailed', { p0: errorText(e) }))
              } finally {
                setBusy(false)
              }
            }}
          >
            {tr('settings.usage.UsageSection.exportCsv')}{' '}
          </Button>
          {confirmClear ? (
            <span className="flex items-center gap-1.5 text-meta text-fg-secondary">
              {tr('settings.usage.UsageSection.clearAllRecords')}{' '}
              <Button variant="ghost" onClick={() => setConfirmClear(false)}>
                {tr('account.AccountMenu.cancel')}{' '}
              </Button>
              <Button
                variant="primary"
                className="bg-danger!"
                onClick={async () => {
                  setConfirmClear(false)
                  setActionError(null)
                  await clear().catch((e: unknown) =>
                    setActionError(tr('settings.usage.UsageSection.clearFailed', { p0: errorText(e) })),
                  )
                }}
              >
                {tr('files.FileTree.clear')}{' '}
              </Button>
            </span>
          ) : (
            <>
              <IconButton
                ref={moreAnchor}
                icon={Ellipsis}
                label={tr('usageColumns.moreActions')}
                aria-haspopup="menu"
                aria-expanded={moreOpen}
                active={moreOpen}
                onClick={() => setMoreOpen(v => !v)}
              />
              <Popover
                open={moreOpen}
                onClose={() => setMoreOpen(false)}
                anchor={moreAnchor}
                align="end"
                layer="dialog"
                role="menu"
              >
                <PopoverItem
                  icon={<Trash2 size={15} strokeWidth={1.5} className="text-fg-muted" />}
                  disabled={(empty && chips.length === 0) || mode !== 'local'}
                  onClick={() => {
                    setMoreOpen(false)
                    setConfirmClear(true)
                  }}
                >
                  {tr('usageColumns.clearRecords')}
                </PopoverItem>
              </Popover>
            </>
          )}
        </div>
        {chips.length > 0 && (
          <div className="flex w-full flex-wrap items-center gap-2">
            {chips.map(({ dim, key }) => (
              <span
                key={dim + ':' + key}
                className="inline-flex h-7 max-w-full items-center gap-1 rounded-full border border-accent-line bg-accent-soft pr-1 pl-2.5 text-meta text-accent-fg"
              >
                {DIMENSION_LABEL[dim]}：
                <span className="max-w-56 truncate" title={dimLabel(dim, key)}>
                  {(dim === 'session' && summary?.groups.session?.find(r => r.key === key)?.title) ||
                    dimLabel(dim, key)}
                </span>
                <button
                  type="button"
                  aria-label={tr('settings.usage.UsageSection.removeFilter', {
                    p0: DIMENSION_LABEL[dim] + ' ' + dimLabel(dim, key),
                  })}
                  onClick={() => removeFilter(dim, key)}
                  className="inline-flex size-5 shrink-0 items-center justify-center rounded-full hover:bg-hover"
                >
                  <X size={12} strokeWidth={2} />
                </button>
              </span>
            ))}
            {chips.length > 1 && (
              <button type="button" onClick={() => changeFilter({})} className="text-meta text-fg-muted hover:text-fg">
                {tr('settings.usage.UsageSection.clearFilters')}{' '}
              </button>
            )}
          </div>
        )}
      </div>

      {actionError && <ErrorLine>{actionError}</ErrorLine>}
      {mode === 'local' && error && (
        <ErrorLine>{tr('settings.usage.UsageSection.loadFailed', { p0: translateMessage(error) })}</ErrorLine>
      )}

      {mode === 'account' ? (
        <AccountModeBody
          rm={rm}
          view={view}
          change={v => {
            setView(v)
            setAccountOffset(0)
          }}
          range={range}
          onRange={changeRange}
          offset={accountOffset}
          models={modelChoices}
          rs={rs}
          metric={metric}
          metricRow={metricRow}
          days={accountDays}
          timing={timing}
          model={accountModel}
          onPickModel={model => changeFilter({ ...filter, model })}
          empty={accountEmpty}
          signedIn={signedIn}
          available={remoteCallsAvailable()}
          onPage={setAccountOffset}
          onSignIn={() => void acc.login()}
          onBack={() => changeMode('local')}
        />
      ) : (
        summary &&
        page &&
        (empty ? (
          <div className="flex flex-col gap-4">
            {page.detail && detailToolbar}
            <EmptyState filtered={chips.length > 0 || typeof range !== 'string'} />
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            <KpiCards
              totals={summary.totals}
              unknownRequests={page.unknownRequests}
              prev={summary.prevTotals}
              buckets={summary.buckets}
              routes={summary.groups.route}
              models={summary.groups.model}
              bucket={summary.bucket}
              onByModel={() => {
                setDim('model')
                distRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
              }}
              // 没有费用的记录：只看这些，分布表按原因分开（GitHub #22）；旧版远端电脑没有这个维度，不能点
              onShowMissing={
                summary.groups.cost
                  ? () => {
                      if (filter.cost === undefined) changeFilter({ ...filter, cost: COST_MISSING })
                      setDim('cost')
                    }
                  : undefined
              }
            />
            {metricRow}
            <DailyUsage days={localDays} range={range} summary={summary} metric={metric} />
            <Panel>
              <UsageChart buckets={summary.buckets} bucket={summary.bucket} metric={metric} />
            </Panel>
            <Panel ref={distRef}>
              <Distribution
                dim={dim}
                onDim={setDim}
                rows={summary.groups[dim] ?? []}
                activeKey={filter[dim]}
                onPick={key => changeFilter({ ...filter, [dim]: key })}
                onSessionUsage={(row, anchor) => {
                  usageAnchor.current = anchor
                  setUsageFor({ id: row.sessionId ?? row.key, title: row.title ?? undefined })
                }}
              />
              {usageFor && (
                <SessionUsagePopover
                  sessionId={usageFor.id}
                  title={usageFor.title}
                  open
                  onClose={() => setUsageFor(null)}
                  anchor={usageAnchor}
                  side="bottom"
                  layer="dialog"
                  onFilter={() => changeFilter({ ...filter, session: usageFor.id })}
                />
              )}
            </Panel>
            {detailToolbar}
            <div className="account-usage" data-usage-details="">
              <RecordsTable
                key={page.detail}
                page={page}
                pageSize={PAGE_SIZE}
                onPage={setOffset}
                onOpenSession={onOpenSession}
                loading={loading}
                view={localView}
                change={v => {
                  setLocalView(v)
                  setOffset(0)
                }}
                models={models}
                model={filter.model}
                onPickModel={model => changeFilter({ ...filter, model })}
              />
            </div>
            <p className="text-meta text-fg-faint">{tr('settings.usage.UsageSection.recordsStayOnThis')} </p>
          </div>
        ))
      )}
    </section>
  )
}

function AccountModeBody({
  view,
  change,
  range,
  onRange,
  offset,
  models,
  rm,
  rs,
  metric,
  metricRow,
  days,
  timing,
  model,
  onPickModel,
  empty,
  signedIn,
  available,
  onPage,
  onSignIn,
  onBack,
}: {
  view: CallView
  change: (v: CallView) => void
  range: UsageRange
  onRange: (v: UsageRange) => void
  offset: number
  models: string[]
  rm: ReturnType<typeof useRemoteCalls>
  rs: ReturnType<typeof useRemoteSummary>
  metric: UsageMetric
  /** 「图表看什么」那一行，放在热力图上面 */
  metricRow: React.ReactNode
  days: UsageBucket[] | null
  timing: ReturnType<typeof useRemoteCallTiming>
  model: string | undefined
  onPickModel: (model?: string | string[]) => void
  empty: boolean
  signedIn: boolean
  available: boolean
  onPage: (n: number) => void
  onSignIn: () => void
  onBack: () => void
}) {
  useI18n()
  const details = useRef<HTMLDivElement>(null)
  const located = useRef(false)
  useEffect(() => {
    if (located.current || !details.current || rs.status === 'loading' || rm.status !== 'ready') return
    const frame = requestAnimationFrame(() => {
      if (!details.current) return
      located.current = true
      scrollInPane(details.current, 'start')
    })
    return () => cancelAnimationFrame(frame)
  }, [rs.status, rm.status, empty])
  if (!signedIn) return <RemoteCallsSignInPlaceholder onSignIn={onSignIn} />
  if (!available) return <RemoteCallsPlaceholder onBack={onBack} />
  // 出错时 page 也是 null：先判断出错，再判断读取中
  if (rm.status === 'error')
    return (
      <ErrorLine>
        {translateMessage(rm.error)}{' '}
        {needsCallRange(view) && (
          <button className="text-accent-fg" onClick={() => change(defaultCallView)}>
            {tr('usageCalls.stop')}
          </button>
        )}
      </ErrorLine>
    )
  if (rm.status === 'loading' || rm.page === null) {
    return (
      <div className="overflow-hidden rounded-xl bg-surface p-5 text-meta text-fg-muted tabular-nums shadow-sm">
        {tr('settings.usage.UsageSection.loadingAccountRequests')}
        {needsCallRange(view) && (
          <button className="ml-3 text-accent-fg" onClick={() => change(defaultCallView)}>
            {tr('usageCalls.stop')}
          </button>
        )}
      </div>
    )
  }
  if (empty) {
    return <EmptyState filtered={model !== undefined || typeof range !== 'string'} />
  }
  // 和本机记录同样的卡片、图表、分布表；合计读不到时只显示明细
  const summary = rs.summary && timing ? withCallTiming(rs.summary, timing) : rs.summary
  return (
    <div className="flex flex-col gap-4">
      {summary ? (
        <>
          <KpiCards
            totals={summary.totals}
            prev={summary.prevTotals}
            buckets={summary.buckets}
            account={{ models: summary.groups.model.length }}
            models={summary.groups.model}
            bucket={summary.bucket}
          />
          {metricRow}
          <DailyUsage days={days} range={range} summary={summary} metric={metric} account />
          <Panel>
            <UsageChart buckets={summary.buckets} bucket={summary.bucket} metric={metric} account />
          </Panel>
        </>
      ) : (
        rs.status === 'unavailable' && (
          <p className="text-meta text-fg-muted">{tr('settings.usage.UsageSection.accountTotalsUnavailable')}</p>
        )
      )}
      <div className="account-usage" ref={details} data-usage-details="">
        {summary && (
          <Distribution
            account
            dim="model"
            onDim={() => {}}
            rows={summary.groups.model}
            activeKey={model}
            rangeSelector={<AccountRange range={range} onChange={onRange} />}
            onPick={key => onPickModel(key === model ? undefined : key)}
          />
        )}
        <RemoteCallsTable
          page={rm.page}
          pageSize={PAGE_SIZE}
          onPage={onPage}
          offset={offset}
          view={view}
          change={change}
          loading={rm.loading}
          models={models}
          model={model}
          onPickModel={onPickModel}
        />
      </div>
      <p className="text-meta text-fg-faint">{tr('settings.usage.UsageSection.accountRecordsNote')}</p>
    </div>
  )
}

/** 快捷范围保留全年概览。自定义时直接用已筛选的每日合计，单日看小时趋势。 */
function DailyUsage({
  days,
  range,
  summary,
  metric,
  account,
}: {
  days: UsageBucket[] | null
  range: UsageRange
  summary: UsageSummary
  metric: UsageMetric
  account?: boolean
}) {
  const custom = typeof range !== 'string'
  const data = custom ? (summary.bucket === 'day' ? summary.buckets : null) : days
  if (!data?.length) return null
  return (
    <Panel>
      <UsageHeatmap days={data} custom={custom} metric={metric} account={account} />
    </Panel>
  )
}

const errorText = (e: unknown): string => translateMessage((e as Error)?.message ?? String(e))

function ErrorLine({ children }: { children: React.ReactNode }) {
  return <p className="mb-4 rounded-xl bg-surface px-4 py-2.5 text-meta text-danger shadow-sm">{children}</p>
}

function Panel({ children, ref }: { children: React.ReactNode; ref?: React.Ref<HTMLDivElement> }) {
  useI18n()
  return (
    <div ref={ref} className="scroll-mt-4 overflow-hidden rounded-xl bg-surface p-5 shadow-sm">
      {children}
    </div>
  )
}

function EmptyState({ filtered }: { filtered: boolean }) {
  useI18n()
  return (
    <div className="flex flex-col items-center rounded-lg border border-dashed border-line px-6 py-14 text-center">
      <span className="flex size-11 items-center justify-center rounded-xl bg-subtle text-fg-muted">
        <ChartColumn size={20} strokeWidth={1.5} />
      </span>
      <div className="mt-3 text-ui font-medium text-fg-secondary">
        {filtered
          ? tr('settings.usage.UsageSection.noRecordsMatchThese')
          : tr('settings.usage.UsageSection.noUsageRecordsYet')}
      </div>
      <p className="mt-1 max-w-sm text-meta text-fg-muted">
        {filtered
          ? tr('settings.usage.UsageSection.chooseAnotherTimeRange')
          : tr('settings.usage.UsageSection.afterStartingConversationEach')}
      </p>
    </div>
  )
}
