// 用量与调用记录（docs/ui/usage.md §2、§6）：记录的类型 + 汇总 / 分页 / CSV 的纯函数。
// 引擎层（UsageStore）和界面（演示模式）共用，同一份规则。

export type UsageRoute = 'cli' | 'pixelsky' | 'api-key' | 'unknown'
export type UsageOutcome = 'completed' | 'interrupted' | 'failed' | 'rate_limited' | 'unknown'

/** 只接受最终 HTTP 响应。WebSocket 建连的 101 不是每次模型请求的结果。 */
export function usageHttpStatus(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 200 && value <= 599 ? value : undefined
}

/** 同一订阅账号、同一周期的两次已用百分比。只记录有变化的主窗口。 */
export interface QuotaChange {
  durationMins: number
  resetsAt: number
  from: number
  to: number
}

/** 路由页的内存快照。输出量和速度曲线按轮次隔离。 */
export interface RouteProgress {
  turnId: string
  phase: 'waiting' | 'generating' | 'tool' | 'retrying' | 'reported'
  output: number | null
  estimated: boolean
  /** 本轮已计时请求的总输出量除以总生成秒数，等待和工具执行期间保留。 */
  turnSpeed?: number | null
  /** 还没有可用的实测均速时，按本轮各段文字流的首末增量估算。 */
  estimatedTurnSpeed?: number | null
  /** 当前请求的速度，等待或执行工具时为空。 */
  speed: number | null
  /** 本轮最近的主请求输出速度样本，等待和工具执行期间保留，不补零。 */
  samples: number[]
  quotaChanges?: QuotaChange[]
  /** 并发使用同一账号时，只能展示账号整体变化。 */
  sharedQuota?: boolean
}

/** 单次请求的实际用量。at 为观测时间，四种 token 互不包含。 */
export interface UsageCall {
  at: number
  input: number
  cacheRead: number
  cacheWrite: number
  output: number
  costUsd?: number
  billing?: import('./billing').BillingSource
  genMs?: number
  durationMs?: number
  firstTokenMs?: number
  outcome?: UsageOutcome
  /** 只保存实际的响应码。 */
  httpStatus?: number
}

/** 落盘按轮次和模型汇总。请求明细由 calls 展开，不再计入汇总。 */
export interface UsageRecord {
  costSource?: import('./billing').CostSource
  billing?: import('./billing').BillingSource
  v: 1
  /** 会话ID:轮次ID:模型，唯一 */
  id: string
  sessionId: string
  turnId: string
  startedAt: number
  endedAt: number
  /** 这一轮总耗时（毫秒） */
  durationMs: number
  /** 记录时的会话标题 */
  sessionTitle: string
  project: string | null
  engine: string
  model: string
  route: UsageRoute
  requests?: number
  calls?: UsageCall[]
  /** 仅明细查询返回，按该轮该模型从 1 编号。 */
  requestIndex?: number
  /** 仅按请求展开时返回，和所属轮次的结果独立。 */
  httpStatus?: number
  /** 仅请求明细返回，所属轮次可能在本次响应结束后才中断或失败。 */
  turnOutcome?: UsageOutcome
  input: number
  cacheRead: number
  cacheWrite: number
  output: number
  /** 引擎报告的费用（美元）；不报告时为 null */
  costUsd: number | null
  /**
   * 旧的云端记录没有请求 ID 对不上实扣，事后按时间对账号调用补录（docs/ui/usage.md §11.2）：
   * 'time' = 按时间对上，金额是实扣；'none' = 对过但没对上，不再重试
   */
  costMatch?: 'time' | 'none'
  outcome: UsageOutcome
  /** 量到的输出时间（毫秒）和这段时间的输出量；旧记录和量不准的引擎没有（docs/ui/usage-learn.md §1.1） */
  genMs?: number
  genOutput?: number
  /** 这一轮从开始到第一次收到内容（毫秒） */
  firstTokenMs?: number
  /**
   * 用的哪个账号：自己的订阅是邮箱或备注，平台是调用时的账号（旧记录只有 USAGE_ACCOUNT_PIXELSKY），
   * 自定义接口是接口名字；旧记录没有（归「未知」）
   */
  account?: string
  quotaChanges?: QuotaChange[]
  /** 档位：推理强度（没选为 default），开了 Fast 加 +fast；旧记录没有 */
  tier?: string
  /** 经本机网关时上游实际返回的模型和 model 不一样时才有（服务方换了模型，§3） */
  actualModel?: string
}

