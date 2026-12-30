// 事件：apply 是唯一写快照的入口（先落盘再广播，seq 递增）；适配器发来的事件在这里推导运行状态
import {
  AUTO_REVIEW_TEXT,
  backgroundAgents,
  cutItem,
  reduce,
  replyPreview,
  sourceLabel,
  turnPlanLeft,
  type ContextWindow,
  type EngineEvent,
  type Item,
  type SessionRecord,
  type TurnUsage,
} from '@pixelsky/protocol'
import type { HostContext, Runtime } from './context'
import { nextQueued, reconnectedCount } from './queue'
import { visibleQueue } from '../queue'
import { providerOfEngine } from './quota'
import { limitKind } from '../retry'
import { logger } from '../log'
import { LiveOutput, type OutputRates } from '../liveOutput'

const log = logger('engine.host')

type DeltaEvent = Extract<EngineEvent, { type: 'item_delta' }>

/** 逐次用量只存入用量文件，避免每次打开会话都加载并广播全部请求。 */
function turnTotals(usage: TurnUsage): TurnUsage {
  if (!Object.values(usage.models).some(m => m.calls)) return usage
  const models = Object.fromEntries(Object.entries(usage.models).map(([name, { calls: _, ...total }]) => [name, total]))
  return { ...usage, models }
}

/** 原地接着终端里的 Codex 会话的对话：空闲这么久就关进程、放开线程的写入锁 */
const CODEX_IMPORTED_IDLE_MS = 2 * 60_000

/** 闲置着还开着引擎进程的会话最多留几个（docs/engine-idle-release.md §3） */
export const IDLE_KEEP = 2
/** 到点时会话被别的流程占着、没放成：隔这么久再看一次 */
const IDLE_RETRY_MS = 60_000
/** 内存紧张时不放刚用完的：两轮之间关掉又马上重启、重新接上原来的会话，接得慢时还会接不上（2026-11-27 日志） */
export const MEMORY_KEEP_MS = 2 * 60_000

/**
 * 最近一轮最后一条 assistant 回复的预览（SessionRecord.lastReply）：从末尾往前找，遇到普通用户消息（这一轮的起点）就停；
 * 中途插入的引导消息（guidance）不算起点。这一轮没有回复、或回复是空的 / 全是记号，返回 undefined（调用方保留旧值）
 */
export function lastTurnReply(items: readonly Item[]): string | undefined {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]
    if (item.kind === 'user' && item.mode !== 'guidance') return undefined
    if (item.kind !== 'assistant') continue
    const preview = replyPreview(item.text)
    if (preview) return preview
  }
  return undefined
}

/** 引擎在干活的条目：看到它们说明引擎收到了这一轮的消息（用户消息、提示不算） */
const WORK_KINDS: ReadonlySet<Item['kind']> = new Set(['assistant', 'reasoning', 'tool', 'command'])

export class HostEvents {
  private readonly outputRates: OutputRates = new Map()
  private sessionBatchDepth = 0
  private sessionBroadcastTimer: NodeJS.Timeout | null = null
  /** 每个会话一条还没应用的文字增量（同一条目同一字段的连续增量合并在这里） */
  private readonly pendingDelta = new Map<string, DeltaEvent>()

  /** 各引擎上次处理「自己的订阅登录失效」的时间：同一个引擎 60 秒内只处理一次 */
  private readonly loginFailedAt = new Map<string, number>()

  constructor(private readonly ctx: HostContext) {}

  /**
   * 用自己订阅的对话报登录失效（docs/ui/claude-login-recovery.md §1）：记一笔带凭据到期时间的日志（分清自然过期还是被作废），
   * 重新检测引擎（界面上的通道状态跟着变成「要授权」），再把额度按当前账号清掉重读
   */
  private ownLoginFailed(id: string, rt: Runtime): void {
    const engine = (rt.execution ?? rt.snapshot.record).engine
    const provider = providerOfEngine(engine)
    if (!provider) return
    const now = Date.now()
    if (now - (this.loginFailedAt.get(engine) ?? 0) < 60_000) return
    this.loginFailedAt.set(engine, now)
    const adapter = this.ctx.adapters[engine]
    log.warn('自己的订阅登录失效', {
      engine,
      sessionId: id,
      account: rt.sessionAccount ?? null,
      ...(adapter?.loginTimes?.() ?? {}),
    })
    const { m } = this.ctx
    void m.settings
      .engines(true)
      .then(() => m.quota.reset(provider))
      .catch(() => undefined)
  }

  /** 把合并好的增量应用出去；先删再应用，apply 里再调用也不会递归 */
  private flushDelta(id: string): void {
    const pending = this.pendingDelta.get(id)
    if (!pending) return
    this.pendingDelta.delete(id)
    this.apply(id, pending)
  }

