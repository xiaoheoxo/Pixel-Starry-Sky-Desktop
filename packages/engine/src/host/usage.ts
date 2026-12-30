// 用量与调用记录、平台扣费结算（docs/ui/usage.md §6.2）
import type {
  Item,
  PlatformCharge,
  PlatformRequest,
  PlatformSettlement,
  SessionRecord,
  TurnOutcome,
  TurnUsage,
  UsagePage,
  UsagePaging,
  UsageRecord,
  UsageBucket,
  UsageSummary,
} from '@pixelsky/protocol'
import { randomUUID } from 'node:crypto'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  CHAT_PROJECT_ID,
  USAGE_ACCOUNT_PIXELSKY,
  estimateCost,
  officialPrice,
  usageHttpStatus,
  usageTier,
} from '@pixelsky/protocol'
import { settleUsage } from '../billing'
import { fastFactor, gatewayCalls } from '../turn-usage'
import { usageOfModel } from '../genTimer'
import { codexUsageCalls } from '../codex/runs'
import { backfillRows, clockOffset, matchCalls, type BackfillTurn } from '../backfill'
import type { UsageQuery } from '../usage'
import type { HostContext } from './context'

export { fastFactor }

const DAY = 24 * 60 * 60 * 1000
/** 一轮之外发的平台请求先记在这个键下（按账号分开：结算按账号查实扣） */
const lateKey = (id: string, account: string): string => `${id}:~late:${account}`

export class HostUsage {
  private readonly predictionRequests = new Map<string, PlatformSettlement>()

  private savePredictionRequests(): void {
    try {
      this.ctx.store.savePredictionRequests([...this.predictionRequests])
    } catch {
      // 和用量记录一样，磁盘写入失败不影响当前输入或内存中的结算。
    }
  }

  /** 只给仍存在且尚未结算的预测行恢复查询。清空用量或已结算后，即使旧索引残留也不重建行。 */
  private resumePredictions(account?: string): void {
    if (!this.predictionRequests.size || this.ctx.closing) return
    const stale = new Set<string>()
    let since = Date.now()
    for (const [id, s] of this.predictionRequests) {
      if (account && s.account !== account) continue
      stale.add(id)
      since = Math.min(since, s.startedAt)
    }
    if (!stale.size) return
    for (const row of this.ctx.usage.load(since)) {
      const settlement = this.predictionRequests.get(row.id)
      if (!settlement || (account && settlement.account !== account)) continue
      if (
        row.route !== 'pixelsky' ||
        typeof row.turnId !== 'string' ||
        !row.turnId.startsWith('prediction-') ||
        row.costSource === 'platform' ||
        row.account !== settlement.account ||
        row.model !== settlement.requests[0].model ||
        row.startedAt !== settlement.startedAt
      )
        continue
      stale.delete(row.id)
      this.settlePrediction(row, settlement)
    }
    for (const id of stale) this.predictionRequests.delete(id)
    if (stale.size) this.savePredictionRequests()
  }

  private settlePrediction(row: UsageRecord, settlement: PlatformSettlement): void {
    const { input, output, cacheRead, cacheWrite, durationMs, model, sessionId, turnId } = row
    const usage = {
      durationMs,
      settlement,
      models: { [model]: { input, output, cacheRead, cacheWrite, costUsd: null } },
    }
    this.startSettlement(sessionId, turnId, 'completed', usage, [row])
  }

  /** 独立的单次预测不改变会话状态，也不消耗主对话等待结算的请求。 */
  recordPrediction(row: UsageRecord, settlement?: TurnUsage['settlement']): void {
    if (this.ctx.closing) return
    const saved: UsageRecord = settlement ? { ...row, costSource: 'pending', costUsd: null } : row
    this.ctx.usage.append([saved])
    if (settlement) {
      this.predictionRequests.set(row.id, settlement)
      this.savePredictionRequests()
      this.settlePrediction(saved, settlement)
    }
    this.ctx.opts.emit({ kind: 'usage_recorded' })
  }

