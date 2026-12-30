// 消息队列：发送、排队、撤回、关掉、调序、继续、插队、引导、断线自动重连（docs/ui/message-queue.md）
import { randomUUID } from 'node:crypto'
import { statSync } from 'node:fs'
import type {
  EngineId,
  MessageInput,
  QueueLimit,
  QueuedMessage,
  QueueMove,
  QueueSummary,
  SendReceipt,
} from '@pixelsky/protocol'
import {
  audioFiles,
  codedError,
  mergeableRun,
  mergeQueuedMessages,
  messageWithFiles,
  viaGateway,
} from '@pixelsky/protocol'
import { messageInput, queueSettings, sameQueueSettings } from '../queue'
import { ENGINES } from '../registry'
import { blockedDelay, connectionKind, LIMIT_MAX_TRIES, limitDelay, reconnectDelay, reconnectLimit } from '../retry'
import type { HostContext, Runtime } from './context'

/** 派发一条队列项前要发什么（reconnectPlan） */
export type ReconnectPlan =
  /** 不是自动重连：照旧发 */
  | { kind: 'normal' }
  /** 引擎收到过原消息、原条目还在对话里：只发一句「继续」 */
  | { kind: 'resume' }
  /** 引擎没收到：原样重发，沿用原条目 id 和时间，不多出一条消息 */
  | { kind: 'resend'; userItemId: string; createdAt?: number }
  /** 不能发了，标发送失败：原消息已经不在对话里（回退等，发不了「继续」也没法原样重发）；或等待期间重连次数改小了 */
  | { kind: 'fail'; error: string }

export const RECONNECT_LOST = '原消息已不在对话里，请重试或撤回'

/** 还在等着自动重连的项（等待中，或正在派发） */
const waitingReconnect = (q: QueuedMessage): boolean =>
  !!q.reconnect && (q.status === 'queued' || q.status === 'dispatching')

/** 在等限流恢复后自动继续的项（docs/ui/rate-limit-resume.md） */
const waitingLimit = (q: QueuedMessage): boolean => !!q.reconnect?.limited && waitingReconnect(q)

/** 下一次自动继续的时间点（侧栏时钟用）：队列没暂停、次数没用完才有 */
const limitAtOf = (queue: readonly QueuedMessage[], paused: boolean): number | undefined => {
  if (paused) return undefined
  const q = queue.find(waitingLimit)
  return q && (q.limit?.tries.length ?? 0) < LIMIT_MAX_TRIES ? q.reconnect!.at : undefined
}

/**
 * 下一条会自动派发的消息：没暂停时第一条排着、没单独暂停的。没有（队列空、暂停着、只剩单独暂停 / 失败 / 待核对的）就是 undefined，
 * 这时会话算闲着，可以关进程（docs/engine-idle-release.md §2）
 */
export const nextQueued = (s: { queue: readonly QueuedMessage[]; queuePaused?: boolean }): QueuedMessage | undefined =>
  s.queuePaused ? undefined : s.queue.find(q => q.status === 'queued' && !q.held)

/** 累计自动重连的上限是当前 max 的几倍（每次有输出 attempt 都从 1 重算，没有总上限会无限「继续」烧额度） */
export const RECONNECT_TOTAL_FACTOR = 3

/** 这条已经累计自动重连了几次（旧数据没有 total，按 attempt 算） */
export const reconnectTotal = (r: { attempt: number; total?: number }): number => r.total ?? r.attempt

/**
 * 界面写「已自动重连 n 次」用的次数：这一次已经发出去过（sent）就算上，没发出去（等待中被停止、派发前失败）不算
 */
export const reconnectedCount = (r: { attempt: number; total?: number }, sent: boolean): number =>
  Math.max(0, reconnectTotal(r) - (sent ? 0 : 1))

/** 自动重连停下来：这些项（except 除外，match 限定哪些项）转成发送失败，记下自动重连了几次 */
const settleReconnects = (
  queue: QueuedMessage[],
  except?: string,
  match: (q: QueuedMessage) => boolean = waitingReconnect,
): QueuedMessage[] =>
  queue.map(q =>
    q.reconnect && q.id !== except && match(q)
      ? {
          ...q,
          status: 'failed' as const,
          error: q.reconnect.reason || '连接中断',
          reconnect: undefined,
          limit: undefined,
          reconnected: reconnectedCount(q.reconnect, false),
        }
      : q,
  )

