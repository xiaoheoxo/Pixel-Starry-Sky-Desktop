// 宿主历史预算只管理能从 items.jsonl 读回的条目和行索引，进程的保活时长仍由 HostEvents 管。
import type { Item, SessionSnapshot } from '@pixelsky/protocol'
import type { HostContext, Runtime } from './context'

const MiB = 1 << 20
const INDEX_BYTES = 128
const active = (state: string) =>
  /^(running|thinking|inProgress|needsInput|start|started|async_launched|pending|pendingInit|pending_init|queued)$/.test(
    state,
  )

// 快照中保留的字符串按 UTF-16 长度估算。只看长度与容器大小，不拼接、复制或编码正文。
function estimate(value: unknown, depth = 0): number {
  if (typeof value === 'string') return 16 + 2 * value.length
  if (!value || typeof value !== 'object' || depth > 6) return 8
  let size = 48
  for (const key in value) size += 8 + estimate((value as Record<string, unknown>)[key], depth + 1)
  return size
}

function measure(items: Item[]) {
  let bytes = 0,
    cut = 0,
    pending = false
  for (const item of items) {
    bytes += estimate(item)
    if (item.cut) cut++
    if ('status' in item && item.status === 'running') pending = true
    if (item.kind === 'turn_stats' && item.usage?.settlement && !item.usage.settlement.complete) pending = true
  }
  return { bytes, cut, pending }
}

type Cold = {
  seq: number
  state: Pick<
    SessionSnapshot,
    'usage' | 'flags' | 'suggestion' | 'goal' | 'commands' | 'mcp' | 'subagents' | 'context' | 'queuePaused'
  >
}

type Protection = 'referenced' | 'unknown' | 'busy' | 'pending' | 'undo' | 'young'
type Candidate = { id: string; rt: Runtime; bytes: number }

export class HostHistory {
  private readonly cold = new Map<string, Cold>()
  private readonly readers = new Map<string | null, number>()
  private readonly sizes = new WeakMap<Item[], ReturnType<typeof measure>>()
  private readonly timer?: NodeJS.Timeout
  private readonly highBytes: number
  private readonly lowBytes: number
  private readonly minIdleMs: number
  private releases = 0
  private reopens = 0

  constructor(private readonly ctx: HostContext) {
    const budget = ctx.opts.historyBudget || {}
    this.highBytes = Math.max(0, budget.highBytes ?? 96 * MiB)
    this.lowBytes = Math.max(0, Math.min(this.highBytes, budget.lowBytes ?? 64 * MiB))
    this.minIdleMs = Math.max(0, budget.minIdleMs ?? 60_000)
    if (ctx.opts.historyReferences && ctx.opts.historyBudget !== false) {
      this.timer = setInterval(() => this.trim(), 30_000)
      this.timer.unref()
    }
  }

  shutdown(): void {
    if (this.timer) clearInterval(this.timer)
  }

  /** 同一会话可能同时在分叉、拍快照或关闭进程。null 是跨会话搜索或计费补录。 */
  async hold<T>(id: string | null, task: () => Promise<T>): Promise<T> {
    this.readers.set(id, (this.readers.get(id) ?? 0) + 1)
    try {
      return await task()
    } finally {
      const n = this.readers.get(id)! - 1
      if (n) this.readers.set(id, n)
      else this.readers.delete(id)
    }
  }

  remember(id: string, rt: Runtime): void {
    const { usage, flags, suggestion, goal, commands, mcp, subagents, context, queuePaused } = rt.snapshot
    this.cold.set(id, {
      seq: rt.seq,
      state: { usage, flags, suggestion, goal, commands, mcp, subagents, context, queuePaused },
    })
  }

  restore(id: string, rt: Runtime): void {
    const cold = this.cold.get(id)
    if (!cold) return
    Object.assign(rt.snapshot, cold.state)
    rt.seq = cold.seq
    this.cold.delete(id)
    this.reopens++
  }

  forget(id: string): void {
    this.cold.delete(id)
  }

