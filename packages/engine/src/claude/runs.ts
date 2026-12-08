// 智能体追踪的数据（docs/engines.md §15.4，参考 JuCode claude/runs.rs）：
// 运行中从 system/task_* 实时更新；重新打开的会话从 Claude Code 保存的文件读出以前的：
//   <会话目录>/workflows/*.json                 每次多智能体编排的结果
//   <会话目录>.jsonl 里 Agent 工具的结果         子智能体的模型和总数
//   <会话目录>/subagents/agent-<id>.jsonl       子智能体自己的对话
//   <会话目录>/subagents/workflows/<run>/agent-<id>.jsonl   编排里智能体的对话
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { AgentRun, AgentRuns, Item, ModelTurnUsage, SubagentUsage, WorkflowRun } from '@pixelsky/protocol'
import { completeToolItem, toolItem } from './tools'
import { obj, num, str } from './shape'

type Msg = Record<string, unknown>
const arr = (v: unknown): Msg[] => (Array.isArray(v) ? (v as Msg[]) : [])

/** 会话记录文件最多读这么大（太大的跳过，避免卡住主进程） */
const MAX_FILE = 64 * 1024 * 1024
/** 子智能体会话最多给这么多条 */
const TRANSCRIPT_ITEMS = 600

function emptyAgent(): AgentRun {
  return {
    id: '',
    label: '',
    type: '',
    model: '',
    state: '',
    startedAt: 0,
    durationMs: 0,
    tokens: 0,
    toolCalls: 0,
    phase: null,
    prompt: '',
    result: '',
    toolUseId: null,
  }
}

/** workflow_progress 里的一个智能体 */
function workflowAgent(item: Msg): AgentRun {
  return {
    ...emptyAgent(),
    id: str(item.agentId),
    label: str(item.label),
    model: str(item.model),
    state: str(item.state),
    startedAt: num(item.startedAt),
    durationMs: num(item.durationMs),
    tokens: num(item.tokens),
    toolCalls: num(item.toolCalls),
    phase: typeof item.phaseIndex === 'number' ? item.phaseIndex : null,
    prompt: str(item.promptPreview),
    result: str(item.resultPreview) || str(item.error),
  }
}

function phasesAndAgents(progress: unknown): Pick<WorkflowRun, 'phases' | 'agents'> {
  const items = arr(progress)
  return {
    phases: items.filter(i => i.type === 'workflow_phase').map(i => ({ index: num(i.index), title: str(i.title) })),
    agents: items.filter(i => i.type === 'workflow_agent').map(workflowAgent),
  }
}

/**
 * 读会话记录文件的每一行。keep：先用整行字符串判断要不要这一行，不要的不 JSON.parse
 * （记录里带图片的行很大，解析一遍白白花时间和内存）
 */
function readRows(file: string, keep?: (line: string) => boolean): Msg[] {
  try {
    if (statSync(file).size > MAX_FILE) return []
    return readFileSync(file, 'utf8')
      .split('\n')
      .flatMap(line => {
        if (!line.trim() || (keep && !keep(line))) return []
        try {
          return [JSON.parse(line) as Msg]
        } catch {
          return []
        }
      })
  } catch {
    return []
  }
}

/** 子智能体的帧最多隔这么久才更新一次 lastAt 并推快照 */
const TOUCH_GAP = 5_000

export class Runs {
  private workflows: WorkflowRun[] = []
  private agents: AgentRun[] = []

  snapshot(): AgentRuns {
    return { workflows: this.workflows.map(w => ({ ...w })), agents: this.agents.map(a => ({ ...a })) }
  }

  get empty(): boolean {
    return this.workflows.length === 0 && this.agents.length === 0
  }