export class HostQueue {
  /** 没打开过的会话读一次已保存的队列（之后由运行时接管），任务 › 待处理用（docs/ui/tasks-inbox.md §4） */
  private readonly queueHints = new Map<string, QueueSummary | null>()
  /** 上次广播时的队列状态：只在「有排队且暂停」或排队数变化时重新广播会话列表 */
  private readonly queueKeys = new Map<string, string>()

  constructor(private readonly ctx: HostContext) {}

  queueSummary(id: string): QueueSummary | null {
    const rt = this.ctx.runtimes.get(id)
    if (rt) {
      // queued 只数还在等的：正在执行、正在交付的那条不算（手机任务列表的「排队 n」，docs/mobile-remote.md §17）
      const queue = rt.snapshot.queue
      const queued = queue.filter(q => q.status === 'queued').length
      const failed = queue.filter(q => q.status === 'failed' || q.status === 'uncertain').length
      if (!queued && !failed) return null
      const limitAt = limitAtOf(queue, rt.snapshot.queuePaused)
      return { queued, failed, paused: rt.snapshot.queuePaused, ...(limitAt === undefined ? {} : { limitAt }) }
    }
    if (!this.queueHints.has(id)) this.queueHints.set(id, this.ctx.store.peekQueue(id))
    return this.queueHints.get(id) ?? null
  }

  /** 会话删除后清掉缓存的队列状态 */
  forget(id: string): void {
    this.queueHints.delete(id)
    this.queueKeys.delete(id)
  }

  async send(id: string, input: string | MessageInput): Promise<SendReceipt> {
    const { ctx } = this
    const m = ctx.m
    if (ctx.closing) throw new Error('应用正在退出')
    if (ctx.changingSessions.has(id)) throw new Error('正在处理这个会话，请稍后重试')
    const rt = m.sessions.runtime(id)
    if (m.guard.isLocked(rt.snapshot.record.cwd)) throw new Error('工作目录正在维护，请稍后重试')
    if (!statSync(rt.snapshot.record.cwd, { throwIfNoEntry: false })?.isDirectory()) throw new Error('项目目录不存在')
    const v = messageInput(input, rt.snapshot.record, randomUUID)
    if (v.attachments?.length && !ENGINES[rt.snapshot.record.engine].caps.imageInput)
      throw new Error('当前引擎不支持图片输入')
    const duplicate = rt.receipts.find(r => r.queueId === v.clientMessageId)
    if (duplicate) return duplicate
    if (rt.snapshot.queue.some(q => q.id === v.clientMessageId)) return { queueId: v.clientMessageId, status: 'queued' }
    const item: QueuedMessage = {
      id: v.clientMessageId,
      text: v.text,
      ...(v.origin ? { origin: { ...v.origin, cwd: rt.snapshot.record.cwd }, channelPrompt: v.channelPrompt } : {}),
      attachments: v.attachments,
      ...(v.files ? { files: v.files } : {}),
      settings: v.settings,
      createdAt: Date.now(),
      status: 'queued',
      error: null,
      mode: 'normal',
    }
    // 没有对话在运行：用户这次发送就是「现在执行」。之前暂停的排队项单独保持暂停，
    // 失败 / 待核对项留给用户处理，都不会挡住这条，也不会被它顺带执行。
    const idle = rt.snapshot.state === 'idle' && !rt.pumping && !rt.stopping && !rt.activeId
    const held = idle && rt.snapshot.queuePaused
    // 暂停着的自动重连（重启后恢复的，或停止时的残留）不能当普通排队项一起 held：先结算成发送失败，再算 held。
    // 在等限流恢复的（没暂停）：用户自己发了消息就当取消等待，同样先结算（docs/ui/rate-limit-resume.md）
    const cancel = held ? waitingReconnect : idle ? waitingLimit : null
    const settled = cancel ? settleReconnects(rt.snapshot.queue, undefined, cancel) : rt.snapshot.queue
    // 引擎其实收到过的（delivered）：结算后关掉时对话里那条不标「未送达」
    const received = new Set(cancel ? rt.snapshot.queue.filter(q => cancel(q) && q.delivered).map(q => q.id) : [])
    const queue = settled.map(q => (held && q.status === 'queued' ? { ...q, held: true } : q))
    // 前面没有会先执行的排队项时，这条就是「现在执行」，界面不把它当排队显示。
    if (idle && !queue.some(q => q.status === 'queued' && !q.held)) item.direct = true
    const next = { ...rt.snapshot, queue: [...queue, item], queuePaused: idle ? false : rt.snapshot.queuePaused }
    // 先落盘，再承诺接收；磁盘失败时保持原快照，输入框原文不会被清空。
    ctx.store.saveQueue(id, { items: next.queue, paused: next.queuePaused, receipts: rt.receipts })
    rt.snapshot = next
    if (rt.snapshot.record.archivedAt) m.events.patchRecord(id, { archivedAt: null })
    if (rt.snapshot.suggestion) m.events.apply(id, { type: 'suggestion', text: null })
    this.publishQueue(id)
    // 有发送失败的消息时直接说了新的：失败那条算关掉（对话里标「未送达」，想带上可以点「重发」）
    if (idle)
      for (const q of rt.snapshot.queue)
        if (q.status === 'failed' && rt.snapshot.items.some(i => i.id === q.messageUuid))
          this.dismissQueued(id, q.id, !received.has(q.id))
    queueMicrotask(() => {
      void m.turn.pump(id)
    })
    return { queueId: item.id, status: 'queued' }
  }