/** 没有记下具体账号的平台线路（界面显示「像素星空」） */
export const USAGE_ACCOUNT_PIXELSKY = '@pixelsky'

/** 档位的值：强度 + 是否 Fast */
export function usageTier(effort: string | null | undefined, fast: boolean | undefined): string {
  return `${effort || 'default'}${fast ? '+fast' : ''}`
}

export type UsageRangeId = 'today' | '7d' | '30d' | '90d'
/** 自定义日期：开始、结束那天（本地时间里那天的任意时刻，毫秒），两头都包含 */
export interface UsageCustomRange {
  from: number
  to: number
  /** 本机指定了时分时，按这两个时间戳筛选，含两端。省略时仍按整天。 */
  exact?: true
}
export type UsageRange = UsageRangeId | UsageCustomRange
/** 自定义日期最多跨多少天 */
export const USAGE_CUSTOM_MAX_DAYS = 366
export type UsageDimension = 'model' | 'project' | 'engine' | 'route' | 'cost' | 'session' | 'account' | 'tier'

/** 本机自定义筛选支持多选的维度，按表单顺序排列。 */
export const USAGE_MULTI_DIMENSIONS = [
  'route',
  'engine',
  'model',
  'account',
] as const satisfies readonly UsageDimension[]

/** 同一维度内任一值匹配即可，维度之间同时满足。单选仍传字符串，空数组和未指定均不限制。 */
export type UsageFilter = {
  [D in UsageDimension]?: D extends (typeof USAGE_MULTI_DIMENSIONS)[number] ? string | string[] : string
}

/**
 * 费用情况（docs/ui/usage.md §12，GitHub #22）：没有费用的记录为什么没有。
 * 不写盘，读取时从 route / costSource / costMatch / token 推出来，旧记录也能归类。
 * - known：有费用
 * - pending：平台线路等结算（补录对过没对上的不算，见 platform）
 * - empty：没用到 token（一开始就中断或出错）；平台线路不算这个（平台可能照样扣了费），归 platform
 * - platform：平台线路在账单里没对上（重试完没查到、旧记录还没补录、补录没对上）；不拿估算代替（D052）
 * - no-price：自定义 API 的模型对不上官方价格，也没选计价参照
 * - engine：引擎没报费用（例如 Codex）
 */
export type CostState = 'known' | 'pending' | 'empty' | 'platform' | 'no-price' | 'engine'
export const COST_STATES: readonly CostState[] = ['known', 'pending', 'empty', 'platform', 'no-price', 'engine']
/** 费用情况筛选里「所有没有费用的记录」 */
export const COST_MISSING = 'missing'

export function costState(r: UsageRecord): CostState {
  if (r.costUsd !== null) return 'known'
  if (r.route === 'pixelsky' && r.costSource === 'pending' && r.costMatch !== 'none') return 'pending'
  if (r.route === 'pixelsky') return 'platform'
  if (totalTokens(r) === 0) return 'empty'
  if (r.route === 'api-key') return 'no-price'
  return 'engine'
}

export interface UsageTotals {
  /** Known charges supplied by the platform, without estimation. */
  costActual?: number
  input: number
  cacheRead: number
  cacheWrite: number
  output: number
  /** 有费用的记录的费用合计 */
  costUsd: number
  /** 有费用的记录条数（小于 records 时，费用合计是下限，显示「≥」） */
  costKnown: number
  records: number
  /** 轮次数（同一轮的多个模型算一轮） */
  turns: number
  requests: number
  /** 失败的记录条数；旧版远端和账号调用没有这个字段（不是 0） */
  failed?: number
  /** 有输出时间的部分：合计算速度用，旧记录不算进来 */
  genMs?: number
  genOutput?: number
  /** 有首字的条数和首字合计，算平均用 */
  firstTokenMs?: number
  firstTokens?: number
}