  /** task_started：多智能体编排或子智能体开始；其他任务类型返回 false */
  started(frame: Msg): boolean {
    const id = str(frame.task_id)
    const kind = str(frame.task_type)
    const toolUseId = str(frame.tool_use_id) || null
    if (kind === 'local_workflow') {
      this.workflows = this.workflows.filter(w => w.id !== id)
      this.workflows.push({
        id,
        name: str(frame.workflow_name),
        description: str(frame.description),
        status: 'running',
        startedAt: Date.now(),
        durationMs: 0,
        tokens: 0,
        toolCalls: 0,
        phases: [],
        agents: [],
        toolUseId,
      })
      return true
    }
    if (kind === 'local_agent') {
      // 接着跑同一个子智能体（SendMessage）时这一帧可能不带工具调用：留着原来派出它的那次
      const before = this.agents.find(a => a.id === id)?.toolUseId ?? null
      this.agents = this.agents.filter(a => a.id !== id)
      this.agents.push({
        ...emptyAgent(),
        id,
        label: str(frame.description),
        type: str(frame.subagent_type),
        state: 'running',
        startedAt: Date.now(),
        lastAt: Date.now(),
        prompt: str(frame.prompt),
        toolUseId: toolUseId ?? before,
      })
      return true
    }
    return false
  }

  /** task_progress：编排的完整智能体列表，或子智能体的用量 */
  progress(frame: Msg): boolean {
    const id = str(frame.task_id)
    const usage = obj(frame.usage)
    const w = this.workflows.find(x => x.id === id)
    if (w) {
      if (frame.workflow_progress !== undefined && frame.workflow_progress !== null)
        Object.assign(w, phasesAndAgents(frame.workflow_progress))
      w.tokens = num(usage.total_tokens) || w.tokens
      w.toolCalls = num(usage.tool_uses) || w.toolCalls
      w.durationMs = num(usage.duration_ms) || w.durationMs
      return true
    }
    const a = this.agents.find(x => x.id === id)
    if (a) {
      a.lastAt = Date.now()
      a.tokens = num(usage.total_tokens) || a.tokens
      a.toolCalls = num(usage.tool_uses) || a.toolCalls
      a.durationMs = num(usage.duration_ms) || a.durationMs
      if (str(frame.summary)) a.result = str(frame.summary)
      return true
    }
    return false
  }

  /**
   * 子智能体流出的一帧（回复、工具调用、工具结果）：记下最近有动静的时间。
   * 每帧都推快照太密，离上次记下不到 TOUCH_GAP 的只返回 false，不推
   */
  touch(toolUseId: string, now = Date.now()): boolean {
    const a = toolUseId ? this.agents.find(x => x.toolUseId === toolUseId && x.state === 'running') : undefined
    if (!a || now - (a.lastAt ?? 0) < TOUCH_GAP) return false
    a.lastAt = now
    return true
  }

  /** task_notification：结束 */
  finished(frame: Msg): boolean {
    const id = str(frame.task_id)
    const usage = obj(frame.usage)
    const run: WorkflowRun | AgentRun | undefined =
      this.workflows.find(x => x.id === id) ?? this.agents.find(x => x.id === id)
    if (!run) return false
    const status = str(frame.status) || 'completed'
    if ('phases' in run) run.status = status
    else {
      run.state = status
      if (str(frame.summary)) run.result = str(frame.summary)
    }
    if (Object.keys(usage).length > 0) {
      run.tokens = num(usage.total_tokens)
      run.toolCalls = num(usage.tool_uses)
      run.durationMs = num(usage.duration_ms)
    }
    return true
  }

  /** Agent 工具的结果（tool_use_result）：补上子智能体的模型和总数 */
  agentResult(result: Msg): boolean {
    const a = this.agents.find(x => x.id === str(result.agentId))
    if (!a) return false
    if (str(result.resolvedModel)) a.model = str(result.resolvedModel)
    if (typeof result.totalTokens === 'number') {
      a.tokens = result.totalTokens
      a.toolCalls = num(result.totalToolUseCount)
      a.durationMs = num(result.totalDurationMs)
      a.state = 'completed'
    }
    return true
  }