  publishQueue(id: string): void {
    const { ctx } = this
    const rt = ctx.m.sessions.runtime(id)
    rt.unsavedQueue = true
    ctx.store.saveQueue(id, { items: rt.snapshot.queue, paused: rt.snapshot.queuePaused, receipts: rt.receipts })
    rt.unsavedQueue = false
    ctx.m.events.apply(id, { type: 'queue', items: rt.snapshot.queue, paused: rt.snapshot.queuePaused })
    const limitAt = limitAtOf(rt.snapshot.queue, rt.snapshot.queuePaused)
    const key =
      (rt.snapshot.queuePaused && rt.snapshot.queue.length ? `p${rt.snapshot.queue.length}` : '') +
      (limitAt === undefined ? '' : `l${limitAt}`)
    if ((this.queueKeys.get(id) ?? '') !== key) {
      this.queueKeys.set(id, key)
      ctx.m.events.broadcastSessions()
    }
  }

  changeQueue(id: string, queueId: string, patch: Partial<QueuedMessage>): void {
    const rt = this.ctx.m.sessions.runtime(id)
    rt.snapshot = { ...rt.snapshot, queue: rt.snapshot.queue.map(q => (q.id === queueId ? { ...q, ...patch } : q)) }
    this.publishQueue(id)
  }

  removeQueue(id: string, queueId: string, status: SendReceipt['status']): void {
    const rt = this.ctx.m.sessions.runtime(id)
    rt.receipts = [...rt.receipts.filter(r => r.queueId !== queueId), { queueId, status }].slice(-256)
    rt.snapshot = { ...rt.snapshot, queue: rt.snapshot.queue.filter(q => q.id !== queueId) }
    this.publishQueue(id)
  }

  cancelQueued(id: string, queueId: string): string {
    const item = this.ctx.m.sessions.runtime(id).snapshot.queue.find(q => q.id === queueId)
    if (!item) throw new Error('这条消息已开始处理或已经撤回')
    if (['running', 'dispatching', 'delivering'].includes(item.status)) throw new Error('这条消息已开始交付，无法撤回')
    this.removeQueue(id, queueId, 'cancelled')
    return item.text
  }

  /**
   * 发送失败的消息不重发也不撤回：从队列里拿掉，对话里的那条变淡、标「未送达」，错误卡片照旧，接着说什么由用户定。
   * 还没进对话的（引擎没启动起来）关掉就找不回来了：只能重试或撤回。
   * markUndelivered 为 false 时只从队列拿掉，对话里那条不标「未送达」（引擎其实收到了）
   */
  dismissQueued(id: string, queueId: string, markUndelivered = true): void {
    const rt = this.ctx.m.sessions.runtime(id)
    const item = rt.snapshot.queue.find(q => q.id === queueId)
    if (!item) throw new Error('这条消息已开始处理或已经撤回')
    if (item.status !== 'failed' && item.status !== 'uncertain') throw new Error('只有失败或待核对的消息可以关掉')
    const user = item.messageUuid ? rt.snapshot.items.find(i => i.id === item.messageUuid) : undefined
    if (user?.kind !== 'user') throw new Error('这条消息还没发出去，请重试或撤回')
    this.removeQueue(id, queueId, 'accepted')
    if (rt.snapshot.queue.length === 0 && rt.snapshot.queuePaused) {
      rt.snapshot = { ...rt.snapshot, queuePaused: false }
      this.publishQueue(id)
    }
    if (markUndelivered) this.ctx.m.events.apply(id, { type: 'item_completed', item: { ...user, dismissed: true } })
  }

