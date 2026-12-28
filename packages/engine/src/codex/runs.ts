import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import { setImmediate as yieldTurn } from 'node:timers/promises'
import type { AgentRun, AgentRuns, ContextWindow, EngineEvent, SubagentUsage, UsageCall } from '@pixelsky/protocol'
import { object, string } from './process'
import { CodexTranslator, interruptedAgent, tokenCounts } from './translate'

const DAY = 86_400_000

/** UUIDv7 的线程 id：前 48 位是毫秒时间戳，rollout 按它的日期放目录；不是 v7 返回 null */
export function threadTime(threadId: string): number | null {
  const hex = threadId.replace(/-/g, '')
  if (!/^[0-9a-f]{32}$/i.test(hex) || hex[12] !== '7') return null
  return parseInt(hex.slice(0, 12), 16)
}

/**
 * 线程的全部 rollout 文件：sessions/YYYY/MM/DD 下文件名带线程 id。
 * 接着跑的线程会另起一段（文件名后面带段的 id，放在当天的目录），所以从线程创建那天（前一天起，按本地日期）往后都要找。
 * 文件名以时间开头，排序就是先后顺序
 */
export function findCodexRollouts(codexHome: string, threadId: string): string[] {
  const at = threadTime(threadId)
  if (at === null) return []
  const from = new Date(at - DAY),
    pad = (n: number) => String(n).padStart(2, '0'),
    first = `${from.getFullYear()}/${pad(from.getMonth() + 1)}/${pad(from.getDate())}`,
    root = join(codexHome, 'sessions'),
    list = (dir: string, pattern: RegExp): string[] =>
      existsSync(dir) ? readdirSync(dir).filter(name => pattern.test(name)) : [],
    files: string[] = []
  for (const year of list(root, /^\d{4}$/))
    for (const month of list(join(root, year), /^\d{2}$/))
      for (const day of list(join(root, year, month), /^\d{2}$/)) {
        if (`${year}/${month}/${day}` < first) continue
        for (const name of list(join(root, year, month, day), /^rollout-.*\.jsonl$/))
          if (name.includes(threadId)) files.push(join(root, year, month, day, name))
      }
  return files.sort((a, b) => basename(a).localeCompare(basename(b)))
}

// 按字节找换行。只解码追踪事件，工具输出里的整张图片不进入字符串。
// 不保留超大行的前缀，跨块时等到下一个换行再恢复。单个追踪事件通常只有几百字节。
const BLOCK = 1024 * 1024
const ACTIVITY = Buffer.from('SubAgentActivity')
const REQUEST = Buffer.from('"token_usage_record"')
const COUNT = Buffer.from('"token_count"')
const RESPONSE_ITEM = Buffer.from('"response_item"')
const ITEM_COMPLETED = Buffer.from('"item_completed"')
const STATUS = Buffer.from('"status"')
function* rolloutBlocks(file: string, mode: 'all' | 'activity' | 'tokens'): Generator<string[]> {
  const fd = openSync(file, 'r')
  try {
    const buf = Buffer.allocUnsafe(BLOCK)
    let pending: Buffer | null = Buffer.alloc(0)
    let previousItem: string | undefined
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null)
      const block = buf.subarray(0, n)
      const lines: string[] = []
      let start = 0
      while (start < n || (!n && pending?.length)) {
        const end = n ? block.indexOf(10, start) : 0
        const slice = block.subarray(start, end < 0 ? n : end)
        if (pending && pending.length + slice.length > BLOCK) pending = null
        if (end < 0) {
          if (pending) pending = Buffer.concat([pending, slice])
          break
        }
        if (pending) {
          const row = pending.length ? Buffer.concat([pending, slice]) : slice
          if (mode === 'tokens') {
            // 响应项与用量之间可能插入工具完成通知。遇到新输入、其他事件或超大行就断开关联。
            const request = row.includes(REQUEST)
            if (request && previousItem) lines.push(previousItem)
            if (request || row.includes(COUNT)) lines.push(row.toString('utf8'))
            if (!row.includes(ITEM_COMPLETED))
              previousItem = row.includes(RESPONSE_ITEM) && row.includes(STATUS) ? row.toString('utf8') : undefined
          } else if (mode === 'all' || row.includes(ACTIVITY)) lines.push(row.toString('utf8'))
        } else previousItem = undefined
        pending = Buffer.alloc(0)
        start = end + 1
      }
      yield lines
      if (!n) break
    }
  } finally {
    closeSync(fd)
  }
}