  /** 应用一个事件：更新快照、保存、广播 */
  apply(id: string, event: EngineEvent): void {
    const { ctx } = this
    // 其他事件不能越过还没应用的文字，先把它应用掉
    if (event.type !== 'item_delta') this.flushDelta(id)
    const rt = ctx.runtimes.get(id)
    if (!rt) return
    this.trackOutput(id, rt, event)
    if (event.type === 'turn_completed' && event.usage) event = { ...event, usage: turnTotals(event.usage) }
    if (event.type === 'item_completed' && event.item.kind === 'turn_stats')
      event = { ...event, item: { ...event.item, usage: turnTotals(event.item.usage) } }
    if (event.type === 'context') event = this.keepContext(id, rt, event)
    const before = rt.snapshot.items
    // 磁盘上写完整的，快照里留截过的（图片数据、长输出）（docs/session-memory.md）；还在跑的不截。广播的仍是完整事件
    const next = reduce(
      rt.snapshot,
      event.type === 'item_completed' || event.type === 'item_started'
        ? { ...event, item: cutItem(event.item) }
        : event.type === 'items_reset'
          ? { ...event, items: event.items.map(cutItem) }
          : event,
    )
    // 开始和完成各记一次。清单只写 reduce 补过 stepMarks 的版本，成功后再发布快照和序号。
    if (event.type === 'item_completed' || event.type === 'item_started') {
      const item = event.item.kind === 'todo' ? next.items.findLast(i => i.id === event.item.id)! : event.item
      ctx.store.appendItem(id, item)
      rt.unsavedItems?.delete(item.id)
    } else if (event.type === 'item_delta' && next.items !== before) {
      ;(rt.unsavedItems ??= new Set()).add(event.itemId)
    } else if (event.type === 'items_reset' || event.type === 'items_truncated') {
      rt.unsavedItems?.clear()
    }
    // 一轮结束时收尾的条目（还在跑的标成完成 / 中断 / 失败）也要落盘，不然重开后状态不一致；落盘后再截
    if (event.type === 'turn_completed' && next.items !== before) {
      const old = new Map(before.map(item => [item.id, item]))
      next.items = next.items.map(item => {
        if (old.get(item.id) === item) return item
        ctx.store.appendItem(id, item)
        rt.unsavedItems?.delete(item.id)
        return cutItem(item)
      })
    }
    rt.snapshot = next
    rt.seq++
    if (event.type !== 'item_delta') rt.historyUsedAt = Date.now()
    // 空闲下来时把最后一次作数的上下文占用存盘：关掉应用再打开还看得到
    if (event.type === 'status' && rt.snapshot.state === 'idle') this.saveContext(id, rt)
    // 新的一轮开始：回退不能再撤销了，放掉撤销记录和回退前的条目文件
    if (event.type === 'turn_started') ctx.m.branch.forget(id)
    if (event.type === 'record') {
      ctx.records.set(id, event.record)
      ctx.store.saveRecord(event.record)
    }
    const outgoing = event.type === 'queue' ? { ...event, items: visibleQueue(event.items) } : event
    ctx.opts.emit({ kind: 'session', sessionId: id, seq: rt.seq, event: outgoing })
    if (event.type === 'status' || event.type === 'record') this.broadcastSessions()
    else if (event.type === 'background' && rt.snapshot.state === 'idle') this.broadcastSessions()
  }

  private trackOutput(id: string, rt: Runtime, event: EngineEvent): void {
    if (event.type === 'turn_started') {
      rt.liveOutput?.close()
      const settings = event.execution ?? rt.execution ?? rt.snapshot.record
      const source = `${settings.engine ?? rt.snapshot.record.engine}:${sourceLabel(settings)}:`
      rt.liveOutput = new LiveOutput(event.turnId, source, this.outputRates, progress => {
        if (this.ctx.runtimes.get(id) === rt && rt.snapshot.turnId === progress.turnId)
          this.ctx.opts.emit({ kind: 'route_progress', sessionId: id, progress })
      })
      return
    }
    const live = rt.liveOutput
    if (!live) return
    if (event.type === 'turn_completed' || (event.type === 'status' && event.state === 'idle')) {
      live.close()
      rt.liveOutput = undefined
    } else if (event.type === 'request_retry' && event.retry?.turnId === live.progress.turnId) {
      live.retry()
    } else if (event.type === 'item_started' || event.type === 'item_completed') {
      const item = event.item
      if (item.kind !== 'tool' && item.kind !== 'command' && item.kind !== 'file_change') return
      if (!item.subagent && !item.subagentCall && !item.background)
        live.tool(item.id, event.type === 'item_started' && item.status === 'running')
    } else if (event.type === 'item_delta' && event.field === 'text') {
      // Gemini 只在整轮结束时报用量，按工具分隔文字流，不用整轮用量校准其中某一段。
      const record = rt.execution ?? rt.snapshot.record
      if (record.engine === 'antigravity') {
        if (live.progress.phase !== 'generating') live.begin(record.model ?? '')
        live.content(event.delta)
      }
    }
  }