  private readonly platformRequests = new Map<string, PlatformRequest[]>()
  /** 最近记过的平台请求 id：响应回来补报 chargeId 时那一轮已经结算了，不再当成新请求记一次 */
  private readonly seenRequests = new Set<string>()
  /** 一轮之外的请求最早什么时候记的：结算按开始时间往前一天查实扣，要从这里查起 */
  private readonly lateSince = new Map<string, number>()
  private readonly settlements = new Map<string, AbortController>()
  /** 清空用量时加一；进行中的结算不再写回已清空的记录 */
  private epoch = 0

  constructor(private readonly ctx: HostContext) {
    this.loadLate()
    const saved = ctx.store.loadPredictionRequests()
    if (!Array.isArray(saved)) return
    for (const entry of saved) {
      if (!Array.isArray(entry)) continue
      const [id, s] = entry
      const request = s?.requests?.[0]
      if (
        typeof id !== 'string' ||
        typeof s?.account !== 'string' ||
        !Number.isFinite(s.startedAt) ||
        !Array.isArray(s.requests) ||
        s.requests.length !== 1 ||
        typeof request?.id !== 'string' ||
        typeof request.groupId !== 'string' ||
        typeof request.model !== 'string' ||
        (request.chargeId !== undefined && typeof request.chargeId !== 'string')
      )
        continue
      this.predictionRequests.set(id, s)
    }
    this.resumePredictions()
  }

  /** 关应用时还没并进哪一轮的平台请求存这里，下次启动读回来（docs/ui/tui-toggle.md §14） */
  private lateFile(): string {
    return join(this.ctx.opts.dataDir, 'usage-late.json')
  }

  /** 退出时调：「一轮之外」的请求只在内存里，不存的话终端里聊完没切回、后台子智能体的请求就丢了 */
  saveLate(): void {
    const late = [...this.platformRequests]
      .filter(([key, requests]) => key.includes(':~late:') && requests.length)
      .map(([key, requests]) => ({ key, requests, since: this.lateSince.get(key) ?? Date.now() }))
    if (!late.length) return
    try {
      writeFileSync(this.lateFile(), JSON.stringify(late))
    } catch {
      // 写不进去就算了，和原来一样少记
    }
  }

  private loadLate(): void {
    let list: unknown
    try {
      list = JSON.parse(readFileSync(this.lateFile(), 'utf8'))
    } catch {
      return
    }
    rmSync(this.lateFile(), { force: true })
    if (!Array.isArray(list)) return
    for (const entry of list as { key?: unknown; requests?: unknown; since?: unknown }[]) {
      const { key, requests, since } = entry ?? {}
      if (typeof key !== 'string' || !key.includes(':~late:') || !Array.isArray(requests)) continue
      const valid = (requests as PlatformRequest[]).filter(
        r => r && typeof r.id === 'string' && typeof r.model === 'string' && typeof r.groupId === 'string',
      )
      if (!valid.length) continue
      this.platformRequests.set(key, valid)
      this.lateSince.set(key, typeof since === 'number' ? since : Date.now())
      for (const r of valid) this.seenRequests.add(r.id)
    }
  }

  /**
   * Capture the execution before the gateway awaits I/O: a request sent during a turn stays with that turn;
   * one sent between turns (a background subagent) is settled with the next turn.
   * 网关发请求前先登记 ID，收到响应后按原 ID 补上状态码和云端计费 ID。
   */
  platformRequestContext(
    record: SessionRecord,
  ): ((requestId: string, model: string, chargeId?: string, httpStatus?: number) => void) | undefined {
    const rt = this.ctx.runtimes.get(record.id),
      turnId = rt?.snapshot.turnId
    if (!rt) return
    if (!record.platform) {
      const turn = rt.turn
      if (!record.provider || !turn || turn.turnId !== turnId) return
      return (requestId, model, _chargeId, httpStatus) => {
        if (this.ctx.closing || turn !== rt.turn) return
        const requests = (turn.providerRequests ??= new Map())
        const known = requests.get(requestId)
        if (known) known.httpStatus = usageHttpStatus(httpStatus) ?? known.httpStatus
        else if (httpStatus == null) requests.set(requestId, { model, at: Date.now() })
      }
    }
    // 一轮之外发的（这一轮结束后还在跑的子智能体）：先记着，并进下一轮结算（docs/ui/usage.md §14）
    const key = turnId ? `${record.id}:${turnId}` : lateKey(record.id, record.platform.account),
      groupId = record.platform.groupId
    return (requestId, model, chargeId, httpStatus) => {
      if (this.ctx.closing) return
      const status = usageHttpStatus(httpStatus)
      const charge = typeof chargeId === 'string' && /^[a-f0-9-]{36}$/.test(chargeId) ? chargeId : undefined
      // 远端每次回调都重新取上下文：补报时可能已经在下一轮或一轮之外，按 id 在这个会话待结算的请求里找
      const known = this.pendingRequest(record.id, requestId)
      if (known) {
        if (charge) known.chargeId = charge
        if (status) known.httpStatus = status
        return
      }
      if (status) return
      if (this.seenRequests.has(requestId) || (turnId && rt.snapshot.turnId !== turnId)) return
      this.seenRequests.add(requestId)
      if (this.seenRequests.size > 5000) this.seenRequests.delete(this.seenRequests.values().next().value!)
      const requests = this.platformRequests.get(key) ?? []
      if (!turnId && !this.lateSince.has(key)) this.lateSince.set(key, Date.now())
      requests.push({ id: requestId, at: Date.now(), ...(charge ? { chargeId: charge } : {}), model, groupId })
      this.platformRequests.set(key, requests)
    }
  }