  /** 进程关掉时还在跑的标成已停止 */
  stopAll(): boolean {
    let changed = false
    for (const w of this.workflows) {
      if (w.status === 'running') {
        w.status = 'stopped'
        changed = true
      }
    }
    for (const a of this.agents) {
      if (a.state === 'running') {
        a.state = 'stopped'
        changed = true
      }
    }
    return changed
  }

  /** 把以前保存的放在实时数据前面（同 id 以实时的为准） */
  seed(saved: AgentRuns): void {
    const liveW = new Set(this.workflows.map(w => w.id))
    const liveA = new Set(this.agents.map(a => a.id))
    this.workflows = [...saved.workflows.filter(w => !liveW.has(w.id)), ...this.workflows]
    this.agents = [...saved.agents.filter(a => !liveA.has(a.id)), ...this.agents]
  }
}

/**
 * loadSavedRuns 只用到三类行：带 toolUseResult 的（启动编排的结果、Agent 工具的结果和总数），
 * 含 Agent / Task 工具调用的 assistant 行（取说明和任务），以及后台任务结束的通知（后台子智能体的状态和总数）。
 * 其余行（普通对话、图片）不用解析。这里按子串粗筛，宁可多放进来：改动 loadSavedRuns 读的字段时要同步这里
 */
const TASK_NOTE = '<task-notification>'

const savedRunsRow = (line: string): boolean =>
  line.includes('toolUseResult') ||
  line.includes('"Agent"') ||
  line.includes('"Task"') ||
  (line.includes('queue-operation') && line.includes(TASK_NOTE))

/** 通知里的一个字段（<name>值</name>） */
const noteField = (text: string, name: string): string => new RegExp(`<${name}>([^<]*)</${name}>`).exec(text)?.[1] ?? ''

/**
 * 后台任务结束的通知（按任务 id，同一个任务通知过几次的取最后一次）：后台子智能体的 Agent 工具结果只说「已在后台启动」，
 * 状态和总数在这里。通知进队列时记一行 queue-operation，内容是 <task-notification>…</task-notification>
 */
function taskNotes(rows: readonly Msg[]): Map<string, { status: string; tokens: number; tools: number; ms: number }> {
  const out = new Map<string, { status: string; tokens: number; tools: number; ms: number }>()
  for (const row of rows) {
    if (row.type !== 'queue-operation' || row.operation !== 'enqueue') continue
    const text = str(row.content)
    if (!text.startsWith(TASK_NOTE)) continue
    // 开头几个字段在结果正文前面，用量在正文后面：分开取，正文里写了同名标签也不会取错
    const body = text.indexOf('<result>')
    const head = body < 0 ? text : text.slice(0, body)
    const id = noteField(head, 'task-id')
    if (!id) continue
    const usage = text.slice(Math.max(0, text.lastIndexOf('<usage>')))
    out.set(id, {
      status: noteField(head, 'status') || 'completed',
      tokens: Number(noteField(usage, 'subagent_tokens')) || 0,
      tools: Number(noteField(usage, 'tool_uses')) || 0,
      ms: Number(noteField(usage, 'duration_ms')) || 0,
    })
  }
  return out
}