  /**
   * 一轮因为连接问题失败（retry.ts connectionKind）：先不标失败，这条留在队首按退避等一会儿再派发
   * （Codex 的 Reconnecting n/m）。这是自动重连唯一的调度入口，发什么由派发时的 reconnectPlan 按 delivered 定。
   * 不满足下面任何一条、或次数用完时返回 false，调用方照常标失败：
   * - 应用没在退出、队列没暂停、没在停止（用户点了停止之后才报的连接错误不重连），传了 generation 时还是同一次派发；
   * - 普通消息，不是斜杠命令（/compact 等重发会重复执行）；
   * - 网络类错误；或引擎意外退出、且引擎确认收到过这条（没收到就退出：不知道发没发出去，交给用户重试）；
   * - 引擎自己没重试过（request_retry），不叠加一层；
   * - 次数按当前设置算（0 是关闭）；这一轮有过输出就从头算，否则接着上次累加；
   *   累计（total）超过当前 max 的 3 倍也不再重连，上游每次出几个字就断的话不能一直「继续」。
   */
  reconnect(
    id: string,
    queueId: string,
    error: string | null,
    generation?: number,
    opts: { account?: boolean } = {},
  ): boolean {
    const { ctx } = this
    const rt = ctx.runtimes.get(id)
    if (!rt || ctx.closing || rt.snapshot.queuePaused || rt.stopping) return false
    if (generation !== undefined && generation !== rt.generation) return false
    const item = rt.snapshot.queue.find(q => q.id === queueId)
    if (!item || item.mode !== 'normal' || (item.channelPrompt ?? item.text).trimStart().startsWith('/')) return false
    // 换了订阅账号再发（docs/ui/engine-accounts.md §5）：不是连接问题，不看错误种类和重连次数，马上派发
    const account = opts.account === true
    const kind = account ? null : connectionKind(error)
    if (!account) {
      if (kind === null || (kind === 'exit' && !item.delivered)) return false
      // 引擎自己重试过还是失败的不再重连；被拦截的除外：引擎那几次是一口气连发的，隔久一点再发才有用
      if (rt.turn?.engineRetried && kind !== 'blocked') return false
    }
    const max = reconnectLimit(ctx.m.settings.file.maxRetries)
    const attempt = account || rt.turn?.progressed ? 1 : (item.reconnect?.attempt ?? 0) + 1
    const total = (item.reconnect ? reconnectTotal(item.reconnect) : 0) + 1
    if (!account && (max <= 0 || attempt > max || total > max * RECONNECT_TOTAL_FACTOR)) return false
    const now = Date.now()
    const delay = account
      ? 0
      : (ctx.opts.reconnectDelays?.[attempt - 1] ??
        (kind === 'blocked' ? blockedDelay(attempt) : reconnectDelay(attempt)))
    const next: QueuedMessage = {
      ...item,
      status: 'queued',
      error: null,
      held: false,
      direct: true,
      limit: undefined,
      reconnect: {
        attempt,
        max,
        total,
        since: now,
        at: now + delay,
        reason: (error ?? '').split('\n')[0].slice(0, 300),
        ...(item.delivered ? {} : { resend: true }),
        ...(account ? { account: true } : {}),
        ...(kind === 'blocked' ? { blocked: true } : {}),
      },
    }
    rt.snapshot = { ...rt.snapshot, queue: [next, ...rt.snapshot.queue.filter(q => q.id !== queueId)] }
    this.publishQueue(id)
    if (!this.armReconnect(id)) queueMicrotask(() => void ctx.m.turn.pump(id))
    return true
  }