  private readonly contextOnDisk = new Map<string, ContextWindow>()

  private saveContext(id: string, rt: Runtime): void {
    const c = rt.lastContext
    if (!c || this.contextOnDisk.get(id) === c) return
    this.contextOnDisk.set(id, c)
    this.ctx.store.saveContext(id, c)
  }

  /**
   * 上下文占用接着显示最后一次的（docs/ui/context-window.md「关掉再打开」）：
   * 引擎进程一退出、一启动就把占用标成过期，数字要等下一个请求才回来；这里把过期的换成最后一次作数的那份，标 saved。
   * 压缩开始、换引擎（context 为 null）之后旧数字不对了，不留；换模型 / 来源、回退由调用方先 dropContext
   */
  private keepContext(id: string, rt: Runtime, event: Extract<EngineEvent, { type: 'context' }>): EngineEvent {
    const c = event.context
    // 重开后本地补到的明细沿用原请求时间和「上次保存」标记。
    const savedDetails = c?.saved && c.diagnostic && !c.diagnosticStale && c.observedAt === rt.lastContext?.observedAt
    if (c && !c.stale && c.used !== null && (!c.saved || savedDetails)) {
      rt.lastContext = c
      // 空闲时来的（刷新明细）没有后面的状态事件，这里就存
      if (rt.snapshot.state === 'idle') this.saveContext(id, rt)
      return event
    }
    if (!c || c.compacting) this.dropContext(id)
    else if (rt.lastContext) return { type: 'context', context: { ...rt.lastContext, saved: true } }
    // 没换成的过期事件可能是照着快照拼的（回退、换模型、压缩），别把 saved 带下去
    return c?.saved ? { type: 'context', context: { ...c, saved: false } } : event
  }

  /** 最后一次的上下文占用不再算数：内存里和盘上的都清掉 */
  dropContext(id: string): void {
    const rt = this.ctx.runtimes.get(id)
    if (rt) rt.lastContext = null
    this.contextOnDisk.delete(id)
    this.ctx.store.saveContext(id, null)
  }

  patchRecord(id: string, patch: Partial<SessionRecord>): SessionRecord {
    const { ctx } = this
    const rt = ctx.runtimes.get(id)
    if (
      patch.model !== undefined ||
      patch.subscription !== undefined ||
      patch.platform !== undefined ||
      patch.provider !== undefined ||
      patch.engine !== undefined
    ) {
      ctx.m.cache.reset(id)
      this.dropContext(id)
      if (rt?.snapshot.context)
        this.apply(id, { type: 'context', context: { ...rt.snapshot.context, stale: true, diagnosticStale: true } })
    }
    if (!rt) {
      // 没载入的会话只改记录：不为改一个字段把整份对话读进内存（docs/session-memory.md 第 1 期）；没人持有它的快照，不发会话事件
      const base = ctx.records.get(id)
      if (!base) throw new Error('会话不存在')
      const record = { ...base, ...patch }
      ctx.records.set(id, record)
      ctx.store.saveRecord(record)
      this.broadcastSessions()
      return record
    }
    const record = { ...rt.snapshot.record, ...patch }
    this.apply(id, { type: 'record', record })
    return record
  }

  broadcastSessions(): void {
    if (this.sessionBatchDepth) {
      this.sessionBroadcastTimer ??= setTimeout(() => {
        this.sessionBroadcastTimer = null
        this.ctx.opts.emit({ kind: 'sessions', sessions: this.ctx.m.sessions.sessions() })
      }, 100)
      this.sessionBroadcastTimer.unref()
      return
    }
    this.ctx.opts.emit({ kind: 'sessions', sessions: this.ctx.m.sessions.sessions() })
  }

  /** 批量登记期间最多每 100 ms 推一次清单；退出批次时立即补发，其他会话事件照常流动。 */
  async batchSessions<T>(run: () => Promise<T>): Promise<T> {
    this.sessionBatchDepth++
    try {
      return await run()
    } finally {
      this.sessionBatchDepth--
      if (!this.sessionBatchDepth) {
        if (this.sessionBroadcastTimer) clearTimeout(this.sessionBroadcastTimer)
        this.sessionBroadcastTimer = null
        this.broadcastSessions()
      }
    }
  }