function* rolloutLines(file: string, activityOnly: boolean): Generator<string> {
  for (const block of rolloutBlocks(file, activityOnly ? 'activity' : 'all')) yield* block
}

function* activities(codexHome: string, threadId: string): Generator<string[]> {
  for (const file of findCodexRollouts(codexHome, threadId)) {
    try {
      yield* rolloutBlocks(file, 'activity')
    } catch {
      // 轮转时被移走的一段不影响其它段。
    }
  }
}

/** since：终端模式里还开着（docs/ui/tui-toggle.md §13.3），切过去之后派的没结束就是在跑 */
export async function loadCodexRunsAsync(codexHome: string, threadId: string, since?: number): Promise<AgentRuns> {
  const tracker = runTracker()
  for (const block of activities(codexHome, threadId)) {
    tracker.accept(block)
    await yieldTurn()
  }
  return tracker.finish(since)
}

export function loadCodexRuns(codexHome: string, threadId: string): AgentRuns {
  const tracker = runTracker()
  for (const block of activities(codexHome, threadId)) tracker.accept(block)
  return tracker.finish()
}

/** 重新打开会话时从 rollout 还原子智能体追踪（rollout 里字段是 snake_case） */
function runTracker() {
  const agents = new Map<string, AgentRun>()
  const translator = new CodexTranslator((_: EngineEvent) => {}, undefined, agents)
  function accept(lines: string[]) {
    for (const line of lines) {
      if (!line.includes('SubAgentActivity')) continue
      let entry: unknown
      try {
        entry = JSON.parse(line)
      } catch {
        continue
      }
      const payload = object(object(entry).payload),
        item = object(payload.item)
      if (object(entry).type !== 'event_msg' || payload.type !== 'item_completed' || item.type !== 'SubAgentActivity')
        continue
      const startedAt = typeof payload.started_at_ms === 'number' ? payload.started_at_ms : null,
        agentId = string(item.agent_thread_id),
        prior = agents.get(agentId)
      translator.subagent(
        {
          id: item.id,
          kind: item.kind,
          agentThreadId: agentId,
          agentPath: item.agent_path,
          model: item.model,
        },
        true,
      )
      const agent = agents.get(agentId)
      if (!agent || startedAt === null) continue
      // 用 rollout 里的时间，而不是读取时的时间
      const begun = prior?.startedAt ?? startedAt
      agents.set(agentId, {
        ...agent,
        ...(item.kind === 'interrupted' && { state: 'interrupted' }),
        startedAt: begun,
        durationMs: agent.state === 'completed' ? Math.max(0, startedAt - begun) : 0,
      })
    }
  }
  function finish(since = Infinity): AgentRuns {
    // 从磁盘读回来的会话没有活着的子进程：还停在 running 的子智能体不会再有后续，标成已中断（与 Claude 侧把没结束的工具标中断一致）
    return {
      workflows: [],
      agents: [...agents.values()].map(a => (a.startedAt >= since ? a : interruptedAgent(a))),
    }
  }
  return { accept, finish }
}

/** 找过的 rollout 文件：目录树大，按线程记下，隔一会儿才重找（接着跑的线程会多出新的一段） */
const rolloutLists = new Map<string, { at: number; files: string[] }>()
const ROLLOUT_RESCAN_MS = 60_000
const LIST_CACHE = 512

function rolloutsOf(codexHome: string, threadId: string, now = Date.now()): string[] {
  const key = codexHome + '|' + threadId
  const hit = rolloutLists.get(key)
  if (hit && hit.files.length && now - hit.at < ROLLOUT_RESCAN_MS) return hit.files
  const files = findCodexRollouts(codexHome, threadId)
  rolloutLists.delete(key)
  rolloutLists.set(key, { at: now, files })
  while (rolloutLists.size > LIST_CACHE) rolloutLists.delete(rolloutLists.keys().next().value!)
  return files
}

/** 读过的文件：大小和修改时间没变就用上次的结果 */
const parsed = new Map<string, { size: number; mtimeMs: number; value: unknown }>()
const PARSED_CACHE = 2048