  /**
   * 一轮因限流 / 额度用完失败（retry.ts limitKind）、又没换成账号 / 平台：这条留在队首，等到恢复时间（没有就退避 1、5、15 分钟）
   * 再发「继续」（docs/ui/rate-limit-resume.md）。到点继续后仍被限流记一次（limit.tries），满 LIMIT_MAX_TRIES 次停下来
   * （队列暂停，卡片给「手动重试」）；这一轮有过输出（成功推进）就从头算。前提同 reconnect：没停止、没暂停、普通消息不是斜杠命令。
   * 不看请求重试次数设置（卡片上有自己的勾选框）。返回 false 时调用方照常标失败
   */
  limitWait(
    id: string,
    queueId: string,
    error: string | null,
    info: Pick<QueueLimit, 'kind' | 'window' | 'resetsAt'>,
  ): boolean {
    const { ctx } = this
    const rt = ctx.runtimes.get(id)
    if (!rt || ctx.closing || rt.snapshot.queuePaused || rt.stopping) return false
    const item = rt.snapshot.queue.find(q => q.id === queueId)
    if (!item || item.mode !== 'normal' || (item.channelPrompt ?? item.text).trimStart().startsWith('/')) return false
    const now = Date.now()
    const prev = rt.turn?.progressed || !item.reconnect?.limited ? undefined : item.limit
    const tries = prev ? [...prev.tries, now] : []
    const resetsAt = info.resetsAt !== null && info.resetsAt > now ? info.resetsAt : null
    const stopped = tries.length >= LIMIT_MAX_TRIES
    const next: QueuedMessage = {
      ...item,
      status: 'queued',
      error: null,
      held: false,
      direct: true,
      limit: { kind: info.kind, window: info.window, resetsAt, tries },
      reconnect: {
        attempt: Math.min(tries.length + 1, LIMIT_MAX_TRIES),
        max: LIMIT_MAX_TRIES,
        total: (item.reconnect ? reconnectTotal(item.reconnect) : 0) + 1,
        since: now,
        at: stopped ? now : now + (ctx.opts.limitDelays?.[tries.length] ?? limitDelay(tries.length, resetsAt, now)),
        reason: (error ?? '').split('\n')[0].slice(0, 300),
        ...(item.delivered ? {} : { resend: true }),
        limited: true,
      },
    }
    rt.snapshot = {
      ...rt.snapshot,
      queue: [next, ...rt.snapshot.queue.filter(q => q.id !== queueId)],
      ...(stopped ? { queuePaused: true } : {}),
    }
    if (stopped && rt.reconnectTimer) {
      clearTimeout(rt.reconnectTimer)
      rt.reconnectTimer = null
    }
    this.publishQueue(id)
    if (!stopped && !this.armReconnect(id)) queueMicrotask(() => void ctx.m.turn.pump(id))
    return true
  }

  /**
   * 派发一条队列项前校验：自动重连的项发什么（turn.ts 派发时调用，唯一的判断处）。
   * 引擎收到过原消息（delivered）且它还在对话里：只发「继续」；收到过但已经不在对话里：不发，让调用方标失败；
   * 没收到过：原样重发，沿用原条目（messageUuid ?? id），时间也沿用。
   * 等待期间把重连次数改小（0 是关闭）、这次已经超过了：到点不再重连，按上次断开的原因标失败（max 每次按当前设置算）
   */
  reconnectPlan(id: string, item: QueuedMessage): ReconnectPlan {
    if (!item.reconnect) return { kind: 'normal' }
    const max = reconnectLimit(this.ctx.m.settings.file.maxRetries)
    // 换了订阅账号再发的、等限流恢复的不是连接问题，不受重连次数（包括设成 0 关闭）的限制
    if (
      !item.reconnect.account &&
      !item.reconnect.limited &&
      (item.reconnect.attempt > max || reconnectTotal(item.reconnect) > max * RECONNECT_TOTAL_FACTOR)
    )
      return { kind: 'fail', error: item.reconnect.reason || '连接中断' }
    const original = item.messageUuid
      ? this.ctx.m.sessions.runtime(id).snapshot.items.find(i => i.id === item.messageUuid && i.kind === 'user')
      : undefined
    if (item.delivered) return original ? { kind: 'resume' } : { kind: 'fail', error: RECONNECT_LOST }
    return {
      kind: 'resend',
      userItemId: item.messageUuid ?? item.id,
      ...(original?.kind === 'user' ? { createdAt: original.createdAt } : {}),
    }
  }