  /**
   * 按当前这一轮（rt.turn）记下引擎收到消息了没有、有没有进展（断线重连用，queue.ts reconnect）：
   * 引擎确认收到（input_ack）、有输出、或者自己在重试，都算收到；有输出才算有进展。
   * 第一次确认收到、且这一轮不是「继续」时，把队列项标成 delivered。
   * engineRetried：引擎重试之后又有输出，说明重试成功接上了，之后再断要由宿主重连，所以清掉。
   * 已知限制：这里只按「当前这一轮」的 turnId 和 rt.snapshot.turnId 对上来记；旧一轮迟到的输出
   * 如果赶在新一轮 turn_started 之后到达，会被当成新一轮的输出（把新一轮误判成已送达），目前没有办法区分，先不处理。
   */
  private trackTurn(id: string, rt: Runtime, event: EngineEvent): void {
    const t = rt.turn
    if (!t || rt.snapshot.turnId !== t.turnId) return
    // 已经有输出、引擎也没在重试：条目和增量不用再查（每个文字增量都过这里），只剩引擎重试要留意
    if (t.progressed && !t.engineRetried && event.type !== 'request_retry') return
    let delivered = false
    switch (event.type) {
      case 'input_ack':
        delivered = event.state === 'consumed' && event.id === t.userItemId
        break
      case 'item_started':
      case 'item_completed':
        if (WORK_KINDS.has(event.item.kind)) {
          delivered = true
          t.progressed = true
          t.engineRetried = false
        }
        break
      case 'item_delta': {
        const kind = rt.snapshot.items.find(i => i.id === event.itemId)?.kind
        if (kind && WORK_KINDS.has(kind)) {
          delivered = true
          t.progressed = true
          t.engineRetried = false
        }
        break
      }
      case 'request_retry':
        if (event.retry && event.retry.turnId === t.turnId) {
          delivered = true
          t.engineRetried = true
        }
        break
    }
    if (!delivered || t.delivered) return
    t.delivered = true
    if (!t.resume) this.ctx.m.queue.changeQueue(id, t.queueId, { delivered: true })
  }