function cachedRead<T>(file: string, read: (text: Iterable<string>) => T, activityOnly = false): T | null {
  const key = (activityOnly ? 'children:' : 'usage:') + file
  return cachedFile(file, key, () => read(rolloutLines(file, activityOnly)))
}

function cachedFile<T>(file: string, key: string, read: () => T): T | null {
  let stat: { size: number; mtimeMs: number }
  try {
    stat = statSync(file)
  } catch {
    return null
  }
  const hit = parsed.get(key)
  if (hit && hit.size === stat.size && hit.mtimeMs === stat.mtimeMs) return hit.value as T
  let value: T
  try {
    value = read()
  } catch {
    return null
  }
  parsed.delete(key)
  parsed.set(key, { size: stat.size, mtimeMs: stat.mtimeMs, value })
  while (parsed.size > PARSED_CACHE) parsed.delete(parsed.keys().next().value!)
  return value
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

interface RecordedCall extends UsageCall {
  key: string
  model: string
}

/** 只看模型回复或模型发出的调用，不把工具执行结果当作请求结果。 */
function responseOutcome(line: string | undefined, turnId: unknown): UsageCall['outcome'] {
  if (!line || !line.includes('"response_item"')) return
  try {
    const item = object(JSON.parse(line))
    const p = object(item.payload)
    if (item.type !== 'response_item') return
    // 平台透传的 internal_chat_message_metadata_passthrough.turn_id 是上游的 ID，不能和本地轮次 ID 比较。
    if (p.turn_id && turnId && p.turn_id !== turnId) return
    const reply = p.type === 'message' && p.role === 'assistant'
    if (!reply && p.type !== 'function_call' && p.type !== 'custom_tool_call') return
    switch (p.status) {
      case 'completed':
      case 'failed':
      case 'interrupted':
      case 'rate_limited':
        return p.status
      case 'aborted':
      case 'cancelled':
        return 'interrupted'
      case 'error':
        return 'failed'
    }
  } catch {
    // 损坏的响应项不能覆盖仍然有效的用量记录。
  }
}

/** 只取每次响应的 usage。旧版本只有 token_count，用累计值去掉工具返回后重发的通知。 */
async function readCalls(file: string, threadId: string): Promise<RecordedCall[]> {
  const responses: RecordedCall[] = []
  const fallback: RecordedCall[] = []
  try {
    for (const lines of rolloutBlocks(file, 'tokens')) {
      for (const [index, line] of lines.entries()) {
        if (!line.includes('"token_usage_record"') && !line.includes('"token_count"')) continue
        try {
          const row = object(JSON.parse(line))
          const p = object(row.payload)
          const at = Date.parse(string(row.timestamp))
          if (!Number.isFinite(at)) continue
          if (row.type === 'token_usage_record') {
            if (p.thread_id && p.thread_id !== threadId) continue
            const key = string(p.response_id)
            if (key && p.usage) {
              const outcome = responseOutcome(lines[index - 1], p.turn_id)
              responses.push({ key, model: string(p.model), at, ...rolloutCounts(p.usage), outcome })
            }
          } else if (row.type === 'event_msg' && p.type === 'token_count') {
            const info = object(p.info)
            if (!info.last_token_usage || !info.total_token_usage) continue
            const key = JSON.stringify(rolloutCounts(info.total_token_usage))
            fallback.push({ key, model: '', at, ...rolloutCounts(info.last_token_usage) })
          }
        } catch {
          // 正在追加的半行，最终还要逐项核对整轮用量。
        }
      }
      await yieldTurn()
    }
  } catch {
    return []
  }
  return responses.length ? responses : fallback
}

/** 分叉、恢复时多段 rollout 可能带有相同响应，按响应 ID 去重，不缓存对话正文。 */
export async function codexUsageCalls(home: string, threadId: string): Promise<RecordedCall[]> {
  const calls = new Map<string, RecordedCall>()
  for (const file of rolloutsOf(home, threadId)) {
    const rows = await cachedFile(file, 'requests:' + file, () => readCalls(file, threadId))
    for (const row of rows ?? []) {
      if (!row.input && !row.output && !row.cacheRead && !row.cacheWrite) continue
      if (!calls.has(row.key)) calls.set(row.key, row)
    }
  }
  return [...calls.values()].sort((a, b) => a.at - b.at)
}

/** 主线程 rollout 里派过的子智能体：子线程 id → 派它时报的模型 */
function childThreads(lines: Iterable<string>): Map<string, string> {
  const out = new Map<string, string>()
  for (const line of lines) {
    if (!line.includes('SubAgentActivity')) continue
    try {
      const item = object(object(object(JSON.parse(line)).payload).item)
      const id = string(item.agent_thread_id)
      if (id && item.type === 'SubAgentActivity') out.set(id, string(item.model) || out.get(id) || '')
    } catch {
      // 半行（正在写）
    }
  }
  return out
}

/**
 * 一个子线程 rollout 的用量（docs/ui/subagent-all-engines.md §3）：最后一条 token_count 的累计值，
 * 「最后一次请求」是累计值最后一次变化时的 last_token_usage（工具结果后面还会再报一条累计没变的，不算），
 * 用时从它之前最后一条输入（工具结果、用户消息）算起；模型取最近的 turn_context
 */
export function codexChildUsage(text: string | Iterable<string>, fallbackModel = ''): SubagentUsage | null {
  let total: unknown = null
  let totalKey = ''
  let last: { raw: unknown; at: number; start: number } | null = null
  let model = ''
  let inputAt = 0
  for (const line of typeof text === 'string' ? text.split('\n') : text) {
    if (!line) continue
    const token = line.includes('"token_count"'),
      context = line.includes('"turn_context"'),
      input = line.includes('_call_output"') || line.includes('"role":"user"')
    if (!token && !context && !input) continue
    try {
      const entry = object(JSON.parse(line)),
        payload = object(entry.payload),
        at = Date.parse(string(entry.timestamp)) || 0
      if (entry.type === 'turn_context' && string(payload.model)) model = string(payload.model)
      else if (entry.type === 'response_item' && input) inputAt = at || inputAt
      else if (entry.type === 'event_msg' && payload.type === 'token_count') {
        const info = object(payload.info)
        const key = JSON.stringify(info.total_token_usage ?? null)
        if (info.total_token_usage && key !== totalKey) {
          total = info.total_token_usage
          totalKey = key
          last = { raw: info.last_token_usage, at, start: inputAt }
        }
      }
    } catch {
      // 半行（正在写）
    }
  }
  if (!total) return null
  const sum = rolloutCounts(total),
    name = model || fallbackModel
  const usage: SubagentUsage = {
    model: name,
    input: sum.input,
    output: sum.output,
    cacheRead: sum.cacheRead,
    cacheWrite: sum.cacheWrite,
  }
  if (last?.at && last.raw) {
    const one = rolloutCounts(last.raw)
    usage.last = {
      at: last.at,
      model: name,
      input: one.input,
      output: one.output,
      cacheRead: one.cacheRead,
      cacheWrite: one.cacheWrite,
      ms: last.start && last.at >= last.start ? last.at - last.start : null,
    }
  }
  return usage
}

/** 终端模式里看一眼上下文占用（docs/ui/tui-toggle.md §13.2）：只读最新一段 rollout 的末尾 */
const CONTEXT_TAIL = 256 * 1024

/** since：末尾这一段不够长、开头还在 since 之后时往前多读，最多 MAX_TAIL */
const MAX_TAIL = 64 * 1024 * 1024
const firstTime = (text: string): number => Date.parse(/"timestamp":"([^"]+)"/.exec(text)?.[1] ?? '') || 0

