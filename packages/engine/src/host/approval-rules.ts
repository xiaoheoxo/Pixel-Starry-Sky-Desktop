// 像素星空自己记的「始终允许」规则（docs/ui/always-allow-scopes.md）：Claude Code 之外的引擎不存长期规则，
// 由宿主存下来，下次同样的请求直接替用户回「允许」。规则只放数据目录，不读项目文件夹（克隆来的仓库不能自带规则）。
import { randomUUID } from 'node:crypto'
import type {
  ApprovalDecision,
  ApprovalRequest,
  ApprovalRule,
  AutoAllowed,
  EngineEvent,
  EngineId,
  Item,
  SessionRecord,
} from '@pixelsky/protocol'
import { isChatProject } from '@pixelsky/protocol'
import { logger } from '../log'
import type { HostContext, Runtime } from './context'

const log = logger('approval')

/** 用这套规则的引擎：Claude Code 有它自己的（.claude/settings），ChatGPT Dot 没有「始终允许」 */
const RULE_ENGINES: readonly EngineId[] = ['codex', 'antigravity', 'pixel', 'omp']
const MAX_COMMAND = 4000
const MAX_RULES = 500

/** MCP 工具的两种名字：mcp__服务器__工具（Claude / Pi 系）、「服务器 / 工具」（Codex） */
const MCP_NAME = /^(?:mcp__[^_\s][^\s]*__\S+|\S[^/]* \/ \S.*)$/

/**
 * 这条请求能记成什么规则；不能记的返回 null。从严：
 * - 命令：完全相同的一条（有外壳时按原始整行）。带网络访问上下文的、太长的不记
 * - 工具：只有 MCP 工具按名字记。别的工具（bash、写文件这类）按名字记等于全放行，不记
 * - 改文件、提问、计划：不记
 */
export function ruleFor(request: ApprovalRequest): Pick<ApprovalRule, 'kind' | 'value'> | null {
  if (request.canAllow === false) return null
  if (request.kind === 'command') {
    const value = (request.wrapper?.line ?? request.command ?? '').trim()
    if (!value || value.length > MAX_COMMAND || (request.input !== undefined && request.input !== null)) return null
    return { kind: 'command', value }
  }
  if (request.kind === 'tool') {
    const name = (request.toolName ?? '').trim()
    return MCP_NAME.test(name) ? { kind: 'tool', value: name } : null
  }
  return null
}

function parseRules(raw: unknown): ApprovalRule[] {
  const list = (raw as { rules?: unknown } | null)?.rules
  if (!Array.isArray(list)) return []
  const out: ApprovalRule[] = []
  for (const r of list as Partial<ApprovalRule>[]) {
    if (!r || typeof r !== 'object') continue
    if (typeof r.id !== 'string' || typeof r.value !== 'string' || !r.value) continue
    if (!RULE_ENGINES.includes(r.engine as EngineId)) continue
    if (r.kind !== 'command' && r.kind !== 'tool') continue
    if (r.kind === 'tool' && !MCP_NAME.test(r.value)) continue
    const projectId = r.scope === 'project' && typeof r.projectId === 'string' && r.projectId ? r.projectId : null
    if (r.scope === 'project' ? !projectId : r.scope !== 'user') continue
    out.push({
      id: r.id,
      engine: r.engine as EngineId,
      scope: projectId ? 'project' : 'user',
      projectId,
      kind: r.kind,
      value: r.value,
      createdAt: typeof r.createdAt === 'number' ? r.createdAt : 0,
    })
  }
  return out
}

export class HostApprovalRules {
  private rules: ApprovalRule[]
  /** 我们给加了「本项目 / 所有项目」的请求：会话 id + 请求 id */
  private readonly offered = new Set<string>()
  /** 按规则放行的条目：会话 id → 条目 id → 标记（适配器之后重发这个条目时再补上） */
  private readonly marks = new Map<string, Map<string, AutoAllowed>>()

  constructor(private readonly ctx: HostContext) {
    this.rules = parseRules(ctx.store.loadApprovalRules())
  }

  list(): ApprovalRule[] {
    return this.rules.map(r => ({ ...r }))
  }

  remove(id: string): ApprovalRule[] {
    const next = this.rules.filter(r => r.id !== id)
    if (next.length !== this.rules.length) this.save(next)
    return this.list()
  }

  /** 项目删了：它名下的规则一起删 */
  dropProjects(ids: ReadonlySet<string>): void {
    const next = this.rules.filter(r => r.projectId === null || !ids.has(r.projectId))
    if (next.length !== this.rules.length) this.save(next)
  }

  /**
   * 这个会话用不用规则：引擎在名单里、宿主的使用方说可以（频道里队友派活的会话、远端宿主都不给，认不出时不给）、
   * 不在计划档
   */
  private usable(record: SessionRecord): boolean {
    return (
      RULE_ENGINES.includes(record.engine) &&
      record.permissionMode !== 'plan' &&
      this.ctx.opts.approvalRules?.(record) === true
    )
  }