  /** 适配器发来的事件：在这里推导运行状态 */
  onEngineEvent(id: string, event: EngineEvent): void {
    const { ctx } = this
    const m = ctx.m
    const rt = ctx.runtimes.get(id)
    if (!rt) return
    // 像素星空记的「始终允许」规则（approval-rules.ts）：命中的不出卡片，直接替用户回允许
    if (event.type === 'approval_request') {
      const request = m.approvalRules.intercept(id, rt, event.request)
      if (!request) return
      event = { ...event, request }
    } else event = m.approvalRules.decorate(id, event)
    this.trackTurn(id, rt, event)
    // 额度用完的报错（Codex usageLimitExceeded）：这一轮失败时看要不要自动换订阅账号（accounts.ts autoSwitch）
    if (
      event.type === 'item_completed' &&
      event.item.kind === 'notice' &&
      event.item.error?.code === 'usageLimitExceeded' &&
      rt.turn
    )
      rt.turn.usageLimited = true
    if (
      event.type === 'item_completed' &&
      event.item.kind === 'notice' &&
      event.item.error?.kind === 'auth' &&
      rt.sessionSource === null
    )
      this.ownLoginFailed(id, rt)
    // 已结束轮次的迟到 result 不能清理正在执行的新轮和审批。
    if (event.type === 'turn_completed' && event.turnId !== rt.snapshot.turnId) return
    // 正常结束、计划还没勾完（docs/ui/session-stall.md §3）：事件带上给通知用，下面写进记录给侧栏用；后台还在跑的等它接着那一轮
    if (event.type === 'turn_completed')
      event = {
        ...event,
        planLeft: event.outcome === 'completed' && !event.background ? turnPlanLeft(rt.snapshot.items) : null,
      }
    if (event.type === 'request_cache_reset') {
      m.cache.reset(id)
      return
    }
    if (event.type === 'request_usage') {
      const r = event.request
      if (rt.snapshot.turnId !== r.turnId || rt.snapshot.state === 'idle' || rt.stopping) return
      m.cache.check(id, rt, r)
      return
    }
    if (event.type === 'item_delta') {
      // 同一块 stdout 的事件是同步处理的，微任务会在任何别的宏任务（如 IPC 取快照）之前应用，快照和广播保持一致；
      // 输出快时一块里几百个增量合成一条，慢时仍然逐个到达
      const pending = this.pendingDelta.get(id)
      if (pending && pending.itemId === event.itemId && pending.field === event.field) {
        pending.delta += event.delta
        return
      }
      this.flushDelta(id)
      this.pendingDelta.set(id, { ...event })
      queueMicrotask(() => this.flushDelta(id))
      return
    }
    if ((event.type === 'item_started' || event.type === 'item_completed') && event.item.kind === 'compaction') {
      const withSummary = m.compaction.withSummary(id, event)
      this.apply(id, withSummary)
      m.compaction.itemApplied(id, withSummary.item)
      return
    }
    this.apply(id, event)
    switch (event.type) {
      case 'turn_started':
        // 适配器自己开的一轮（后台任务通知后引擎接着干活，没有用户消息）：和普通的一轮一样算运行中，
        // 空闲定时器不能在这时关掉进程
        if (rt.idleTimer) {
          clearTimeout(rt.idleTimer)
          rt.idleTimer = null
        }
        rt.idleSince = undefined
        this.apply(id, { type: 'status', state: 'running' })
        break
      case 'approval_request':
        this.apply(id, { type: 'status', state: 'waiting' })
        break
      case 'approval_resolved':
        if (rt.snapshot.turnId && rt.snapshot.pending.length === 0) this.apply(id, { type: 'status', state: 'running' })
        // 这一轮已经结束、后台子智能体来问的处理完了：回到空闲（不然一直挂着「等你」，队列也不派发），照一轮结束接着派发；
        // 来问时正在派发下一条、或在等引导被采纳（原来是「启动中」）：回到启动中，由派发 / 引导那边接着收尾
        else if (!rt.snapshot.turnId && rt.snapshot.pending.length === 0 && rt.snapshot.state === 'waiting') {
          const starting =
            rt.pumping || !!rt.turn || !!rt.activeId || rt.snapshot.queue.some(q => q.status === 'delivering')
          this.apply(id, { type: 'status', state: starting ? 'starting' : 'idle' })
          if (!starting) {
            queueMicrotask(() => void m.turn.pump(id))
            if (!nextQueued(rt.snapshot)) this.armIdle(id)
          }
        }
        // 状态没变时也要广播：会话列表里的 pending 是第一个待批准的，处理掉一个就换成下一个
        else this.broadcastSessions()
        break
      case 'turn_completed': {
        rt.planApproved = false
        if (event.usage || m.usage.hasPlatformRequests(id, event.turnId) || rt.turn?.providerRequests?.size)
          m.usage.recordUsage(id, event.turnId, event.outcome, event.usage ?? { models: {}, durationMs: 0 })
        // 这一轮结束：执行它的引擎看到了对话到现在为止的全部（没带交接的斜杠命令除外，交接留给下一条普通消息；
        // 失败的一轮不确定引擎收没收到，游标不动，重试时再带一次交接）。旧记录从这里开始有 engineSessions
        const done = rt.snapshot.record
        const engine = rt.execution?.engine ?? done.engine
        const entry = done.engineSessions?.[engine]
        // 连续被自动审核拦下的一轮引擎收到了（同下面队列的处理），游标照常前进
        const held =
          rt.holdCursor === event.turnId ||
          (event.outcome === 'failed' && event.error !== AUTO_REVIEW_TEXT.tooMany && !!done.engineSessions)
        rt.holdCursor = undefined
        const reply = lastTurnReply(rt.snapshot.items)
        this.patchRecord(id, {
          engineSessions: {
            ...done.engineSessions,
            [engine]: {
              ...entry,
              id: done.engineSessionId,
              seen: held ? (entry?.seen ?? null) : (rt.snapshot.items.at(-1)?.id ?? null),
            },
          },
          lastOutcome: event.outcome,
          lastError: event.outcome === 'failed' ? (event.error ?? '').slice(0, 500) || null : null,
          planLeft: event.planLeft ?? null,
          // 这一轮没有回复（只有用户消息、或只有工具调用）时不写，保留上一次的预览
          ...(reply === undefined ? {} : { lastReply: reply }),
          updatedAt: Date.now(),
        })
        // 对话检查点记在哪条消息上（下面可能把队列项删掉，先取）：「继续」那一轮接着原消息，
        // 队列项的 messageUuid 就是原消息 id（重试过的是重试那条，不是第一次发的）
        const turn = rt.turn
        const checkpointId = turn
          ? turn.resume
            ? (rt.snapshot.queue.find(q => q.id === turn.queueId)?.messageUuid ?? turn.queueId)
            : turn.userItemId
          : null
        // 连接问题断开的：这条留在队首，等一会儿自动接着做，队列不暂停（queue.ts reconnect）
        let reconnecting = false
        if (rt.activeId) {
          const item = rt.snapshot.queue.find(q => q.id === rt.activeId)
          // 连续被自动审核拦下：消息模型收到了也做了，不留成「发送失败」（否则接着发消息时原消息被标成未送达）
          if (item && event.outcome === 'failed' && engine === 'dot') {
            // Dot 的远端任务不会因本地观察失败而停止，不能自动重发消息或发送「继续」。
            m.queue.changeQueue(id, item.id, {
              status: item.status === 'uncertain' ? 'uncertain' : 'failed',
              error: event.error ?? 'Dot request failed',
              reconnect: undefined,
            })
          } else if (item && event.outcome === 'failed' && event.error !== AUTO_REVIEW_TEXT.tooMany) {
            // 额度用完、开了自动换账号：排好要试的账号，这条在队首等着；换之前读一次目标账号的登录和额度，能用的才换过去，
            // 都不行时在对话里写清楚为什么，再改用平台 / 等额度恢复（accounts.ts switchVerified，docs/ui/feature-gaps-batch3.md §1）
            const usageLimited = !!rt.turn?.usageLimited
            const plan = usageLimited ? m.accounts.switchPlan(id, item.id) : null
            // 不用换账号（没开、只有一个）、开了「订阅额度都用完时改用平台」：这条先在队首等着，挑好平台线路再重发
            // （docs/ui/engine-accounts.md §5.2）
            const fallback = usageLimited && !plan ? m.accounts.platformFallback(id, item.id) : null
            reconnecting =
              plan || fallback
                ? m.queue.reconnect(id, item.id, event.error ?? null, undefined, { account: true })
                : m.queue.reconnect(id, item.id, event.error ?? null)
            // 这条没法重发（斜杠命令、暂停了）也照样换账号，下一条消息用新账号
            if (plan) void m.accounts.switchVerified(id, item.id, plan, event.error ?? null, usageLimited)
            if (fallback && reconnecting) void m.accounts.fallbackToPlatform(id, item.id, fallback, event.error ?? null)
            // 限流 / 额度用完又没有别的账号可换：留在队首，等到恢复时间再发「继续」（docs/ui/rate-limit-resume.md）
            if (!reconnecting && !plan && !fallback) {
              const kind = limitKind(event.error, rt.turn?.usageLimited)
              if (kind)
                reconnecting = m.queue.limitWait(id, item.id, event.error ?? null, {
                  kind,
                  ...m.accounts.limitReading(id, kind),
                })
            }
            if (!reconnecting)
              m.queue.changeQueue(id, item.id, {
                status: 'failed',
                error: event.error ?? '任务执行失败',
                reconnect: undefined,
                ...(item.reconnect ? { reconnected: reconnectedCount(item.reconnect, true) } : {}),
              })
          } else if (item) m.queue.removeQueue(id, item.id, 'accepted')
          rt.activeId = null
        }
        // 对话检查点：这一轮结束时再拍一次
        if (checkpointId) m.checkpoints.afterTurn(id, checkpointId)
        rt.turn = undefined
        const turnEngine = (rt.execution ?? rt.snapshot.record).engine
        const awaitingGuidance = rt.snapshot.queue.some(q => q.status === 'delivering')
        if (!awaitingGuidance) rt.execution = null
        // 这一轮跑着时换了 Codex 的模型（跑着改不了，D343）：进程是按旧模型起的，现在关掉。不然目标模式用旧进程、旧模型
        // 接着开轮：网关按新模型拒绝，旧资料还会把历史截图发给不能看图的模型。下一条消息起新进程，恢复线程时 active 的目标接着做
        const live = rt.snapshot.record
        if (
          !awaitingGuidance &&
          rt.session &&
          live.engine === 'codex' &&
          rt.sessionModelKey !== undefined &&
          m.settings.modelLaunchKey(live) !== rt.sessionModelKey
        ) {
          const stale = rt.session
          rt.session = null
          if (rt.idleTimer) {
            clearTimeout(rt.idleTimer)
            rt.idleTimer = null
          }
          // 还在这个会话自己的回调里：等它返回再关
          queueMicrotask(() => void m.history.hold(id, () => stale.close()).catch(() => undefined))
        }
        if (event.outcome !== 'completed' && !reconnecting) rt.snapshot = { ...rt.snapshot, queuePaused: true }
        m.queue.publishQueue(id)
        this.apply(id, { type: 'status', state: awaitingGuidance ? 'starting' : 'idle' })
        // 必须等适配器旧轮的 turnEnded / 审批清理回调返回，再派发下一条。
        queueMicrotask(() => {
          void m.turn.pump(id)
        })
        if (!nextQueued(rt.snapshot)) this.armIdle(id)
        // 账号额度：有人看过、超过 5 分钟没取，借这个会话还活着的进程补取一次（分模型 / 额外用量 / 点数）
        m.quota.afterTurn(id)
        // Antigravity ACP 没有额度推送：自己账号的轮次遇到 429 / 限流 / 额度报错时，按需静默校准一次（方案 A）
        if (
          event.outcome === 'failed' &&
          turnEngine === 'antigravity' &&
          rt.sessionSource === null &&
          limitKind(event.error, turn?.usageLimited)
        )
          void m.quota.refresh('google').catch(() => undefined)
        // 自动换过订阅账号、改用过平台：订阅额度恢复了就换回去（从下一条消息起）
        m.accounts.afterTurn(turnEngine, id)
        break
      }
      case 'tasks':
        // 后台命令（开发服务、长构建）还在跑时不关会话进程（关了它们就一起没了）；都结束了、会话也空着，再开始计时
        if (event.tasks.length > 0) {
          if (rt.idleTimer) {
            clearTimeout(rt.idleTimer)
            rt.idleTimer = null
          }
          rt.idleSince = undefined
        } else if (rt.snapshot.state === 'idle' && !rt.snapshot.background && !rt.idleTimer && !nextQueued(rt.snapshot))
          this.armIdle(id)
        break
      case 'background':
        // 后台子智能体还在跑时不关进程（关了它们就一起没了）；都结束了、会话也空着，再开始计时
        if (event.count > 0) {
          if (rt.idleTimer) {
            clearTimeout(rt.idleTimer)
            rt.idleTimer = null
          }
          rt.idleSince = undefined
        } else if (
          rt.snapshot.state === 'idle' &&
          rt.snapshot.tasks.length === 0 &&
          !rt.idleTimer &&
          !nextQueued(rt.snapshot)
        )
          this.armIdle(id)
        break
      case 'input_ack': {
        if (
          event.state === 'uncertain' &&
          (rt.execution ?? rt.snapshot.record).engine === 'dot' &&
          rt.turn?.userItemId === event.id
        ) {
          m.queue.changeQueue(id, rt.turn.queueId, { status: 'uncertain' })
        }
        const input = rt.snapshot.queue.find(q => q.id === event.id && q.mode === 'guidance')
        if (input) {
          if (event.state === 'consumed') {
            this.apply(id, {
              type: 'item_completed',
              item: {
                kind: 'user',
                id: input.id,
                text: input.text,
                ...(input.origin ? { origin: input.origin } : {}),
                attachments: input.attachments,
                ...(input.files ? { files: input.files } : {}),
                createdAt: Date.now(),
                mode: event.mode ?? 'guidance',
                turnId: rt.snapshot.turnId ?? undefined,
                engine: rt.execution?.engine ?? rt.snapshot.record.engine,
              },
            })
            m.queue.removeQueue(id, input.id, 'accepted')
          } else if (event.state === 'cancelled')
            m.queue.changeQueue(id, input.id, { status: 'queued', mode: 'normal', error: null })
          else {
            rt.snapshot = { ...rt.snapshot, queuePaused: true }
            m.queue.changeQueue(id, input.id, { status: 'uncertain', error: '引擎退出前未确认是否采纳，请核对后重试' })
          }
          // 上一轮结束时还在等这条引导被采纳（状态停在「启动中」）：没被采纳、也没别的在等，回到空闲接着派发
          if (
            event.state !== 'consumed' &&
            !rt.turn &&
            !rt.pumping &&
            !rt.activeId &&
            rt.snapshot.state === 'starting' &&
            !rt.snapshot.queue.some(q => q.status === 'delivering')
          ) {
            rt.execution = null
            this.apply(id, { type: 'status', state: 'idle' })
            queueMicrotask(() => {
              void m.turn.pump(id)
            })
            if (!nextQueued(rt.snapshot)) this.armIdle(id)
          }
        }
        break
      }
    }
  }