/** 从 Claude Code 保存的文件读出以前的编排和子智能体（sessionDir 是 <会话 id> 目录，旁边是 <会话 id>.jsonl） */
export function loadSavedRuns(sessionDir: string): AgentRuns {
  const workflows: WorkflowRun[] = []
  const wfDir = join(sessionDir, 'workflows')
  let names: string[] = []
  try {
    names = readdirSync(wfDir).filter(n => n.endsWith('.json'))
  } catch {
    // 没有编排
  }
  for (const n of names) {
    let w: Msg
    try {
      w = JSON.parse(readFileSync(join(wfDir, n), 'utf8')) as Msg
    } catch {
      continue
    }
    workflows.push({
      id: str(w.taskId),
      name: str(w.workflowName),
      description: str(w.summary),
      status: str(w.status) || 'completed',
      startedAt: num(w.startTime),
      durationMs: num(w.durationMs),
      tokens: num(w.totalTokens),
      toolCalls: num(w.totalToolCalls),
      toolUseId: null,
      ...phasesAndAgents(w.workflowProgress),
    })
  }

  const rows = readRows(`${sessionDir}.jsonl`, savedRunsRow)
  // 启动编排的 Workflow 工具调用（按任务 id 对应）
  for (const row of rows) {
    const launched = obj(row.toolUseResult)
    if (launched.taskType !== 'local_workflow') continue
    const call = str(obj(arr(obj(row.message).content)[0]).tool_use_id)
    const w = workflows.find(x => x.id === str(launched.taskId))
    if (w && call) w.toolUseId = call
  }
  workflows.sort((a, b) => a.startedAt - b.startedAt)

  // Agent 工具调用，以及带总数的结果
  const labels = new Map<string, { label: string; type: string; prompt: string }>()
  const agents: AgentRun[] = []
  const notes = taskNotes(rows)
  // 后台子智能体：先记下，磁盘上有它自己的记录时按记录补（更全），没有记录才用结束的通知
  const async: AgentRun[] = []
  for (const row of rows) {
    const result = obj(row.toolUseResult)
    for (const block of arr(obj(row.message).content)) {
      if (block.type === 'tool_use' && (block.name === 'Agent' || block.name === 'Task')) {
        const input = obj(block.input)
        labels.set(str(block.id), {
          label: str(input.description),
          type: str(input.subagent_type),
          prompt: str(input.prompt),
        })
      }
      if (block.type !== 'tool_result') continue
      // 后台子智能体：结果只说「已在后台启动」，没有总数；状态和总数看它结束的通知，没通知过的是没跑完就停了
      const launched = result.isAsync === true || result.status === 'async_launched'
      if (!launched && typeof result.totalTokens !== 'number') continue
      const id = str(result.agentId)
      if (!id || agents.some(a => a.id === id) || async.some(a => a.id === id)) continue
      const call = str(block.tool_use_id)
      const meta = labels.get(call) ?? { label: '', type: '', prompt: '' }
      if (launched) {
        const note = notes.get(id)
        async.push({
          ...emptyAgent(),
          id,
          label: meta.label || str(result.description),
          type: meta.type,
          prompt: (meta.prompt || str(result.prompt)).slice(0, 400),
          model: str(result.resolvedModel),
          state: note?.status ?? 'stopped',
          startedAt: Date.parse(str(row.timestamp)) || 0,
          durationMs: note?.ms ?? 0,
          tokens: note?.tokens ?? 0,
          toolCalls: note?.tools ?? 0,
          toolUseId: call || null,
        })
        continue
      }
      const duration = num(result.totalDurationMs)
      const ended = Date.parse(str(row.timestamp)) || 0
      agents.push({
        ...emptyAgent(),
        id,
        label: meta.label,
        type: meta.type,
        prompt: meta.prompt.slice(0, 400),
        model: str(result.resolvedModel),
        state: str(result.status) || 'completed',
        startedAt: ended ? Math.max(0, ended - duration) : 0,
        durationMs: duration,
        tokens: num(result.totalTokens),
        toolCalls: num(result.totalToolUseCount),
        toolUseId: call || null,
      })
    }
  }
  // 结果里没带总数的（后台跑的、用 SendMessage 接着用的、技能分叉出来的）：按磁盘上它自己的记录补上
  const launched = new Map<string, { label: string; type: string; prompt: string; call: string }>()
  for (const row of rows) {
    const result = obj(row.toolUseResult)
    const id = str(result.agentId)
    if (!id || launched.has(id)) continue
    const call = str(arr(obj(row.message).content).find(b => b.type === 'tool_result')?.tool_use_id)
    const skill = str(result.commandName)
    launched.set(id, { ...(labels.get(call) ?? { label: skill ? `/${skill}` : '', type: '', prompt: '' }), call })
  }
  for (const { id, file, workflow } of agentFiles(sessionDir)) {
    if (workflow || agents.some(a => a.id === id)) continue
    const sum = summarizeAgentFile(file)
    if (!sum) continue
    const from = launched.get(id)
    const u = sum.usage
    agents.push({
      ...emptyAgent(),
      id,
      label: from?.label || sum.task.split('\n')[0].slice(0, 80),
      type: sum.type || from?.type || '',
      prompt: (from?.prompt || sum.task).slice(0, 400),
      model: u.model,
      state: sum.done ? 'completed' : 'stopped',
      startedAt: sum.startedAt,
      durationMs: sum.activeMs,
      tokens: u.input + u.output + u.cacheRead + u.cacheWrite,
      toolCalls: sum.toolCalls,
      toolUseId: from?.call || null,
    })
  }
  for (const a of async) if (!agents.some(x => x.id === a.id)) agents.push(a)
  agents.sort((a, b) => a.startedAt - b.startedAt)
  return { workflows, agents }
}

