import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { setImmediate as yieldTurn } from 'node:timers/promises'
import type { AgentRun, AgentRuns, ContextWindow, EngineEvent, SubagentUsage, UsageCall } from '@pixelsky/protocol'
import { array, object, string } from './process'
import { rolloutCounts, type CodexDispatch } from './rollout-index'
import { fileStamp, readRollouts, readRolloutsAsync, type Rollouts } from './rollout-reader'
export { rolloutCounts, type CodexDispatch, codexChildUsage } from './rollout-index'
export { codexScanStats } from './rollout-reader'
import { CodexTranslator, interruptedAgent, pendingAgent } from './translate'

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
const REQUEST = Buffer.from('"token_usage_record"')
const COUNT = Buffer.from('"token_count"')
const RESPONSE_ITEM = Buffer.from('"response_item"')
const ITEM_COMPLETED = Buffer.from('"item_completed"')
const STATUS = Buffer.from('"status"')
function* tokenBlocks(file: string): Generator<string[]> {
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
          // 响应项与用量之间可能插入工具完成通知。遇到新输入、其他事件或超大行就断开关联。
          const request = row.includes(REQUEST)
          if (request && previousItem) lines.push(previousItem)
          if (request || row.includes(COUNT)) lines.push(row.toString('utf8'))
          if (!row.includes(ITEM_COMPLETED))
            previousItem = row.includes(RESPONSE_ITEM) && row.includes(STATUS) ? row.toString('utf8') : undefined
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

/** since：终端模式里还开着（docs/ui/tui-toggle.md §13.3），切过去之后派的没结束就是在跑 */
export function loadCodexRunsAsync(
  codexHome: string,
  threadId: string,
  since?: number,
  pending?: Map<string, string>,
): Promise<AgentRuns> {
  return readRolloutsAsync(runsFor(codexHome, threadId, since, pending))
}

export function loadCodexRuns(codexHome: string, threadId: string): AgentRuns {
  return readRollouts(runsFor(codexHome, threadId))
}

function* runsFor(
  home: string,
  threadId: string,
  since = Infinity,
  pending?: Map<string, string>,
): Rollouts<AgentRuns> {
  const agents = new Map<string, AgentRun>()
  const translator = new CodexTranslator((_: EngineEvent) => {}, undefined, agents)
  function accept(lines: string[]) {
    for (const line of lines) {
      let entry: unknown
      try {
        entry = JSON.parse(line)
      } catch {
        continue
      }
      const payload = object(object(entry).payload),
        item = object(payload.item)
      if (object(entry).type !== 'event_msg' || payload.type !== 'item_completed') continue
      // v1 用 CollabAgentToolCall，派出后主线程可能没再 wait。恢复时从子线程末尾补真实结果。
      if (item.type === 'CollabAgentToolCall') {
        const ids = array(item.receiver_thread_ids)
          .map(string)
          .filter(id => id && (item.tool === 'spawn_agent' || agents.has(id)))
        if (!ids.length) continue
        const states = object(item.agents_states)
        translator.item(
          {
            ...item,
            type: 'collabAgentToolCall',
            receiverThreadIds: ids,
            agentsStates: Object.fromEntries(
              ids.map(id => {
                const status = states[id]
                return [id, { status: string(status) || Object.keys(object(status))[0] }]
              }),
            ),
          },
          true,
          false,
        )
        for (const id of ids) {
          const agent = agents.get(id)
          if (agent && item.tool === 'spawn_agent' && typeof payload.started_at_ms === 'number')
            agents.set(id, { ...agent, startedAt: payload.started_at_ms })
        }
        continue
      }
      if (item.type !== 'SubAgentActivity') continue
      const startedAt =
          typeof payload.started_at_ms === 'number'
            ? payload.started_at_ms
            : Date.parse(string(object(entry).timestamp)) || null,
        agentId = string(item.agent_thread_id),
        prior = agents.get(agentId)
      translator.subagent(
        {
          id: item.id,
          kind: item.kind,
          status: item.status,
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
        startedAt: begun,
        lastAt: item.kind === 'interacted' ? startedAt : prior?.lastAt,
        durationMs:
          item.kind === 'interacted'
            ? (prior?.durationMs ?? 0)
            : agent.state === 'running'
              ? 0
              : Math.max(0, startedAt - begun),
      })
    }
  }

  for (const file of rolloutsOf(home, threadId, true)) {
    const index = yield file
    // 轮询必须在下一次重试失败的读取，不能把未读到的状态标成已确认。
    if (!index && pending) throw new Error('Codex 主线程记录暂时不可读')
    if (index) accept(index.activities)
  }
  for (const agent of agents.values()) {
    // interacted 可能只是发消息，也可能启动新一轮。旧的完成通知不能替新一轮收尾。
    if (!pendingAgent(agent) && agent.lastAt === undefined) continue
    const stamp = pending && rolloutStamp(home, agent.id)
    const latest = yield* childOutcome(home, agent, !!pending)
    if (latest.startedAt < since) agents.set(agent.id, interruptedAgent(latest))
    else {
      if (stamp !== undefined && pendingAgent(latest)) pending?.set(agent.id, stamp)
      agents.set(agent.id, latest)
    }
  }
  return { workflows: [], agents: [...agents.values()] }
}

/** 找过的 rollout 文件：目录树大，按线程记下，隔一会儿才重找（接着跑的线程会多出新的一段） */
const rolloutLists = new Map<string, { at: number; files: string[]; dirTime: string }>()
const ROLLOUT_RESCAN_MS = 60_000
const LIST_CACHE = 512

function rolloutsOf(codexHome: string, threadId: string, watch = false): string[] {
  const now = Date.now()
  const key = codexHome + '|' + threadId
  const hit = rolloutLists.get(key)
  // 终端里的线程可能在同一天新开一段。目录未变时继续复用清单。
  const dirTime = (files: string[]): string => {
    if (!files.length) return ''
    const latest = dirname(files.at(-1)!)
    const today = new Date(now)
    const current = join(
      codexHome,
      'sessions',
      String(today.getFullYear()),
      String(today.getMonth() + 1).padStart(2, '0'),
      String(today.getDate()).padStart(2, '0'),
    )
    return [...new Set([latest, current])]
      .map(dir => {
        const stat = statSync(dir, { bigint: true, throwIfNoEntry: false })
        return stat && fileStamp(stat)
      })
      .join()
  }
  if (hit && hit.files.length && now - hit.at < ROLLOUT_RESCAN_MS && (!watch || hit.dirTime === dirTime(hit.files)))
    return hit.files
  const files = findCodexRollouts(codexHome, threadId)
  rolloutLists.delete(key)
  rolloutLists.set(key, { at: now, files, dirTime: dirTime(files) })
  while (rolloutLists.size > LIST_CACHE) rolloutLists.delete(rolloutLists.keys().next().value!)
  return files
}

/** 读过的文件：大小和修改时间没变就用上次的结果 */
const parsed = new Map<string, { size: number; mtimeMs: number; value: unknown }>()
const PARSED_CACHE = 2048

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

export function codexDispatches(home: string, parent: string, agentId: string): Promise<CodexDispatch[]> {
  return readRolloutsAsync(messagesFor(home, parent, agentId))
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
    for (const lines of tokenBlocks(file)) {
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

function* messagesFor(home: string, parent: string, agentId: string): Rollouts<CodexDispatch[]> {
  const messages = new Map<string, CodexDispatch>()
  for (const file of rolloutsOf(home, parent, true)) {
    const index = yield file
    if (index)
      for (const message of index.sent.values())
        if (message.agentId === agentId) messages.set(message.id, { ...message })
  }
  return [...messages.values()].sort((a, b) => a.createdAt - b.createdAt)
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

/** 主线程没有等到结果时，只看子线程最后一轮。早一轮的完成不能算给后来的追加任务。 */
function* childOutcome(home: string, agent: AgentRun, live: boolean): Rollouts<AgentRun> {
  const file = rolloutsOf(home, agent.id, true).at(-1)
  if (!file) return agent
  const index = yield file
  if (!index && live) throw new Error('Codex 子线程记录暂时不可读')
  const outcome = index?.outcome
  if (!outcome || (agent.lastAt !== undefined && outcome.at < agent.lastAt && !pendingAgent(agent))) return agent
  if (outcome.type === 'task_started') return { ...agent, state: 'running', durationMs: 0 }
  return {
    ...agent,
    state: outcome.type === 'task_complete' ? 'completed' : 'interrupted',
    durationMs: outcome.at > agent.startedAt ? outcome.at - agent.startedAt : agent.durationMs,
  }
}

/** 父日志没有变化时只看未结束的子线程。先记签名再读，读的过程中又追加的内容下次还能发现。 */
export function refreshCodexChildren(
  home: string,
  pending: Map<string, string>,
  runs: AgentRuns,
): Promise<AgentRuns | null> {
  return readRolloutsAsync(refreshChildren(home, pending, runs))
}

function* refreshChildren(home: string, pending: Map<string, string>, runs: AgentRuns): Rollouts<AgentRuns | null> {
  let changed = false
  const agents = [...runs.agents]
  for (const [i, agent] of agents.entries()) {
    const old = pending.get(agent.id)
    if (old === undefined) continue
    const stamp = rolloutStamp(home, agent.id)
    if (stamp === old) continue
    const next = yield* childOutcome(home, agent, true)
    if (pendingAgent(next)) pending.set(agent.id, stamp)
    else pending.delete(agent.id)
    if (next.state !== agent.state) changed = true
    agents[i] = next
  }
  return changed ? { workflows: [], agents } : null
}

/** 文件被替换或等长改写时也要重读。 */
export function rolloutStamp(codexHome: string, threadId: string): string {
  return rolloutsOf(codexHome, threadId, true)
    .map(file => {
      try {
        return basename(file) + ':' + fileStamp(statSync(file, { bigint: true }))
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

/** 每个子智能体花掉的量，键是子线程 id。接着跑过的子线程按最后一段的累计，不能把各段再相加。 */
function* usageFor(codexHome: string, threadId: string): Rollouts<Record<string, SubagentUsage>> {
  const children = new Map<string, string>()
  for (const file of rolloutsOf(codexHome, threadId, true)) {
    const index = yield file
    if (index) for (const [id, model] of index.children) children.set(id, model || children.get(id) || '')
  }
  const out: Record<string, SubagentUsage> = {}
  for (const [id, model] of children) {
    for (const file of rolloutsOf(codexHome, id, true)) {
      const usage = (yield file)?.usage(model)
      if (usage) out[id] = usage
    }
  }
  return out
}

export function loadCodexSubagentUsage(codexHome: string, threadId: string): Record<string, SubagentUsage> {
  return readRollouts(usageFor(codexHome, threadId))
}

export function loadCodexSubagentUsageAsync(
  codexHome: string,
  threadId: string,
  signal?: AbortSignal,
): Promise<Record<string, SubagentUsage>> {
  return readRolloutsAsync(usageFor(codexHome, threadId), signal)
}