function rolloutTail(codexHome: string, threadId: string, since = Infinity, want = CONTEXT_TAIL): string | null {
  const file = rolloutsOf(codexHome, threadId).at(-1)
  if (!file) return null
  try {
    const fd = openSync(file, 'r')
    try {
      const size = statSync(file).size,
        start = Math.max(0, size - want),
        buf = Buffer.alloc(size - start)
      readSync(fd, buf, 0, buf.length, start)
      const text = buf.toString('utf8')
      // 第一行可能被切开：从下一行开始看
      if (start > 0 && want < MAX_TAIL && firstTime(text.slice(text.indexOf('\n'))) >= since)
        return rolloutTail(codexHome, threadId, since, want * 4)
      return text
    } finally {
      closeSync(fd)
    }
  } catch {
    return null
  }
}

/** 全部 rollout 的大小：没变就不用重扫子智能体 */
export function rolloutStamp(codexHome: string, threadId: string): string {
  return rolloutsOf(codexHome, threadId)
    .map(file => {
      try {
        return statSync(file).size
      } catch {
        return 0
      }
    })
    .join()
}

/** 恢复线程时会连写几条设置（先是空强度，几十毫秒后才是真的）：这段时间里最后一条才算启动时的 */
const SETTINGS_SETTLE = 3000