  /**
   * 停止就是结算：正在等的和正在派发的自动重连直接算发送失败（记下已自动重连几次），队列暂停。
   * 用户点停止（EngineHost.interrupt）、归档会话都先调它；runQueuedNow 里那次内部中断不调（它用事先存的项重建）
   */
  stopReconnect(id: string): void {
    const rt = this.ctx.runtimes.get(id)
    if (!rt || !rt.snapshot.queue.some(waitingReconnect)) return
    if (rt.reconnectTimer) clearTimeout(rt.reconnectTimer)
    rt.reconnectTimer = null
    const limits = rt.snapshot.queue.filter(waitingLimit)
    rt.snapshot = { ...rt.snapshot, queuePaused: true, queue: settleReconnects(rt.snapshot.queue) }
    this.publishQueue(id)
    // 限流卡片上的「取消等待」/「关闭」：卡片收起，不留一条发送失败（对话里已有报错）；对话里找不到原消息的留作失败项
    for (const q of limits)
      try {
        this.dismissQueued(id, q.id, !q.delivered)
      } catch {
        // 留在队列里让用户重试或撤回
      }
  }

  /** 取消「恢复后自动继续」：清掉计时器、暂停队列，卡片留着当提示；勾回去用 resumeQueue */
  pauseReconnect(id: string): void {
    const rt = this.ctx.runtimes.get(id)
    if (!rt || !rt.snapshot.queue.some(waitingLimit)) throw new Error('没有在等待恢复的消息')
    if (rt.reconnectTimer) clearTimeout(rt.reconnectTimer)
    rt.reconnectTimer = null
    rt.snapshot = { ...rt.snapshot, queuePaused: true }
    this.publishQueue(id)
  }

  /**
   * 用了重置卡（docs/ui/codex-reset-card.md）：这个引擎走自己订阅、在等额度恢复的消息不再等，马上发「继续」。
   * 平台 / 自定义接口的会话、被 429 限流的不动
   */
  wakeLimited(engine: EngineId): void {
    const now = Date.now()
    for (const [id, rt] of this.ctx.runtimes) {
      const record = rt.execution ?? rt.snapshot.record
      if (record.engine !== engine || viaGateway(record) || rt.snapshot.queuePaused) continue
      // 卡用在当前账号上：用别的账号启动的进程（换过账号还没重启）的额度没变，叫醒了也只会再撞一次限额
      if (rt.sessionAccount !== undefined && rt.sessionAccount !== this.ctx.m.accounts.currentId(engine)) continue
      const head = rt.snapshot.queue.find(waitingLimit)
      if (!head || head.status !== 'queued' || head.limit?.kind !== 'quota') continue
      this.changeQueue(id, head.id, { reconnect: { ...head.reconnect!, at: now } })
      if (!this.armReconnect(id)) queueMicrotask(() => void this.ctx.m.turn.pump(id))
    }
  }

  /** 队首是还没到时间的自动重连：到时间再派发一次（重复调用只留最新的一个定时器） */
  armReconnect(id: string): boolean {
    const rt = this.ctx.runtimes.get(id)
    if (!rt) return false
    const head = rt.snapshot.queue.find(q => q.status === 'queued' && !q.held)
    if (rt.reconnectTimer) clearTimeout(rt.reconnectTimer)
    rt.reconnectTimer = null
    const wait = head?.reconnect ? head.reconnect.at - Date.now() : 0
    if (wait <= 0) return false
    this.scheduleReconnect(id, rt, wait)
    return true
  }

  private scheduleReconnect(id: string, rt: Runtime, wait: number): void {
    if (rt.reconnectTimer) clearTimeout(rt.reconnectTimer)
    rt.reconnectTimer = setTimeout(() => {
      rt.reconnectTimer = null
      if (this.ctx.runtimes.get(id) !== rt) return
      void this.ctx.m.turn
        .pump(id)
        .catch(() => {})
        .then(() => this.rearmIfDue(id, rt))
    }, wait)
    rt.reconnectTimer.unref?.()
  }

  /** 到点了 pump 却没派发出去（会话正忙、工作目录加锁、正在整理上下文等 pump 直接返回的情况）：1 秒后再试，不能就此没人管 */
  private rearmIfDue(id: string, rt: Runtime): void {
    if (this.ctx.closing || this.ctx.runtimes.get(id) !== rt || rt.reconnectTimer || rt.snapshot.queuePaused) return
    const head = rt.snapshot.queue.find(q => q.status === 'queued' && !q.held)
    if (head?.reconnect && head.reconnect.at <= Date.now()) this.scheduleReconnect(id, rt, 1000)
  }