export interface UsageBucket extends UsageTotals {
  /** 这一格的开始时间（毫秒） */
  start: number
}

export interface UsageGroupRow extends UsageTotals {
  /** 按会话时是原始会话 ID（筛选用，远端机器上没有机器前缀） */
  key: string
  /** 按会话（docs/ui/usage.md §13）：会话 ID。字段名叫 sessionId，远端响应经 identity.ts 自动加机器前缀，打开会话用它 */
  sessionId?: string
  /** 按会话：最近一条记录里的标题和项目（记录时的快照） */
  title?: string
  project?: string | null
  /** 按会话：「其余 N 个会话」汇总行，N 在这里；不能点 */
  others?: number
}

/** 按会话最多列出的行数，其余合成一行（§13） */
export const SESSION_ROWS_MAX = 50
export const SESSION_OTHERS_KEY = '__others__'

export interface UsageSummary {
  totals: UsageTotals
  /** 上一个同样长度的时间段，用于 ▲ / ▼ 比较 */
  prevTotals: UsageTotals
  /** 「今天」按小时，其余按天 */
  bucket: 'hour' | 'day'
  buckets: UsageBucket[]
  groups: Record<UsageDimension, UsageGroupRow[]>
}

export interface UsagePage {
  records: UsageRecord[]
  total: number
  offset: number
  detail?: 'requests' | 'turns'
  /** 没有可靠逐次数据的轮次模型记录数。 */
  omitted?: number
  /** 明细和汇总在同一次查询中生成，使用同一份已核对的请求用量。 */
  summary?: UsageSummary
  unknownRequests?: boolean
}

export interface UsageRecordView {
  status: UsageOutcome | 'all'
  sort: keyof typeof recordValues
  dir: 1 | -1
}

export interface UsagePaging {
  offset: number
  limit: number
  view?: UsageRecordView
}

const DAY = 24 * 60 * 60 * 1000
const HOUR = 60 * 60 * 1000

export interface TimeWindow {
  from: number
  to: number
  prevFrom: number
  bucket: 'hour' | 'day'
}