  private pendingRequest(id: string, requestId: string): PlatformRequest | undefined {
    for (const [key, requests] of this.platformRequests)
      if (key.startsWith(`${id}:`)) {
        const found = requests.find(r => r.id === requestId)
        if (found) return found
      }
  }

  pendingForHistory(id: string): boolean {
    const prefix = id + ':'
    for (const key of this.settlements.keys()) if (key.startsWith(prefix)) return true
    for (const key of this.platformRequests.keys()) if (key.startsWith(prefix)) return true
    return false
  }

  /** 这一轮经平台网关发过请求（引擎没报用量也要记一行待结算） */
  hasPlatformRequests(id: string, turnId: string): boolean {
    const rt = this.ctx.runtimes.get(id),
      account = (rt?.execution ?? rt?.snapshot.record)?.platform?.account
    return (
      this.platformRequests.has(`${id}:${turnId}`) || (!!account && this.platformRequests.has(lateKey(id, account)))
    )
  }

  /**
   * 从终端模式切回：终端里这段时间的用量合成一行统计，放在补上的轮次后面（docs/ui/tui-toggle.md §14）。
   * 平台线路用网关记下的「一轮之外」的请求按实扣结算（哪个引擎都行）；不走平台的读引擎自己的记录估算，读不了就不记
   */
  recordTuiUsage(id: string, since: number): void {
    const rt = this.ctx.runtimes.get(id)
    if (!rt) return
    const record = rt.execution ?? rt.snapshot.record
    const turnId = `tui-${randomUUID()}`
    const durationMs = Math.max(0, Date.now() - since)
    if (record.platform) {
      if (this.hasPlatformRequests(id, turnId)) this.recordUsage(id, turnId, 'completed', { models: {}, durationMs })
      return
    }
    const models = this.ctx.adapters[record.engine]?.tuiUsage?.(record, since) ?? {}
    if (!Object.keys(models).length) return
    const usage = { models, durationMs }
    // 自定义 API 在 recordUsage 里按官方价估算；订阅账号界面里用引擎报的费用，终端的记录里没有，这里同样估算
    this.recordUsage(id, turnId, 'completed', record.provider ? usage : this.customEstimate(record, usage))
  }