  /**
   * 调序。{ before } 按消息 id 定位（null = 排到最后）：被挪的消息或锚点已不在队里（队首刚好发完被移走）、
   * 或者已经开始交付，整条拒绝（queue.changed），顺序不动，界面提示「队列已变化，排序未保存」。
   * 数字是旧版手机发来的「挪到第几位」，只夹进范围，保持老行为
   */
  moveQueued(id: string, queueId: string, to: QueueMove): void {
    const rt = this.ctx.m.sessions.runtime(id)
    const source = rt.snapshot.queue.findIndex(q => q.id === queueId)
    const byId = typeof to === 'object' && to !== null
    if (source < 0 || rt.snapshot.queue[source].status !== 'queued') {
      if (byId) throw codedError('queue.changed')
      throw new Error('只有排队中的消息可以调序')
    }
    const items = [...rt.snapshot.queue]
    const item = items.splice(source, 1)[0]
    let index: number
    if (byId) {
      if (to.before === null) index = items.length
      else {
        const anchor = to.before
        index = items.findIndex(q => q.id === anchor)
        // 锚点没了，或锚点已经在交付：排到它前面会插到正在发的消息前面
        if (anchor === queueId || index < 0 || ['dispatching', 'running', 'delivering'].includes(items[index].status))
          throw codedError('queue.changed')
      }
    } else index = Math.max(0, Math.min(items.length, Math.trunc(to)))
    // 排完位置没变：不用重新发布队列
    if (index === source) return
    items.splice(index, 0, item)
    rt.snapshot = { ...rt.snapshot, queue: items }
    this.publishQueue(id)
  }

  /**
   * 排队的几条一起发（docs/orca-learn.md 第 1 条）：queueIds 是界面按 mergeableRun 算出的那一段，
   * 到宿主时队列变了（队首刚好发走、有条撤回了）就整条拒绝，不合错。合完留在第一条的位置，其余几条回执记 accepted
   */
  mergeQueued(id: string, queueIds: string[]): void {
    const rt = this.ctx.m.sessions.runtime(id)
    const run = mergeableRun(rt.snapshot.queue)
    if (run.length < 2 || run.length !== queueIds.length || run.some((q, i) => q !== queueIds[i]))
      throw codedError('queue.mergeChanged')
    const picked = run.map(q => rt.snapshot.queue.find(i => i.id === q)!)
    const merged = mergeQueuedMessages(picked)
    const gone = new Set(run.slice(1))
    rt.receipts = [
      ...rt.receipts.filter(r => !gone.has(r.queueId)),
      ...[...gone].map(queueId => ({ queueId, status: 'accepted' as const })),
    ].slice(-256)
    rt.snapshot = {
      ...rt.snapshot,
      queue: rt.snapshot.queue.filter(q => !gone.has(q.id)).map(q => (q.id === merged.id ? merged : q)),
    }
    this.publishQueue(id)
  }

  resumeQueue(id: string): void {
    const { ctx } = this
    const m = ctx.m
    if (ctx.changingSessions.has(id)) throw new Error('正在处理这个会话，请稍后重试')
    const rt = m.sessions.runtime(id)
    if (rt.stopping) throw new Error('正在停止当前任务，请稍后继续')
    // 失败 / 待核对项留给用户处理，继续时只派发排队中的消息。
    if (rt.snapshot.record.archivedAt) m.events.patchRecord(id, { archivedAt: null })
    rt.snapshot = {
      ...rt.snapshot,
      queuePaused: false,
      queue: rt.snapshot.queue.map(q => (q.held ? { ...q, held: false } : q)),
    }
    this.publishQueue(id)
    queueMicrotask(() => {
      void m.turn.pump(id)
    })
  }