function startOfDay(t: number): number {
  const d = new Date(t)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

/** 自定义日期有几天（两头都算） */
export function customDays(r: UsageCustomRange): number {
  return Math.round((startOfDay(r.to) - startOfDay(r.from)) / DAY) + 1
}

/**
 * 时间范围：「今天」从本地零点到现在；N 天包含今天。
 * 自定义：开始那天零点到结束那天 24 点（不超过现在）；一天按小时，多天按天；比较的是紧挨着的前一段同样天数
 */
export function rangeWindow(range: UsageRange, now: number): TimeWindow {
  if (typeof range === 'object') {
    const days = customDays(range)
    if (range.exact) {
      const { from } = range
      const to = Math.min(range.to, Math.max(now, from))
      return { from, to, prevFrom: from - (to - from + 1), bucket: days === 1 ? 'hour' : 'day' }
    }
    const from = startOfDay(range.from)
    const end = startOfDay(startOfDay(range.to) + DAY + HOUR) - 1
    const prevFrom = startOfDay(from - days * DAY + HOUR)
    return { from, to: Math.min(end, Math.max(now, from)), prevFrom, bucket: days === 1 ? 'hour' : 'day' }
  }
  const today = startOfDay(now)
  if (range === 'today') return { from: today, to: now, prevFrom: today - DAY, bucket: 'hour' }
  const days = range === '7d' ? 7 : range === '30d' ? 30 : 90
  const from = startOfDay(today - (days - 1) * DAY + HOUR) // +1 小时：避开夏令时边界
  return { from, to: now, prevFrom: from - days * DAY, bucket: 'day' }
}

export function emptyTotals(): UsageTotals {
  return {
    input: 0,
    cacheRead: 0,
    cacheWrite: 0,
    output: 0,
    costUsd: 0,
    costKnown: 0,
    records: 0,
    turns: 0,
    requests: 0,
    failed: 0,
  }
}

const OPTIONAL_SUMS = ['costActual', 'failed', 'genMs', 'genOutput', 'firstTokenMs', 'firstTokens'] as const

/** 把 s 加进 t；可选字段两边都没有时还是没有 */
export function mergeTotals(t: UsageTotals, s: UsageTotals): void {
  t.input += s.input
  t.cacheRead += s.cacheRead
  t.cacheWrite += s.cacheWrite
  t.output += s.output
  t.costUsd += s.costUsd
  t.costKnown += s.costKnown
  t.records += s.records
  t.turns += s.turns
  t.requests += s.requests
  for (const k of OPTIONAL_SUMS) if (s[k] !== undefined) t[k] = (t[k] ?? 0) + s[k]
}

/** 单条输出少于这么多 token 时不算速度：太短算出来不准 */
export const SPEED_MIN_OUTPUT = 100
/** 生成时间短过这个不算：整段缓冲后一次到的响应，算出来的速度没有意义 */
export const SPEED_MIN_GEN_MS = 200

/** 每秒输出多少 token；没有量到时为 null */
export function outputSpeed(t: { genMs?: number; genOutput?: number }): number | null {
  if (!t.genMs || !t.genOutput || t.genOutput < SPEED_MIN_OUTPUT) return null
  return (t.genOutput / t.genMs) * 1000
}

/** 平均首字（毫秒）；没有时为 null */
export function averageFirstToken(t: Pick<UsageTotals, 'firstTokenMs' | 'firstTokens'>): number | null {
  return t.firstTokens ? (t.firstTokenMs ?? 0) / t.firstTokens : null
}

/** 成功率：中断的不算失败；旧版远端没有 failed 时为 null */
export function successRate(t: Pick<UsageTotals, 'failed' | 'records'>): number | null {
  return t.failed === undefined || t.records === 0 ? null : 1 - t.failed / t.records
}

function add(t: UsageTotals, r: UsageRecord, turns: Set<string>): void {
  t.input += r.input
  t.cacheRead += r.cacheRead
  t.cacheWrite += r.cacheWrite
  t.output += r.output
  t.requests += r.requests ?? 0
  t.records += 1
  if (r.outcome === 'unknown') t.failed = undefined
  else if ((r.outcome === 'failed' || r.outcome === 'rate_limited') && t.failed !== undefined) t.failed++
  if (r.genMs && r.genOutput) {
    t.genMs = (t.genMs ?? 0) + r.genMs
    t.genOutput = (t.genOutput ?? 0) + r.genOutput
  }
  if (r.firstTokenMs !== undefined) {
    t.firstTokenMs = (t.firstTokenMs ?? 0) + r.firstTokenMs
    t.firstTokens = (t.firstTokens ?? 0) + 1
  }
  if (r.costUsd !== null) {
    t.costUsd += r.costUsd
    t.costKnown += 1
    if (r.costSource === 'platform') t.costActual = (t.costActual ?? 0) + 1
  }
  const key = `${r.sessionId}:${r.turnId}`
  if (!turns.has(key)) {
    turns.add(key)
    t.turns += 1
  }
}

function usageMatcher(filter: UsageFilter) {
  const conditions = new Map<UsageDimension, string | Set<string>>()
  for (const dim of Object.keys(filter) as UsageDimension[]) {
    const value = filter[dim]
    if (Array.isArray(value)) {
      if (value.length) conditions.set(dim, new Set(value))
    } else if (value !== undefined) conditions.set(dim, value)
  }
  return (r: UsageRecord): boolean => {
    for (const [dim, value] of conditions) {
      if (dim === 'cost' && value === COST_MISSING) {
        if (r.costUsd !== null) return false
        continue
      }
      const key = dimValue(r, dim)
      if (typeof value === 'string' ? key !== value : !value.has(key)) return false
    }
    return true
  }
}

/** 记录在某个维度上的值；项目为空时归为「未归属项目」 */
export function dimValue(r: UsageRecord, dim: UsageDimension): string {
  if (dim === 'project') return r.project ?? ''
  if (dim === 'cost') return costState(r)
  if (dim === 'session') return r.sessionId
  // 旧记录没有账号、档位：空串，界面显示「未知」
  if (dim === 'account') return r.account ?? ''
  if (dim === 'tier') return r.tier ?? ''
  return r[dim]
}

/** 全部输入包含缓存读和缓存写 */
export function inputTokens(t: Pick<UsageTotals, 'input' | 'cacheRead' | 'cacheWrite'>): number {
  return t.input + t.cacheRead + t.cacheWrite
}

export function totalTokens(t: Pick<UsageTotals, 'input' | 'cacheRead' | 'cacheWrite' | 'output'>): number {
  return inputTokens(t) + t.output
}

/** 缓存命中率 = 缓存读 / 全部输入；没有输入时为 null */
export function cacheHitRate(t: Pick<UsageTotals, 'input' | 'cacheRead' | 'cacheWrite'>): number | null {
  const all = inputTokens(t)
  return all > 0 ? t.cacheRead / all : null
}

export function summarize(records: UsageRecord[], range: UsageRange, filter: UsageFilter, now: number): UsageSummary {
  const w = rangeWindow(range, now)
  const totals = emptyTotals()
  const prevTotals = emptyTotals()
  const turns = new Set<string>()
  const prevTurns = new Set<string>()

  // 时间格：没有数据的格子也要有（柱状图补 0）
  // 首尾可以是不完整的小时或日期，横轴仍按本地整点、零点对齐。
  const midnight = startOfDay(w.from)
  const first = w.bucket === 'hour' ? w.from - ((w.from - midnight) % HOUR) : midnight
  const buckets: UsageBucket[] = []
  const bucketTurns: Array<Set<string>> = []
  for (let t = first; t <= w.to; t = w.bucket === 'hour' ? t + HOUR : startOfDay(t + DAY + HOUR)) {
    buckets.push({ ...emptyTotals(), start: t })
    bucketTurns.push(new Set())
  }

  const groupMaps: Record<UsageDimension, Map<string, { row: UsageGroupRow; turns: Set<string> }>> = {
    model: new Map(),
    project: new Map(),
    engine: new Map(),
    route: new Map(),
    cost: new Map(),
    session: new Map(),
    account: new Map(),
    tier: new Map(),
  }
  const sessionLatest = new Map<string, number>()

  const matches = usageMatcher(filter)
  for (const r of records) {
    if (!matches(r)) continue
    if (r.endedAt >= w.prevFrom && r.endedAt < w.from) add(prevTotals, r, prevTurns)
    if (r.endedAt < w.from || r.endedAt > w.to) continue
    add(totals, r, turns)
    // 找到所在的格子（按天时用本地日期，跨夏令时也正确）
    const i =
      w.bucket === 'hour' ? Math.floor((r.endedAt - first) / HOUR) : Math.round((startOfDay(r.endedAt) - first) / DAY)
    if (i >= 0 && i < buckets.length) add(buckets[i], r, bucketTurns[i])
    for (const dim of Object.keys(groupMaps) as UsageDimension[]) {
      const key = dimValue(r, dim)
      let g = groupMaps[dim].get(key)
      if (!g) {
        g = { row: { ...emptyTotals(), key }, turns: new Set() }
        groupMaps[dim].set(key, g)
      }
      add(g.row, r, g.turns)
      if (dim === 'session' && r.endedAt >= (sessionLatest.get(key) ?? 0)) {
        sessionLatest.set(key, r.endedAt)
        Object.assign(g.row, { sessionId: r.sessionId, title: r.sessionTitle, project: r.project })
      }
    }
  }

  const sortRows = (m: Map<string, { row: UsageGroupRow }>) =>
    [...m.values()].map(g => g.row).sort((a, b) => totalTokens(b) - totalTokens(a))

  return {
    totals,
    prevTotals,
    bucket: w.bucket,
    buckets,
    groups: {
      model: sortRows(groupMaps.model),
      project: sortRows(groupMaps.project),
      engine: sortRows(groupMaps.engine),
      route: sortRows(groupMaps.route),
      cost: sortRows(groupMaps.cost),
      session: sessionRows(groupMaps.session),
      account: sortRows(groupMaps.account),
      tier: sortRows(groupMaps.tier),
    },
  }
}

/** 按会话：费用从高到低（没费用的按 token），只留前 SESSION_ROWS_MAX 个，其余合成一行（§13） */
function sessionRows(m: Map<string, { row: UsageGroupRow }>): UsageGroupRow[] {
  const all = [...m.values()].map(g => g.row).sort((a, b) => b.costUsd - a.costUsd || totalTokens(b) - totalTokens(a))
  if (all.length <= SESSION_ROWS_MAX) return all
  const rest = all.slice(SESSION_ROWS_MAX)
  const others: UsageGroupRow = { ...emptyTotals(), key: SESSION_OTHERS_KEY, others: rest.length }
  for (const r of rest) mergeTotals(others, r)
  return [...all.slice(0, SESSION_ROWS_MAX), others]
}

/** 热力图的周数：今天所在的一周算最后一列 */
export const HEATMAP_WEEKS = 53

/** 热力图第一天：52 周前那一周的周一（周一开头，和界面一列 7 格对齐） */
export function heatmapStart(now: number): number {
  const today = startOfDay(now)
  const weekday = (new Date(today).getDay() + 6) % 7
  return startOfDay(today - (52 * 7 + weekday) * DAY + HOUR)
}

/** 按本地日期合计；只有有记录的日子。同一轮跨模型算一轮 */
export function groupByDay(records: UsageRecord[], filter: UsageFilter): UsageBucket[] {
  const days = new Map<number, { bucket: UsageBucket; turns: Set<string> }>()
  const matches = usageMatcher(filter)
  for (const r of records) {
    if (!matches(r)) continue
    const start = startOfDay(r.endedAt)
    let d = days.get(start)
    if (!d) days.set(start, (d = { bucket: { ...emptyTotals(), start }, turns: new Set() }))
    add(d.bucket, r, d.turns)
  }
  return [...days.values()].map(d => d.bucket)
}

/** 热力图的每一天（第一天到今天，没记录的补 0）；parts 可以来自多个文件或云端，同一天的合起来 */
export function heatmapDays(parts: UsageBucket[], now: number): UsageBucket[] {
  const out: UsageBucket[] = []
  const index = new Map<number, number>()
  for (let t = heatmapStart(now); t <= now; t = startOfDay(t + DAY + HOUR)) {
    index.set(t, out.length)
    out.push({ ...emptyTotals(), start: t })
  }
  for (const p of parts) {
    const i = index.get(startOfDay(p.start))
    if (i !== undefined) mergeTotals(out[i], p)
  }
  return out
}

/** 明细缺少独立结果时，仅展示和筛选借用所属轮次的文字，不改写请求统计或生成 HTTP 码。 */
export function displayedUsageOutcome(r: UsageRecord): UsageOutcome {
  return r.requestIndex && r.outcome === 'unknown' && r.turnOutcome ? r.turnOutcome : r.outcome
}

const recordValues = {
  time: r => r.endedAt,
  agent: r => r.engine,
  requested: r => r.model,
  provider: r => [r.route, r.account].join(' '),
  actual: r => r.actualModel,
  total: inputTokens,
  output: r => r.output,
  hit: cacheHitRate,
  costUsd: r => r.costUsd,
  firstTokenMs: r => r.firstTokenMs,
  durationMs: r => (r.requestIndex && !r.durationMs ? null : r.durationMs),
  speed: outputSpeed,
  status: r => (r.requestIndex ? usageHttpStatus(r.httpStatus) : r.outcome),
} satisfies Record<string, (r: UsageRecord) => number | string | null | undefined>

export function isUsageRecordView(value: unknown): value is UsageRecordView {
  if (!value || typeof value !== 'object') return false
  const { sort, dir, status } = value as Partial<UsageRecordView>
  return (
    typeof sort === 'string' &&
    Object.hasOwn(recordValues, sort) &&
    (dir === 1 || dir === -1) &&
    (status === 'all' || (typeof status === 'string' && Object.hasOwn(OUTCOME_TEXT, status)))
  )
}

/** 本机记录和平台账单都按原始值排序，缺失值在两个方向上均置底。 */
export function sortUsageRows<T>(
  rows: T[],
  value: (row: T) => string | number | null | undefined,
  dir: 1 | -1,
  locale?: string,
): T[] {
  return rows
    .map(row => ({ row, key: value(row) }))
    .sort(({ key: a }, { key: b }) => {
      if (a == null || b == null) return a == null && b == null ? 0 : a == null ? 1 : -1
      return dir * (typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b), locale))
    })
    .map(item => item.row)
}

