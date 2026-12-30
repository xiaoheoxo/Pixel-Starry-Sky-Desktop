import type { SubagentUsage } from '@pixelsky/protocol'
import { stripAgnesTag } from './agnes-attribution'
import { object, string } from './process'
import { tokenCounts } from './translate'

/** thread/read 不返回 collaboration 的任务和消息。用主线程同一调用的成功事件确认收件人，不能按名字猜。 */
export interface CodexDispatch {
  id: string
  text: string
  createdAt: number
  agentId: string
}

/** rollout 里的用量字段是 snake_case，换成 app-server 的写法再交给 tokenCounts（输入减掉缓存读写，四项互不包含） */
export function rolloutCounts(raw: unknown): ReturnType<typeof tokenCounts> {
  const u = object(raw)
  return tokenCounts({
    inputTokens: u.input_tokens,
    cachedInputTokens: u.cached_input_tokens,
    cacheWriteInputTokens: u.cache_write_input_tokens,
    outputTokens: u.output_tokens,
    totalTokens: u.total_tokens,
  })
}

type Counts = ReturnType<typeof rolloutCounts>

/** 同一个文件可同时是某个追踪面板的父线程、另一个面板的子线程。一次扫描收集两者，
 * 只存文件内事实。派发时的模型、显示哪个子线程及是否仍在运行等在读取时由调用方决定。 */
export class RolloutIndex {
  readonly activities: string[]
  readonly children: Map<string, string>
  private readonly calls: Map<string, string>
  readonly sent: Map<string, CodexDispatch>
  outcome?: { type: 'task_started' | 'task_complete' | 'turn_aborted'; at: number }
  private model = ''
  private totalKey = ''
  private total?: Counts
  private inputAt = 0
  private last?: { counts: Counts; at: number; start: number }
  private retained = 0

  constructor(prior?: RolloutIndex) {
    if (prior) Object.assign(this, prior)
    this.activities = prior?.activities.slice() ?? []
    this.children = new Map(prior?.children)
    this.calls = new Map(prior?.calls)
    this.sent = new Map(prior?.sent)
  }

  get weight(): number {
    return this.retained + 2 * (this.model.length + this.totalKey.length) + 1024
  }

  oversized(): void {
    // 跳过的行可能是工具返回。旧的输入时刻不再可靠，下一次有输入后再算时长。
    this.inputAt = 0
  }

  accept(line: string): void {
    if (
      !/SubAgentActivity|CollabAgentToolCall|"function_call"|"turn_context"|"token_count"|_call_output"|"user"|"task_started"|"task_complete"|"turn_aborted"/.test(
        line,
      )
    )
      return
    try {
      const row = object(JSON.parse(line)),
        p = object(row.payload),
        at = Date.parse(string(row.timestamp)) || 0
      if (row.type === 'turn_context') {
        this.model = string(p.model) || this.model
      } else if (row.type === 'response_item') {
        if (p.role === 'user' || string(p.type).endsWith('_call_output')) this.inputAt = at
        if (p.type !== 'function_call' || !['spawn_agent', 'send_message', 'followup_task'].includes(string(p.name)))
          return
        const message = stripAgnesTag(string(object(JSON.parse(string(p.arguments))).message))
        if (message && string(p.call_id)) {
          this.calls.set(string(p.call_id), message)
          this.retained += 256 + 2 * line.length
        }
      } else if (row.type === 'event_msg') {
        if (p.type === 'token_count') {
          // 工具结果后还会再报一次相同的累计值，不能据此刷新最后一次请求。
          const info = object(p.info)
          const key = JSON.stringify(info.total_token_usage ?? null)
          if (!info.total_token_usage || key === this.totalKey) return
          this.totalKey = key
          this.total = rolloutCounts(info.total_token_usage)
          this.last =
            at && info.last_token_usage
              ? { counts: rolloutCounts(info.last_token_usage), at, start: this.inputAt }
              : undefined
        } else if (p.type === 'task_started' || p.type === 'task_complete' || p.type === 'turn_aborted') {
          this.outcome = { type: p.type, at }
        } else if (p.type === 'item_completed') {
          const item = object(p.item)
          if (item.type !== 'SubAgentActivity' && item.type !== 'CollabAgentToolCall') return
          this.activities.push(line)
          this.retained += 512 + 4 * line.length
          if (item.type !== 'SubAgentActivity') return
          const agentId = string(item.agent_thread_id)
          if (!agentId) return
          this.children.set(agentId, string(item.model) || this.children.get(agentId) || '')
          // thread/read 没有 collaboration 消息，只认同一调用的成功事件，不能按名字猜收件人。
          if (item.kind !== 'started' && item.kind !== 'interacted') return
          const id = string(item.id),
            text = this.calls.get(id)
          if (!text) return
          const createdAt = typeof p.started_at_ms === 'number' ? p.started_at_ms : at
          this.sent.set(id, { id, text, createdAt, agentId })
          this.calls.delete(id)
        }
      }
    } catch {
      // 不完整的末行、损坏或旧格式。
    }
  }

  usage(fallbackModel: string): SubagentUsage | null {
    if (!this.total) return null
    const model = this.model || fallbackModel
    const usage: SubagentUsage = {
      model,
      input: this.total.input,
      output: this.total.output,
      cacheRead: this.total.cacheRead,
      cacheWrite: this.total.cacheWrite,
    }
    if (this.last) {
      const { at, start, counts } = this.last
      usage.last = {
        at,
        model,
        input: counts.input,
        output: counts.output,
        cacheRead: counts.cacheRead,
        cacheWrite: counts.cacheWrite,
        ms: start && at >= start ? at - start : null,
      }
    }
    return usage
  }
}

export function codexChildUsage(text: string | Iterable<string>, fallbackModel = ''): SubagentUsage | null {
  const index = new RolloutIndex()
  for (const line of typeof text === 'string' ? text.split('\n') : text) index.accept(line)
  return index.usage(fallbackModel)
}