  async runQueuedNow(id: string, queueId: string): Promise<void> {
    const { ctx } = this
    const m = ctx.m
    if (ctx.changingSessions.has(id)) throw new Error('正在处理这个会话，请稍后重试')
    const rt = m.sessions.runtime(id)
    if (rt.stopping) throw new Error('正在停止当前任务，请稍后重试')
    const item = rt.snapshot.queue.find(q => q.id === queueId)
    if (!item || ['dispatching', 'running', 'delivering'].includes(item.status)) throw new Error('这条消息已经开始交付')
    // 插队执行别的消息：等着的 / 派发中的自动重连（选中的这条除外）先结算成发送失败，
    // 不然它们会在插队的消息跑完后自己发「继续」，或者在派发中被改回排队、卡片还挂在那里
    if (rt.snapshot.queue.some(q => q.id !== queueId && waitingReconnect(q))) {
      if (rt.reconnectTimer) clearTimeout(rt.reconnectTimer)
      rt.reconnectTimer = null
      rt.snapshot = { ...rt.snapshot, queue: settleReconnects(rt.snapshot.queue, queueId) }
      this.publishQueue(id)
    }
    await m.turn.interrupt(id)
    await rt.pumpFinished
    if (ctx.runtimes.get(id) !== rt || ctx.closing) throw new Error('会话已关闭')
    // 中断可能与完成事件竞争，仍使用稳定 ID 领取选中的任务。
    if (!rt.snapshot.queue.some(q => q.id === queueId)) throw new Error('这条消息已经开始处理')
    if (rt.snapshot.state !== 'idle' || rt.pumping) throw new Error('当前任务还没有停止，请稍后重试')
    if (rt.snapshot.record.archivedAt) m.events.patchRecord(id, { archivedAt: null })
    // 还在等的自动重连：现在就连，次数照算；失败了再重试的：从头算，又能自动重连满次数
    const reconnect = item.reconnect && item.status === 'queued' ? { ...item.reconnect, at: Date.now() } : undefined
    // 重试出过错的（执行失败、发送失败、交付待核对）：用会话现在的模型、强度和额度来源，不用入队时存的那份——
    // 出错后多半是换了渠道再重试（docs/ui/message-queue.md「可重试、撤回或检查设置」）。没出过错的排队项照旧用固定设置
    const retried = item.error || item.status === 'failed' || item.status === 'uncertain' || item.reconnect
    const settings = retried ? queueSettings(rt.snapshot.record) : item.settings
    rt.snapshot = {
      ...rt.snapshot,
      queue: [
        {
          ...item,
          settings,
          status: 'queued',
          mode: 'normal',
          error: null,
          held: false,
          direct: true,
          reconnect,
          reconnected: undefined,
          // 重试 / 重发是整条重新发：不再是上一次的送达状态（自动重连的项保留，派发时按它决定发「继续」还是原样重发）
          delivered: reconnect ? item.delivered : false,
        },
        ...rt.snapshot.queue.filter(q => q.id !== queueId),
      ],
      queuePaused: false,
    }
    this.publishQueue(id)
    await m.turn.pump(id)
  }

  async steerQueued(id: string, queueId: string, expectedTurnId: string): Promise<void> {
    const rt = this.ctx.m.sessions.runtime(id)
    if (rt.snapshot.state !== 'running' || rt.snapshot.turnId !== expectedTurnId || rt.stopping)
      throw new Error('当前一轮已结束或正在等待审批')
    if (!rt.snapshot.flags.steerAvailable || !rt.session?.steer)
      throw new Error('当前引擎尚未通过运行中引导验证，可等待或插队')
    const item = rt.snapshot.queue.find(q => q.id === queueId && q.status === 'queued')
    if (!item) throw new Error('这条消息已经开始交付')
    const dot = rt.snapshot.record.engine === 'dot'
    if (dot && rt.snapshot.queue.some(q => q.status === 'delivering' || q.status === 'uncertain'))
      throw new Error('Dot guidance is already sending or its delivery needs verification')
    const record = rt.execution ?? rt.snapshot.record
    if (!sameQueueSettings(item.settings, queueSettings(record))) throw new Error('设置与当前任务不同，可等待或插队')
    const audio = ENGINES[record.engine].caps.audioInput ? audioFiles(item.files) : undefined
    if (audio?.length && rt.session.restartsForAudio?.(record))
      throw new Error('音频设置已更改，请等当前任务结束后发送或插队')
    this.changeQueue(id, queueId, { status: 'delivering', mode: 'guidance' })
    try {
      const prompt = item.channelPrompt ?? item.text
      if (dot) await rt.session.steer(prompt, item.id, item.attachments, item.files)
      else {
        const text = messageWithFiles(prompt, item.files, !!audio?.length)
        await rt.session.steer(text, item.id, item.attachments, audio)
      }
    } catch (err) {
      this.changeQueue(id, queueId, { status: 'uncertain', error: `引导交付结果待核对：${(err as Error).message}` })
      rt.snapshot = { ...rt.snapshot, queuePaused: true }
      this.publishQueue(id)
      throw err
    }
  }
}