/** 先筛选和排序再分页。明细的状态筛选独立于汇总和导出。 */
export function listRecords(
  records: UsageRecord[],
  range: UsageRange,
  filter: UsageFilter,
  now: number,
  offset: number,
  limit: number,
  view?: UsageRecordView,
): UsagePage {
  const w = rangeWindow(range, now)
  const matches = usageMatcher(filter)
  const filtered = records.filter(
    r =>
      r.endedAt >= w.from &&
      r.endedAt <= w.to &&
      matches(r) &&
      (!view || view.status === 'all' || displayedUsageOutcome(r) === view.status),
  )
  const all =
    !view || view.sort === 'time'
      ? filtered.sort((a, b) => (view?.dir ?? -1) * (a.endedAt - b.endedAt))
      : sortUsageRows(filtered, recordValues[view.sort], view.dir)
  return { records: all.slice(offset, offset + limit), total: all.length, offset }
}

const OUTCOME_TEXT: Record<UsageRecord['outcome'], string> = {
  completed: '完成',
  interrupted: '已中断',
  failed: '失败',
  rate_limited: '限流',
  unknown: '未知',
}

/** CSV（UTF-8 带 BOM，Excel 直接打开不乱码） */
export function toCsv(records: UsageRecord[]): string {
  const requests = records.some(r => r.requestIndex)
  const head = [
    '时间',
    '会话',
    '项目',
    '引擎',
    '模型',
    '线路',
    '请求次数',
    '输入',
    '缓存读',
    '缓存写',
    '输出',
    '费用(USD)',
    '耗时(秒)',
    '结果',
    // 新加的列放最后，按列号读旧导出的表格不受影响
    '实际模型',
    '账号',
    '档位',
    ...(requests ? ['HTTP 状态码'] : []),
  ]
  const esc = (v: string | number) => {
    const s = String(v)
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  const pad = (n: number) => String(n).padStart(2, '0')
  const time = (t: number) => {
    const d = new Date(t)
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  }
  const rows = records.map(r =>
    [
      time(r.endedAt),
      r.sessionTitle,
      r.project ?? '',
      r.engine,
      r.model,
      r.route,
      r.requests ?? '',
      r.input,
      r.cacheRead,
      r.cacheWrite,
      r.output,
      r.costUsd === null ? '' : r.costUsd.toFixed(r.costSource === 'platform' ? 6 : 4),
      r.requestIndex && !r.durationMs ? '' : (r.durationMs / 1000).toFixed(1),
      OUTCOME_TEXT[displayedUsageOutcome(r)],
      r.actualModel ?? '',
      r.account === USAGE_ACCOUNT_PIXELSKY ? '像素星空' : (r.account ?? ''),
      r.tier ?? '',
      ...(requests ? [usageHttpStatus(r.httpStatus) ?? ''] : []),
    ]
      .map(esc)
      .join(','),
  )
  return '﻿' + [head.join(','), ...rows].join('\r\n') + '\r\n'
}