  /**
   * 会话转为闲置：记下闲置起点（idleSince，最久没用的先放），按设置挂到点关进程的定时器，再看闲置进程有没有超过上限
   * （docs/engine-idle-release.md §3）。已经闲置着再调（改了设置、后台任务刚结束）按原起点算剩余时间
   */
  armIdle(id: string): void {
    const rt = this.ctx.runtimes.get(id)
    if (!rt || rt.snapshot.background || rt.snapshot.tasks.length > 0) return
    if (rt.idleTimer) {
      clearTimeout(rt.idleTimer)
      rt.idleTimer = null
    }
    const now = Date.now()
    rt.idleSince ??= now
    const idleMs = rt.snapshot.record.keepProcess ? null : this.idleMsFor(rt)
    if (idleMs !== null) {
      // 到点时被别的流程临时占着（补终端轮次、撤回改动等，它们结束时不会再挂）：过一会儿再看，直到放掉或进程没了
      const fire = (): void => {
        rt.idleTimer = null
        if (this.ctx.runtimes.get(id) !== rt || this.release(id, 'idle') || !rt.session) return
        rt.idleTimer = setTimeout(fire, IDLE_RETRY_MS)
        rt.idleTimer.unref?.()
      }
      rt.idleTimer = setTimeout(fire, Math.max(0, rt.idleSince + idleMs - now))
      rt.idleTimer.unref?.()
    }
    this.enforceIdleCap()
  }