/**
 * since（切到终端）之后线程一开始用的模型、强度（docs/ui/tui-toggle.md §13.1）：会话是「跟随默认」时拿它当比较的基准。
 * 启动时强度是空的，看第一轮实际用的；第一轮还没开始时 effort 为 undefined（还不知道）。
 * since 之后没写过设置、也没开始过一轮返回 null：thread/read 报的还是切过去之前的
 */
export function codexStartSettings(
  codexHome: string,
  threadId: string,
  since: number,
): { model: string | null; effort: string | null | undefined } | null {
  let first = 0
  let found: ReturnType<typeof codexStartSettings> = null
  for (const line of rolloutTail(codexHome, threadId, since)?.split('\n') ?? []) {
    if (!line.includes('"thread_settings_applied"') && !line.includes('"turn_context"')) continue
    try {
      const entry = object(JSON.parse(line)),
        payload = object(entry.payload),
        at = Date.parse(string(entry.timestamp)) || 0
      if (at < since) continue
      if (entry.type === 'turn_context') {
        found ??= { model: string(payload.model) || null, effort: undefined }
        if (found.effort === undefined) found.effort = string(payload.effort) || null
        break
      }
      if (payload.type !== 'thread_settings_applied') continue
      first ||= at
      if (at > first + SETTINGS_SETTLE) continue
      const settings = object(payload.thread_settings)
      found = { model: string(settings.model) || null, effort: string(settings.reasoning_effort) || undefined }
    } catch {
      // 半行
    }
  }
  return found
}

/**
 * 最新一段 rollout 末尾最后一条 token_count 的「最后一次请求」：占用按会话进程的算法（last.total），
 * 窗口用它报的 model_context_window，模型取末尾最近的 turn_context（没有为 null）。末尾没有 token_count 返回 null
 */
export function codexTailContext(
  codexHome: string,
  threadId: string,
): Pick<ContextWindow, 'model' | 'used' | 'window' | 'input' | 'cacheRead' | 'cacheWrite' | 'output'> | null {
  const text = rolloutTail(codexHome, threadId)
  if (text === null) return null
  let model: string | null = null
  let found: ReturnType<typeof codexTailContext> = null
  // 第一行可能被切开，解析失败跳过
  for (const line of text.split('\n')) {
    if (!line.includes('"token_count"') && !line.includes('"turn_context"')) continue
    try {
      const entry = object(JSON.parse(line)),
        payload = object(entry.payload)
      if (entry.type === 'turn_context' && string(payload.model)) model = string(payload.model)
      else if (entry.type === 'event_msg' && payload.type === 'token_count') {
        const info = object(payload.info)
        if (!info.last_token_usage) continue
        const one = rolloutCounts(info.last_token_usage),
          window = info.model_context_window
        found = {
          model,
          used: one.total || null,
          window: typeof window === 'number' && window > 0 ? window : null,
          input: one.input,
          cacheRead: one.cacheRead,
          cacheWrite: one.cacheWrite,
          output: one.output,
        }
      }
    } catch {
      // 半行
    }
  }
  return found && { ...found, model: found.model ?? model }
}

/** 每个子智能体（子线程）花掉的量，键是子线程 id（AgentRun.id）；追踪面板算花费用。接着跑过的子线程按最后一段的累计 */
export function loadCodexSubagentUsage(codexHome: string, threadId: string): Record<string, SubagentUsage> {
  const children = new Map<string, string>()
  for (const file of rolloutsOf(codexHome, threadId))
    for (const [id, model] of cachedRead(file, childThreads, true) ?? [])
      children.set(id, model || children.get(id) || '')
  const out: Record<string, SubagentUsage> = {}
  for (const [id, model] of children) {
    let best: SubagentUsage | null = null
    for (const file of rolloutsOf(codexHome, id)) best = cachedRead(file, text => codexChildUsage(text, model)) ?? best
    if (best) out[id] = best
  }
  return out
}