  private protection(id: string, rt: Runtime, pressure: boolean, idleMs: number): Protection | undefined {
    const { m, opts } = this.ctx
    let refs: number | undefined
    try {
      refs = opts.historyReferences?.(id)
    } catch {
      return 'unknown'
    }
    if (refs !== 0) return refs && refs > 0 ? 'referenced' : 'unknown'
    const branch = m.branch.historyProtection(id)
    if (branch) return branch
    const s = rt.snapshot
    if (
      rt.session ||
      !m.events.idle(id, rt) ||
      rt.pumpFinished ||
      rt.execution ||
      s.turnId ||
      s.retry ||
      s.compaction ||
      s.goal?.status === 'active' ||
      s.queue.length ||
      s.subagents.some(a => active(a.status)) ||
      s.runs.agents.some(a => active(a.state)) ||
      s.runs.workflows.some(w => active(w.status) || w.agents.some(a => active(a.state))) ||
      rt.tuiSync ||
      rt.tuiRestore ||
      m.sessions.transitioning(id)
    )
      return 'busy'
    if (
      this.readers.has(id) ||
      this.readers.has(null) ||
      m.events.writing(id) ||
      rt.unsavedItems?.size ||
      rt.unsavedQueue ||
      m.usage.pendingForHistory(id)
    )
      return 'pending'
    if (!pressure && idleMs < this.minIdleMs) return 'young'
  }

  private sample(pressure: boolean, only?: string) {
    const { ctx } = this
    const now = Date.now()
    const stats = {
      runtimes: ctx.runtimes.size,
      cold: this.cold.size,
      loading: ctx.m.sessions.loading,
      items: 0,
      cutItems: 0,
      lines: 0,
      undoLines: 0,
      estimatedBytes: 0,
      releasableBytes: 0,
      protectedBytes: 0,
      candidates: 0,
      protected: 0,
      referenced: 0,
      unknown: 0,
      busy: 0,
      undo: 0,
      pending: 0,
      young: 0,
      highBytes: this.highBytes,
      lowBytes: this.lowBytes,
      releases: this.releases,
      reopens: this.reopens,
      oldestIdleMs: 0,
    }
    const candidates: Candidate[] = []
    const rows = only === undefined ? ctx.runtimes : ([[only, ctx.runtimes.get(only)]] as const)
    for (const [id, rt] of rows) {
      if (!rt) continue
      const { items } = rt.snapshot
      let size = this.sizes.get(items)
      if (!size) {
        size = measure(items)
        this.sizes.set(items, size)
      }
      const { lines, undoLines, indexed } = ctx.store.historyIndex(id)
      const bytes = size.bytes + (lines + undoLines) * INDEX_BYTES
      const idleMs = Math.max(0, now - rt.historyUsedAt)
      stats.items += items.length
      stats.cutItems += size.cut
      stats.lines += lines
      stats.undoLines += undoLines
      stats.estimatedBytes += bytes
      const reason =
        this.protection(id, rt, pressure, idleMs) ??
        (undoLines ? 'undo' : size.pending || !indexed ? 'pending' : undefined)
      if (reason) {
        stats[reason]++
        stats.protected++
        stats.protectedBytes += bytes
      } else {
        stats.candidates++
        stats.releasableBytes += bytes
        stats.oldestIdleMs = Math.max(stats.oldestIdleMs, idleMs)
        candidates.push({ id, rt, bytes })
      }
    }
    return { stats, candidates }
  }

  stats() {
    return this.sample(false).stats
  }

  trim(pressure = false, only?: string): number {
    const { ctx } = this
    if (ctx.closing || ctx.opts.historyBudget === false || !ctx.opts.historyReferences) return 0
    const { stats, candidates } = this.sample(pressure, only)
    let left = stats.releasableBytes
    if (!pressure && left <= this.highBytes) return 0
    candidates.sort(
      (a, b) =>
        Number(!!b.rt.snapshot.record.archivedAt) - Number(!!a.rt.snapshot.record.archivedAt) ||
        a.rt.historyUsedAt - b.rt.historyUsedAt ||
        b.bytes - a.bytes,
    )
    let released = 0
    for (const { id, rt, bytes } of candidates) {
      if (!pressure && left <= this.lowBytes) break
      if (ctx.runtimes.get(id) !== rt || !ctx.store.releaseIndex(id)) continue
      this.remember(id, rt)
      rt.snapshot = { ...rt.snapshot, items: [] }
      if (rt.idleTimer) clearTimeout(rt.idleTimer)
      ctx.runtimes.delete(id)
      ctx.m.queue.forget(id)
      left -= bytes
      released++
    }
    this.releases += released
    return released
  }
}