/** 会话目录下所有子智能体的记录文件（直接派的，和编排里的） */
function agentFiles(sessionDir: string): { id: string; file: string; workflow: boolean }[] {
  const out: { id: string; file: string; workflow: boolean }[] = []
  const scan = (dir: string, workflow: boolean): void => {
    let names: string[]
    try {
      names = readdirSync(dir)
    } catch {
      return
    }
    for (const n of names) {
      const id = /^agent-([A-Za-z0-9]+)\.jsonl$/.exec(n)?.[1]
      if (id) out.push({ id, file: join(dir, n), workflow })
    }
  }
  const root = join(sessionDir, 'subagents')
  scan(root, false)
  try {
    for (const run of readdirSync(join(root, 'workflows'))) scan(join(root, 'workflows', run), true)
  } catch {
    // 没有编排目录
  }
  return out
}

interface AgentFileSummary {
  usage: SubagentUsage
  type: string
  toolCalls: number
  startedAt: number
  /** 干活的时间：相邻两行隔了 5 分钟以上的不算（接着用之前的空档） */
  activeMs: number
  task: string
  /** 最后一行是不带工具调用的回复 */
  done: boolean
}
const IDLE_GAP = 5 * 60_000
const summaries = new Map<string, { size: number; mtimeMs: number; summary: AgentFileSummary }>()
const SUMMARY_CACHE = 2048