  private find(record: SessionRecord, want: Pick<ApprovalRule, 'kind' | 'value'>): ApprovalRule | undefined {
    return this.rules.find(
      r =>
        r.engine === record.engine &&
        r.kind === want.kind &&
        r.value === want.value &&
        (r.scope === 'user' || r.projectId === record.projectId),
    )
  }

  /**
   * 引擎来问了。命中规则：返回 null，调用方不出卡片，这里替用户回「允许」并给条目打上标记。
   * 没命中：返回要显示的请求（能记成规则的多给「本项目 / 所有项目」）
   */
  intercept(id: string, rt: Runtime, request: ApprovalRequest): ApprovalRequest | null {
    const record = rt.snapshot.record
    const want = this.usable(record) ? ruleFor(request) : null
    if (!want) return request
    const hit = this.find(record, want)
    const session = rt.session
    if (hit && session) {
      const mark: AutoAllowed = { scope: hit.scope, rule: hit.value }
      if (request.itemId) {
        let byItem = this.marks.get(id)
        if (!byItem) this.marks.set(id, (byItem = new Map()))
        byItem.set(request.itemId, mark)
        const item = rt.snapshot.items.find(i => i.id === request.itemId)
        if (item) this.ctx.m.events.apply(id, { type: 'item_started', item: withMark(item, mark) })
      }
      log.info('按规则自动允许', { sessionId: id, engine: record.engine, scope: hit.scope, kind: hit.kind })
      // 适配器可能还没登记完这条请求（先发事件再记）：等它这一步走完再回
      queueMicrotask(() => {
        if (rt.session === session) session.answer(request.requestId, { type: 'allow' })
      })
      return null
    }
    this.offered.add(`${id}:${request.requestId}`)
    // 不用项目的对话共用一个「项目」，「本项目」等于所有这类对话：只给「所有项目」
    const ours = isChatProject(record.projectId) ? (['user'] as const) : (['project', 'user'] as const)
    const scopes = [...new Set([...request.alwaysScopes, ...ours])]
    return { ...request, alwaysScopes: scopes, alwaysRule: want.value, alwaysStore: 'app' }
  }

  /**
   * 用户回答了。选的是我们加的「本项目 / 所有项目」：存规则，交给引擎的是「只允许这一次」
   * （不回「本会话」：引擎的本会话可能比这一条宽，之后同样的请求由规则放行）。别的原样返回
   */
  resolve(id: string, rt: Runtime, request: ApprovalRequest | undefined, decision: ApprovalDecision): ApprovalDecision {
    const key = request ? `${id}:${request.requestId}` : ''
    // 记录留到引擎说处理完（decorate）：发送失败重试时还要再换一次
    const offered = this.offered.has(key)
    if (!request || !offered || decision.type !== 'allow_always' || decision.scope === 'session') return decision
    const record = rt.snapshot.record
    const want = this.usable(record) ? ruleFor(request) : null
    // 存不了（期间进了频道、换了档；不用项目的对话没有「本项目」）：只允许这一次，不悄悄记
    if (!want || (decision.scope === 'project' && isChatProject(record.projectId))) return { type: 'allow' }
    const rule: ApprovalRule = {
      id: randomUUID(),
      engine: record.engine,
      scope: decision.scope,
      projectId: decision.scope === 'project' ? record.projectId : null,
      ...want,
      createdAt: Date.now(),
    }
    // 同一条不重复存；存「所有项目」时把同一条的各项目规则收掉
    const same = (r: ApprovalRule): boolean =>
      r.engine === rule.engine && r.kind === rule.kind && r.value === rule.value
    const kept = this.rules.filter(
      r => !(same(r) && (rule.scope === 'user' || r.scope === 'user' || r.projectId === rule.projectId)),
    )
    this.save([...kept, rule].slice(-MAX_RULES))
    return { type: 'allow' }
  }

  /** 适配器发来的条目：按规则放行过的补上标记；请求处理完、会话关了顺手清记录 */
  decorate(id: string, event: EngineEvent): EngineEvent {
    if (event.type === 'approval_resolved') this.offered.delete(`${id}:${event.requestId}`)
    if (event.type !== 'item_started' && event.type !== 'item_completed') return event
    const mark = this.marks.get(id)?.get(event.item.id)
    return mark ? { ...event, item: withMark(event.item, mark) } : event
  }

  forget(id: string): void {
    this.marks.delete(id)
    for (const key of this.offered.keys()) if (key.startsWith(`${id}:`)) this.offered.delete(key)
  }

  private save(next: ApprovalRule[]): void {
    this.ctx.store.saveApprovalRules(next)
    this.rules = next
    this.ctx.opts.emit({ kind: 'approval_rules', rules: this.list() })
  }
}

function withMark(item: Item, mark: AutoAllowed): Item {
  return item.kind === 'command' || item.kind === 'tool' ? { ...item, autoAllowed: mark } : item
}