  /** 一轮结束：按模型写用量记录，并在对话流里加一行统计（显示在这一轮回复下方） */
  recordUsage(id: string, turnId: string, outcome: TurnOutcome, usage: TurnUsage): void {
    const { ctx } = this
    const rt = ctx.runtimes.get(id)
    if (!rt) return
    const record = rt.execution ?? rt.snapshot.record
    const key = `${id}:${turnId}`
    let startedAt = Date.now() - usage.durationMs
    for (const [late, requests] of this.platformRequests) {
      if (!late.startsWith(lateKey(id, ''))) continue
      this.platformRequests.delete(late)
      const since = this.lateSince.get(late) ?? startedAt
      this.lateSince.delete(late)
      // 换过账号的不并：用这一轮的账号查不到它们的实扣，这一轮同一个模型整行都会变成「—」
      if (!record.platform || late !== lateKey(id, record.platform.account)) continue
      this.platformRequests.set(key, [...requests, ...(this.platformRequests.get(key) ?? [])])
      startedAt = Math.min(startedAt, since)
    }
    const reported = usage.models
    const providerRequests = rt.turn?.turnId === turnId ? rt.turn.providerRequests : undefined
    if (record.provider && !record.platform && providerRequests?.size) {
      const requests = [...providerRequests.values()]
      for (const model of new Set(requests.map(r => r.model))) {
        const matching = requests.filter(r => r.model === model)
        let m = usageOfModel(reported, model)
        if (!m && matching.every(r => r.httpStatus && r.httpStatus >= 400)) {
          m = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: null }
          reported[model] = m
        }
        if (!m) continue
        const calls = gatewayCalls(m, matching)
        if (calls) {
          m.calls = calls
          m.requests = calls.length
        }
      }
    }
    if (record.platform) {
      usage = settleUsage(
        {
          ...usage,
          settlement: {
            account: record.platform.account,
            requests: this.platformRequests.get(key) ?? [],
            startedAt,
            complete: false,
          },
        },
        [],
        false,
      )
    }
    // 平台线路按实扣；自定义接口、Codex（自己不报费用）在这里按官方价估算，开了 Fast 的乘 2。
    // Codex 每一轮都写上：用量页一个模型只要有一轮没费用就整组按 Token 重算，会把 Fast 的 2 倍算丢
    if (!record.platform && (record.provider || record.engine === 'codex'))
      usage = this.customEstimate(record, usage, fastFactor(record))
    this.platformRequests.delete(key)
    const endedAt = Date.now()
    // 对话不算项目：写 null，用量页显示「未归属项目」（存的名字不随界面语言变）
    const project = record.projectId === CHAT_PROJECT_ID ? null : (ctx.m.projects.find(record.projectId)?.name ?? null)
    const track = rt.turn?.turnId === turnId ? rt.turn.quota : undefined
    const account = this.accountOf(id, record) ?? track?.email ?? (track?.provider === 'google' ? 'Antigravity' : null)
    const swaps = rt.turn?.turnId === turnId ? rt.turn.swaps : undefined
    const tier = usageTier(record.effort, record.fast)
    const rows: UsageRecord[] = Object.entries(usage.models).map(([model, m]) => ({
      v: 1,
      id: `${id}:${turnId}:${model}`,
      sessionId: id,
      turnId,
      startedAt: endedAt - usage.durationMs,
      endedAt,
      durationMs: usage.durationMs,
      sessionTitle: record.title,
      project,
      engine: record.engine,
      model,
      // 目前引擎都用命令行自己的登录；像素星空账号网关做好后是 'pixelsky'（Q5）
      route: record.platform ? 'pixelsky' : record.provider ? 'api-key' : 'cli',
      requests: m.requests,
      calls: m.calls,
      input: m.input,
      cacheRead: m.cacheRead,
      cacheWrite: m.cacheWrite,
      output: m.output,
      costUsd: m.costUsd,
      costSource: m.costSource ?? 'estimate',
      billing: m.billing,
      outcome,
      genMs: m.genMs,
      genOutput: m.genOutput,
      firstTokenMs: m.firstTokenMs,
      ...(account ? { account } : {}),
      tier,
      ...(actualOf(swaps, model) ? { actualModel: actualOf(swaps, model) } : {}),
    }))
    // 每轮按模型拆行。没有单一归属时保留账号卡片上的变化，不在多条明细里重复记账。
    if (
      track &&
      !track.shared &&
      rows.length === 1 &&
      rows[0].route === 'cli' &&
      (track.provider === 'google' || account?.trim().toLowerCase() === track.email) &&
      (track.provider !== 'google' || /gemini/i.test(rows[0].model))
    ) {
      const changes = track.changes
      if (changes.length) rows[0].quotaChanges = changes
    }
    try {
      ctx.usage.append(rows)
    } catch {
      // 写不进去（磁盘满、权限）不影响对话
    }
    ctx.m.events.apply(id, {
      type: 'item_completed',
      item: { kind: 'turn_stats', id: `stats-${turnId}`, turnId, outcome, usage },
    })
    ctx.opts.emit({ kind: 'usage_recorded' })
    // 待结算行尚无账单明细，后续按引擎原始用量核对每次请求的结果。
    if (usage.settlement) this.startSettlement(id, turnId, outcome, { ...usage, models: reported })
  }

  /** 用量记录的账号（docs/ui/feature-gaps-batch3.md §2）：平台、自定义接口名、这个进程启动时的订阅账号；不知道为 null */
  private accountOf(id: string, record: SessionRecord): string | null {
    if (record.platform) return record.platform.account || USAGE_ACCOUNT_PIXELSKY
    if (record.provider) return this.ctx.opts.providerName?.(record) || record.provider.id
    const rt = this.ctx.runtimes.get(id)
    const account = rt?.sessionAccount ?? this.ctx.m.accounts.currentId(record.engine)
    return this.ctx.m.accounts.usageName(record.engine, account)
  }

  /**
   * 自定义 API：不用引擎自己报的费用（Claude Code 只认官方模型名，Codex 不报），统一按官方价格表估算；
   * 对不上价格的只留 token（docs/ui/custom-api.md §4.3）。fast 是 Fast 档的倍数（fastFactor），自有登录的 Codex 也走这里
   */
  private customEstimate(record: SessionRecord, usage: TurnUsage, fast = 1): TurnUsage {
    const multiplier = (this.ctx.opts.costMultiplier?.(record) ?? 1) * fast
    const models = Object.fromEntries(
      Object.entries(usage.models).map(([model, m]) => {
        const price = officialPrice(model, this.ctx.opts.priceRef?.(record, model))
        const cost = estimateCost(m, price)
        const costUsd = cost === null ? null : cost * multiplier
        const calls = m.calls?.map(call => {
          const amount = estimateCost(call, price)
          return { ...call, costUsd: amount === null ? undefined : amount * multiplier }
        })
        return [model, { ...m, calls, costUsd, costSource: 'estimate' as const }]
      }),
    )
    return { ...usage, models, ...(record.provider ? { estimate: 'official' as const } : {}) }
  }

  /** 已保存的统计里还没结算完的，继续结算（原账号和请求 ID 都已落盘，不按当前路由推断） */
  resumeSettlements(id: string, items: readonly Item[]): void {
    for (const item of items)
      if (item.kind === 'turn_stats' && item.usage.settlement && !item.usage.settlement.complete)
        this.startSettlement(id, item.turnId, item.outcome, item.usage)
  }

  private startSettlement(
    id: string,
    turnId: string,
    outcome: TurnOutcome,
    original: TurnUsage,
    prediction?: UsageRecord[],
  ): void {
    const { ctx } = this
    const key = `${id}:${turnId}`
    if (ctx.closing || this.settlements.has(key) || !original.settlement?.requests.length) return
    const controller = new AbortController(),
      epoch = this.epoch
    this.settlements.set(key, controller)
    const charges = new Map<string, PlatformCharge>()
    let rows: UsageRecord[] | undefined = prediction
    const stopped = () =>
      controller.signal.aborted || ctx.closing || (prediction ? epoch !== this.epoch : !ctx.records.has(id))
    const delays = ctx.opts.settlementDelays ?? [1000, 3000, 10000, 30000, 60000]
    void (async () => {
      for (let attempt = 0; attempt < delays.length; attempt++) {
        await new Promise<void>(resolve => {
          const done = () => {
            clearTimeout(timer)
            controller.signal.removeEventListener('abort', done)
            resolve()
          }
          const timer = setTimeout(done, delays[attempt])
          timer.unref()
          controller.signal.addEventListener('abort', done, { once: true })
        })
        if (stopped()) return
        let queried = false
        try {
          const result = await ctx.opts.platformCharges?.(original.settlement!, controller.signal)
          queried = result !== undefined
          for (const charge of result ?? []) charges.set(charge.requestId, charge)
        } catch {
          /* asynchronous billing or expired authentication: keep pending until the final attempt */
        }
        if (stopped()) return
        const usage = settleUsage(original, [...charges.values()], attempt === delays.length - 1)
        // Update only existing statistics. A rewind must not resurrect discarded messages.
        const rt = ctx.runtimes.get(id)
        if (!prediction && rt?.snapshot.items.some(item => item.id === `stats-${turnId}`)) {
          ctx.m.events.apply(id, {
            type: 'item_completed',
            item: { kind: 'turn_stats', id: `stats-${turnId}`, turnId, outcome, usage },
          })
        }
        if (epoch === this.epoch) {
          // 这一轮的用量行只在第一次读（原来每次重试都整读当月的用量文件），之后用上次写下的；
          // 内容没变的行不再重复写（docs/perf-audit-2026-10-18.md D13）
          rows ??= ctx.usage
            .load(original.settlement!.startedAt)
            .filter(row => row.sessionId === id && row.turnId === turnId)
          const next = rows.map(row => {
            const model = usage.models[row.model]
            // 已经按时间补录过实扣的，按 ID 还是查不到时不改回「—」
            if (!model || (row.costMatch === 'time' && model.costSource !== 'platform')) return row
            return { ...row, ...model, costMatch: undefined }
          })
          const changed = next.filter((row, i) => JSON.stringify(row) !== JSON.stringify(rows![i]))
          rows = next
          if (changed.length) {
            ctx.usage.append(changed)
            ctx.opts.emit({ kind: 'usage_recorded' })
          }
        }
        const complete = usage.settlement!.complete
        if (prediction && epoch === this.epoch && (complete || (queried && attempt === delays.length - 1))) {
          this.predictionRequests.delete(prediction[0].id)
          this.savePredictionRequests()
        }
        if (complete) return
      }
    })()
      .catch(() => undefined)
      .finally(() => {
        if (this.settlements.get(key) === controller) this.settlements.delete(key)
      })
  }

  /**
   * 旧的云端记录（没拿到 Sub2api 请求 ID，按 ID 永远查不到）按时间对账号调用补录实扣（docs/ui/usage.md §11.2）。
   * 只看 90 天内、10 分钟前结束、还没对过的；对过的（不管对没对上）都标上 costMatch，下次不再读。
   * 返回补上实扣的轮次数。
   */
  async backfillPlatformCosts(account: string, signal: AbortSignal): Promise<number> {
    const { ctx } = this
    this.resumePredictions(account)
    if (!ctx.opts.platformCalls) return 0
    const now = Date.now()
    const turns = new Map<string, BackfillTurn>()
    for (const row of ctx.usage.load(now - 90 * DAY)) {
      const key = `${row.sessionId}:${row.turnId}`
      if (
        row.route !== 'pixelsky' ||
        (row.account && row.account !== USAGE_ACCOUNT_PIXELSKY && row.account !== account) ||
        row.costSource === 'platform' ||
        this.predictionRequests.has(row.id) ||
        row.costMatch ||
        row.endedAt > now - 10 * 60_000 ||
        this.settlements.has(key)
      )
        continue
      const turn = turns.get(key)
      if (turn) {
        turn.rows.push(row)
        turn.startedAt = Math.min(turn.startedAt, row.startedAt)
        turn.endedAt = Math.max(turn.endedAt, row.endedAt)
      } else turns.set(key, { key, startedAt: row.startedAt, endedAt: row.endedAt, rows: [row] })
    }
    // 记着别的账号的轮次不动
    const stats = new Map<string, Extract<Item, { kind: 'turn_stats' }>>()
    const items = new Map<string, readonly Item[]>()
    for (const turn of [...turns.values()]) {
      const { sessionId, turnId } = turn.rows[0]
      // 没打开的会话只流式读统计条目，不整读整解析（docs/perf-audit-2026-10-18.md B8）
      if (!items.has(sessionId))
        items.set(sessionId, ctx.runtimes.get(sessionId)?.snapshot.items ?? (await ctx.store.loadTurnStats(sessionId)))
      if (signal.aborted || ctx.closing) return 0
      const item = items.get(sessionId)!.find(i => i.kind === 'turn_stats' && i.turnId === turnId)
      if (item?.kind === 'turn_stats') stats.set(turn.key, item)
      const owner = item?.kind === 'turn_stats' ? item.usage.settlement?.account : undefined
      if (owner && owner !== account) turns.delete(turn.key)
    }
    if (!turns.size) return 0
    const list = [...turns.values()]
    const epoch = this.epoch
    const calls = await ctx.opts.platformCalls(
      {
        account,
        from: Math.min(...list.map(t => t.startedAt)) - DAY,
        to: Math.min(now, Math.max(...list.map(t => t.endedAt)) + DAY),
      },
      signal,
    )
    if (signal.aborted || ctx.closing || epoch !== this.epoch) return 0
    const charges = matchCalls(list, calls, clockOffset(list, calls))
    const rows: UsageRecord[] = []
    let settledTurns = 0
    for (const turn of list) {
      const next = backfillRows(turn, charges.get(turn.key))
      rows.push(...next)
      if (!next.some(r => r.costMatch === 'time')) continue
      settledTurns++
      const item = stats.get(turn.key)
      if (!item) continue
      // 回复下方的统计也换成实扣；结算标成完成，打开会话时不再按 ID 重查
      const usage: TurnUsage = {
        ...item.usage,
        models: Object.fromEntries(
          next.map(r => [
            r.model,
            {
              input: r.input,
              output: r.output,
              cacheRead: r.cacheRead,
              cacheWrite: r.cacheWrite,
              requests: r.requests,
              costUsd: r.costUsd,
              costSource: r.costSource,
              ...(r.billing ? { billing: r.billing } : {}),
            },
          ]),
        ),
        ...(item.usage.settlement ? { settlement: { ...item.usage.settlement, complete: true } } : {}),
      }
      const updated = { ...item, usage }
      const id = turn.rows[0].sessionId
      const rt = ctx.runtimes.get(id)
      // 会话开着：只改内存里还在的。等网络期间这一轮被回退掉了就不管，不能再追加到磁盘（重启后会多出一张费用卡片）
      if (rt) {
        if (rt.snapshot.items.some(i => i.id === item.id))
          ctx.m.events.apply(id, { type: 'item_completed', item: updated })
      } else if (ctx.records.has(id)) ctx.store.appendItem(id, updated)
    }
    ctx.usage.append(rows)
    ctx.opts.emit({ kind: 'usage_recorded' })
    return settledTurns
  }

  /** 退出应用：停掉所有进行中的结算 */
  abortSettlements(): void {
    for (const job of this.settlements.values()) job.abort()
  }

  usageSummary(q: UsageQuery): UsageSummary {
    return this.ctx.usage.summary(q)
  }

  usageList(q: UsageQuery & UsagePaging): UsagePage {
    return this.ctx.usage.list(q)
  }

  usageDetails(q: UsageQuery & UsagePaging): Promise<UsagePage> {
    const threads = new Map<string, Awaited<ReturnType<typeof codexUsageCalls>>>()
    return this.ctx.usage.details(q, async row => {
      const record = this.ctx.records.get(row.sessionId)
      if (!record) return
      const thread = record.engine === 'codex' ? record.engineSessionId : record.engineSessions?.codex?.id
      if (!thread) return
      let calls = threads.get(row.sessionId)
      if (!calls) {
        const home = this.ctx.adapters.codex?.codexHome?.(record)
        if (!home) return
        calls = await codexUsageCalls(home, thread).catch(() => [])
        threads.set(row.sessionId, calls)
      }
      return calls.filter(c => c.at >= row.startedAt && c.at <= row.endedAt && (!c.model || c.model === row.model))
    })
  }

  usageDaily(q: UsageQuery): UsageBucket[] {
    return this.ctx.usage.daily(q)
  }

  usageCsv(q: UsageQuery): string {
    return this.ctx.usage.csv(q)
  }

  usageClear(): void {
    this.epoch++
    this.ctx.usage.clear()
    this.predictionRequests.clear()
    this.savePredictionRequests()
    this.ctx.opts.emit({ kind: 'usage_recorded' })
  }
}

/**
 * 这个模型这一轮上游实际返回的（服务方换了模型，docs/ui/feature-gaps-batch3.md §3）：网关按发出去的 model 记，
 * Claude Code 用量里的键可能带 [1m] 之类的后缀，去掉再找
 */
export function actualOf(swaps: Map<string, string> | undefined, model: string): string | undefined {
  return swaps?.get(model) ?? swaps?.get(model.replace(/\[[^\]]*\]$/, ''))
}