/** 从一个子智能体的记录里加出用量、工具次数、起止时间；同一条回复分几行写时用量只算一次 */
function summarizeAgentFile(file: string): AgentFileSummary | null {
  let stat: { size: number; mtimeMs: number }
  try {
    stat = statSync(file)
  } catch {
    return null
  }
  const hit = summaries.get(file)
  if (hit && hit.size === stat.size && hit.mtimeMs === stat.mtimeMs) return hit.summary
  const rows = readRows(file)
  if (!rows.length) return null
  const usage: SubagentUsage = { model: '', input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
  const perMessage = new Map<string, Msg>()
  const tools = new Set<string>()
  let task = ''
  let startedAt = 0
  let last = 0
  let activeMs = 0
  let done = false
  // 最后一次请求：同一条回复（message.id 相同）分几行写时取最后一行；用时从它前面那一行算起
  let lastReq = null as { id: string; start: number; at: number; model: string; usage: Msg } | null
  for (const row of rows) {
    const at = Date.parse(str(row.timestamp)) || 0
    const before = last
    if (at) {
      if (!startedAt) startedAt = at
      if (last && at - last < IDLE_GAP) activeMs += at - last
      last = at
    }
    const message = obj(row.message)
    const content = message.content
    if (row.type === 'user' && !task)
      task = taskText(typeof content === 'string' ? content : str(arr(content).find(b => b.type === 'text')?.text))
    if (row.type !== 'assistant') continue
    const blocks = arr(content)
    for (const b of blocks) if (b.type === 'tool_use') tools.add(str(b.id))
    done = blocks.some(b => b.type === 'text') && !blocks.some(b => b.type === 'tool_use')
    const model = str(message.model)
    if (model && model !== '<synthetic>') usage.model = model
    if (message.usage) {
      const id = str(message.id) || `row-${perMessage.size}`
      perMessage.set(id, obj(message.usage))
      if (lastReq?.id === id) Object.assign(lastReq, { at: at || lastReq.at, usage: obj(message.usage) })
      else lastReq = { id, start: before, at, model: '', usage: obj(message.usage) }
      if (model && model !== '<synthetic>') lastReq.model = model
    }
  }
  if (lastReq && lastReq.at)
    usage.last = {
      at: lastReq.at,
      model: lastReq.model || usage.model,
      input: num(lastReq.usage.input_tokens),
      output: num(lastReq.usage.output_tokens),
      cacheRead: num(lastReq.usage.cache_read_input_tokens),
      cacheWrite: num(lastReq.usage.cache_creation_input_tokens),
      ms: lastReq.start && lastReq.at >= lastReq.start ? lastReq.at - lastReq.start : null,
    }
  for (const u of perMessage.values()) {
    usage.input += num(u.input_tokens)
    usage.output += num(u.output_tokens)
    usage.cacheRead += num(u.cache_read_input_tokens)
    usage.cacheWrite += num(u.cache_creation_input_tokens)
  }
  let type = ''
  try {
    type = str((JSON.parse(readFileSync(file.replace(/\.jsonl$/, '.meta.json'), 'utf8')) as Msg).agentType)
  } catch {
    // 旧版本没有 meta 文件
  }
  const summary = { usage, type, toolCalls: tools.size, startedAt, activeMs, task, done }
  summaries.delete(file)
  summaries.set(file, { size: stat.size, mtimeMs: stat.mtimeMs, summary })
  while (summaries.size > SUMMARY_CACHE) summaries.delete(summaries.keys().next().value!)
  return summary
}

/** 每个子智能体花掉的量（键是子智能体 id），追踪面板算花费用 */
export function loadSubagentUsage(sessionDir: string): Record<string, SubagentUsage> {
  const out: Record<string, SubagentUsage> = {}
  for (const { id, file } of agentFiles(sessionDir)) {
    const sum = summarizeAgentFile(file)
    if (sum) out[id] = sum.usage
  }
  return out
}

/**
 * 终端模式里聊的用量（docs/ui/tui-toggle.md §14）：主记录和子智能体记录里 since 之后的 assistant 行，
 * 按模型累加 message.usage；同一条消息流式会写多行（message.id 相同），只算最后一份。没有费用（costUsd null），由宿主估算
 */
export function usageSince(transcript: string, since: number): Record<string, ModelTurnUsage> {
  const dir = transcript.replace(/\.jsonl$/, '')
  const files = [transcript, ...agentFiles(dir).map(a => a.file)]
  const perMessage = new Map<string, { model: string; usage: Msg }>()
  for (const file of files)
    for (const row of readRows(file, line => line.includes('"usage"'))) {
      if (row.type !== 'assistant' || (Date.parse(str(row.timestamp)) || 0) < since) continue
      const message = obj(row.message)
      const model = str(message.model)
      if (!model || model === '<synthetic>' || !message.usage) continue
      perMessage.set(str(message.id) || `${file}:${perMessage.size}`, { model, usage: obj(message.usage) })
    }
  const out: Record<string, ModelTurnUsage> = {}
  for (const { model, usage } of perMessage.values()) {
    const m = (out[model] ??= { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: null, requests: 0 })
    m.input += num(usage.input_tokens)
    m.output += num(usage.output_tokens)
    m.cacheRead += num(usage.cache_read_input_tokens)
    m.cacheWrite += num(usage.cache_creation_input_tokens)
    m.requests!++
  }
  return out
}

/** 子智能体的对话文件 */
function agentFile(sessionDir: string, agentId: string): string | null {
  if (!/^[A-Za-z0-9]+$/.test(agentId)) return null
  const name = `agent-${agentId}.jsonl`
  const direct = join(sessionDir, 'subagents', name)
  if (existsSync(direct)) return direct
  try {
    for (const run of readdirSync(join(sessionDir, 'subagents', 'workflows'))) {
      const p = join(sessionDir, 'subagents', 'workflows', run, name)
      if (existsSync(p)) return p
    }
  } catch {
    // 没有编排目录
  }
  return null
}

/** 整段只有 <system-reminder>（可以有几段），没有别的话 */
const reminderOnly = (text: string): boolean =>
  text.includes('<system-reminder>') && !text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim()

/** 编排智能体的任务前面有一段框架说明，真正的任务在「The computed task text follows:」之后、缩进两格 */
function taskText(text: string): string {
  const mark = 'The computed task text follows:\n'
  const i = text.indexOf(mark)
  if (i < 0) return text
  return text
    .slice(i + mark.length)
    .split('\n')
    .map(l => (l.startsWith('  ') ? l.slice(2) : l))
    .join('\n')
}

export interface TranscriptItemsOptions {
  /** 条目 id：'seq' 按序号（user-1、assistant-2……）；'uuid' 用户条目是行的 uuid，其余是 imp-<uuid>-<块序号>，工具用 tool_use 的 id */
  ids?: 'seq' | 'uuid'
  /** 去掉编排智能体任务前面的框架说明（taskText） */
  task?: boolean
  /** 只留最后这么多条 */
  limit?: number
  /** 接管一类行的转换（导入终端会话用，docs/ui/claude-resume.md §4.2）；子智能体不传 */
  hooks?: {
    /** 一行 user 记录里用户文字对应的条目（tool_result 仍按默认补全工具条目）；传了就不再走默认的用户文字处理 */
    user?: (row: Msg) => Item[]
    /** assistant 的文字块要不要跳过 */
    skipText?: (row: Msg, text: string) => boolean
    /** system 行对应的条目（compact_boundary 等） */
    system?: (row: Msg) => Item[]
  }
  /** 并行调用的兄弟结果不在传进来的行里：按 tool_use_id 找装着它的 tool_result 那一行 */
  result?: (toolUseId: string) => Msg | undefined
  /** 到最后都没有结果的工具标成 interrupted */
  closeTools?: boolean
  /** 工具结果里的图片不要（items.jsonl 会变得很大） */
  noImages?: boolean
}

const dropImages = (item: Item): Item => {
  if (item.kind !== 'tool' || !item.images) return item
  const { images, ...rest } = item
  void images
  return rest
}

/** 把 Claude Code 的记录行（user / assistant 的消息）转成条目 */
export function transcriptItems(rows: readonly Msg[], cwd: string, opts: TranscriptItemsOptions = {}): Item[] {
  const items: Item[] = []
  const tools = new Map<string, number>()
  const byUuid = opts.ids === 'uuid'
  const hooks = opts.hooks
  let n = 0
  const seq = (p: string) => `${p}-${++n}`
  const plain = opts.task ? taskText : (t: string) => t
  // 子智能体记录里整段只有 <system-reminder> 的用户文字是 Claude Code 塞的说明，不是谁发的话：不显示
  const skip = (t: string): boolean => !!opts.task && reminderOnly(t)
  const complete = (at: number, block: Msg, row: Msg) => {
    const done = completeToolItem(items[at], block.content, block.is_error === true, row.toolUseResult)
    items[at] = opts.noImages ? dropImages(done) : done
  }
  for (const row of rows) {
    const content = obj(row.message).content
    const uuid = str(row.uuid)
    const id = (p: string, i: number) => (byUuid && uuid ? `imp-${uuid}-${i}` : seq(p))
    if (row.type === 'user') {
      const createdAt = Date.parse(str(row.timestamp)) || 0
      if (hooks?.user) items.push(...hooks.user(row))
      else if (typeof content === 'string') {
        if (skip(content)) continue
        items.push({ kind: 'user', id: byUuid && uuid ? uuid : seq('user'), text: plain(content), createdAt })
        continue
      }
      let texts = 0
      for (const block of arr(content)) {
        if (block.type === 'text' && skip(str(block.text))) continue
        if (block.type === 'text' && str(block.text).trim() && !hooks?.user) {
          items.push({
            kind: 'user',
            id: byUuid && uuid ? (texts++ === 0 ? uuid : `imp-${uuid}-${texts}`) : seq('user'),
            text: plain(str(block.text)),
            createdAt,
          })
        } else if (block.type === 'tool_result') {
          const at = tools.get(str(block.tool_use_id))
          if (at !== undefined) complete(at, block, row)
        }
      }
    } else if (row.type === 'assistant') {
      arr(content).forEach((block, i) => {
        if (block.type === 'text' && str(block.text).trim()) {
          if (hooks?.skipText?.(row, str(block.text))) return
          items.push({ kind: 'assistant', id: id('assistant', i), text: str(block.text), status: 'completed' })
        } else if (block.type === 'thinking' && str(block.thinking).trim()) {
          items.push({ kind: 'reasoning', id: id('reasoning', i), text: str(block.thinking), status: 'completed' })
        } else if (block.type === 'tool_use') {
          const toolId = str(block.id) || id('tool', i)
          tools.set(toolId, items.length)
          items.push(toolItem(toolId, str(block.name), obj(block.input), cwd))
        }
      })
    } else if (row.type === 'system' && hooks?.system) {
      items.push(...hooks.system(row))
    }
  }
  for (const [toolId, at] of tools) {
    const item = items[at]
    if (!('status' in item) || item.status !== 'running') continue
    const row = opts.result?.(toolId)
    const block =
      row && arr(obj(row.message).content).find(b => b.type === 'tool_result' && str(b.tool_use_id) === toolId)
    if (row && block) complete(at, block, row)
    else if (opts.closeTools) items[at] = completeToolItem(item, '', false, undefined, 'interrupted')
  }
  return opts.limit ? items.slice(-opts.limit) : items
}

/** 读一个子智能体的对话，转成条目（只读显示用） */
/**
 * 追踪面板运行中每 2.5 秒取一次：文件没变（大小、修改时间都一样）就用上次解析的结果，
 * 不再每次同步整读、整解析（docs/perf-audit-2026-10-18.md B7）。只留最近几个
 */
const transcripts = new Map<string, { size: number; mtimeMs: number; items: Item[] }>()
const TRANSCRIPT_CACHE = 8

export function loadSubagentTranscript(sessionDir: string, agentId: string, cwd: string): Item[] {
  const file = agentFile(sessionDir, agentId)
  if (!file) throw new Error('这个子智能体还没有保存会话')
  const key = `${file}|${cwd}`
  let stat: { size: number; mtimeMs: number } | null = null
  try {
    stat = statSync(file)
  } catch {
    // 读不到就按没缓存处理，下面 readRows 会给出原因
  }
  const hit = transcripts.get(key)
  if (stat && hit && hit.size === stat.size && hit.mtimeMs === stat.mtimeMs) return hit.items
  const items = transcriptItems(readRows(file), cwd, { task: true, limit: TRANSCRIPT_ITEMS })
  if (stat) {
    transcripts.delete(key)
    transcripts.set(key, { size: stat.size, mtimeMs: stat.mtimeMs, items })
    while (transcripts.size > TRANSCRIPT_CACHE) transcripts.delete(transcripts.keys().next().value!)
  }
  return items
}