  /** 这个会话闲置多久关进程；null 是不关（设置成「不释放」） */
  private idleMsFor(rt: Runtime): number | null {
    const minutes = this.ctx.m.settings.file.idleReleaseMinutes
    const base = this.ctx.idleMs ?? (minutes === null ? null : minutes * 60_000)
    // 原地接着终端里的 Codex 会话：进程一直拿着线程的写入锁，终端里 `codex resume` 会报被占用，所以 2 分钟空闲就放开
    // （docs/ui/codex-resume.md §4.6）；下一条消息再 thread/resume。设置成「不释放」也照样放
    // 只在当前执行者还是 Codex、并且还接着原线程时才缩短：换到别的引擎、或回退后换了新线程，进程没拿着原线程的锁
    const record = rt.snapshot.record
    const imported = record.imported
    const codexLock =
      imported?.engine === 'codex' &&
      !imported.forked &&
      record.engine === 'codex' &&
      record.engineSessionId === imported.sessionId
    if (!codexLock) return base
    return base === null ? CODEX_IMPORTED_IDLE_MS : Math.min(base, CODEX_IMPORTED_IDLE_MS)
  }

  /** 改了闲置时长：已经闲置着的会话按原起点重挂定时器，改成「不释放」时清掉（导入的 Codex 会话除外） */
  rearmIdle(): void {
    // 正在派发的不重挂（它的定时器马上在 pump 里清掉；重挂会把派发时刻记成闲置起点）
    for (const [id, rt] of this.ctx.runtimes)
      if (!rt.pumping && (rt.idleTimer || this.canRelease(id, rt))) this.armIdle(id)
  }

  /**
   * 现在能不能关掉这个会话的引擎进程（docs/engine-idle-release.md §2）：有进程、完全空闲、没有后台活和待审批，
   * 也没有别的流程（换引擎、归档、切终端、目录维护、退出）正在管它
   */
  canRelease(id: string, rt: Runtime): boolean {
    return rt.session !== null && this.idle(id, rt)
  }

  /** 释放历史不能顺带关闭进程；两种释放共用运行中保护。 */
  idle(id: string, rt: Runtime): boolean {
    const { ctx } = this
    const s = rt.snapshot
    return (
      !ctx.closing &&
      !ctx.changingSessions.has(id) &&
      !s.record.tui &&
      !rt.tuiLive &&
      !ctx.m.guard.isLocked(s.record.cwd) &&
      s.state === 'idle' &&
      !rt.pumping &&
      !rt.stopping &&
      !rt.activeId &&
      !rt.turn &&
      !rt.inspectingContext &&
      !rt.sourceSwitching &&
      !rt.reconnectTimer &&
      !s.background &&
      s.tasks.length === 0 &&
      !s.pending?.length &&
      backgroundAgents(s.subagents, s.tasks).length === 0 &&
      !nextQueued(s)
    )
  }

  writing(id: string): boolean {
    return this.pendingDelta.has(id)
  }

  /** 关掉一个闲置会话的引擎进程；下一条消息再起进程接上原对话。返回放没放 */
  release(id: string, reason: 'idle' | 'cap' | 'memory' | 'manual'): boolean {
    const rt = this.ctx.runtimes.get(id)
    if (!rt || !this.canRelease(id, rt)) return false
    // 防止自动释放：到点和超上限跳过；手动和内存紧张照样放
    if (rt.snapshot.record.keepProcess && (reason === 'idle' || reason === 'cap')) return false
    if (rt.idleTimer) {
      clearTimeout(rt.idleTimer)
      rt.idleTimer = null
    }
    const s = rt.session!
    rt.session = null
    const idleMs = rt.idleSince === undefined ? null : Date.now() - rt.idleSince
    log.info('释放闲置引擎进程', { reason, engine: (rt.execution ?? rt.snapshot.record).engine, idleMs })
    void this.ctx.m.history
      .hold(id, () => s.close())
      .then(() => {
        if (reason === 'memory') this.ctx.m.history.trim(true, id)
      })
      .catch(() => undefined)
    return true
  }

  /** 可以放的会话，最久没用的在前（没记过闲置起点的按 0 算，排最前） */
  private releasable(): string[] {
    const out: { id: string; since: number }[] = []
    const now = Date.now()
    // Codex 目标进行中、刚闲置不到一分钟：多半是两轮之间的空隙（Codex 马上接着开下一轮），这时关进程会把目标暂停。
    // 只在内存紧张、超上限时跳过；闲置久了（目标卡住、Codex 不再开轮）照常放，到点释放也照旧
    for (const [id, rt] of this.ctx.runtimes) {
      if (!this.canRelease(id, rt)) continue
      const since = rt.idleSince ?? 0
      if (rt.snapshot.goal?.status === 'active' && now - since < IDLE_RETRY_MS) continue
      out.push({ id, since })
    }
    return out.sort((a, b) => a.since - b.since).map(x => x.id)
  }

  /** 内存紧张：放掉所有能放的，最久没用的先放。返回放了几个 */
  releaseIdle(reason: 'memory'): number {
    let released = 0
    const now = Date.now()
    for (const id of this.releasable()) {
      // 闲置不到 2 分钟的留到下一次采样（还紧张再放）
      const since = this.ctx.runtimes.get(id)?.idleSince
      if (since !== undefined && now - since < MEMORY_KEEP_MS) continue
      if (this.release(id, reason)) released++
    }
    return released
  }

  /** 闲置着还开着进程的最多留 IDLE_KEEP 个，超出放最久没用的；设置成「不释放」时不限 */
  private enforceIdleCap(): void {
    if (this.ctx.idleMs === null && this.ctx.m.settings.file.idleReleaseMinutes === null) return
    // 防止自动释放的不占「最多留几个」的名额
    const ids = this.releasable().filter(id => !this.ctx.runtimes.get(id)?.snapshot.record.keepProcess)
    for (const id of ids.slice(0, Math.max(0, ids.length - IDLE_KEEP))) this.release(id, 'cap')
  }
}
