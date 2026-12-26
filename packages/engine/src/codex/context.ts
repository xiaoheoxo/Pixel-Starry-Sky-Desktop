// Codex 的 tokenUsage 没有内容分类。按 Magpie internal/gateway/prompt.go 的 Responses 分类，
// 从主线程 rollout 还原对应请求，直连订阅和走网关都能用。只把名称、计数交给上下文面板。
import { createReadStream } from 'node:fs'
import { finished } from 'node:stream/promises'
import {
  estimateTokens,
  splitArgs,
  type ContextDiagnostic,
  type ContextPart,
  type ContextWindow,
} from '@pixelsky/protocol'
import { readJsonLines } from '../jsonl'
import { array, object, string, type Message } from './process'
import { findCodexRollouts, rolloutCounts } from './runs'

const ORDER = ['System prompt', 'Tools', 'Skills', 'Memory files', 'Files', 'Tool results', 'Messages'] as const
type Category = (typeof ORDER)[number]
type Piece = { category: Category; name: string; tokens: number }
const MAX_ITEMS = 24
// 没有图像分辨率和原生分词器时，按 Magpie 的图片默认值和密文包开销估算权重。
const IMAGE = 1600
const rawTokens = (raw: unknown): number => Math.ceil(Buffer.byteLength(JSON.stringify(raw) ?? '') / 4)
const sealedTokens = (item: Message): number =>
  Math.max(0, Math.ceil((string(item.encrypted_content).length - 3200) / 13))

/** 只认明确的读文件命令，混合搜索、执行等其它操作的输出留在工具结果里。 */
function readFiles(command: string): string[] {
  if (!command || command.length > 4096 || /[;&|<>\r\n$]/.test(command)) return []
  const args = splitArgs(command) ?? []
  const tool = args.shift()?.toLowerCase()
  if (!tool || !['cat', 'bat', 'nl', 'less', 'more', 'head', 'tail', 'sed', 'get-content', 'gc', 'type'].includes(tool))
    return []
  if (tool === 'sed' && (args.shift() !== '-n' || !/^\d+(?:,\d+)?p$/.test(args.shift() ?? ''))) return []
  const files: string[] = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (/^-(n|c|totalcount|first|last|tail|encoding|readcount)$/i.test(arg)) i++
    else if (!arg.startsWith('-')) files.push(...arg.split(',').filter(Boolean))
  }
  return files
}

function callTarget(name: string, input: string) {
  let args: Message = {}
  try {
    args = object(JSON.parse(input))
  } catch {
    // Codex 的 exec 可以包装一层 tools.exec_command({cmd: "…"})。
    name = /\btools\.(\w+)\s*\(/.exec(input)?.[1] ?? name
    const cmd = /\bcmd\s*:\s*("(?:[^"\\]|\\.)*")/.exec(input)?.[1]
    if (cmd) {
      try {
        args.cmd = JSON.parse(cmd)
      } catch {
        /* 不是 JSON 字符串 */
      }
    }
  }
  if (/^(read|read_?file|open_file|notebookread|view|cat)$/i.test(name)) {
    const path = string(
      args.path ??
        args.file_path ??
        args.filePath ??
        args.target_file ??
        args.notebook_path ??
        args.file ??
        args.filename ??
        args.uri,
    )
    if (path) return { name, files: [path] }
  }
  const cmd = args.cmd ?? args.command
  return { name, files: readFiles(Array.isArray(cmd) ? cmd.map(string).join(' ') : string(cmd)) }
}

/** 按实际输入量校准。累计取整让子项、分类和整条占用严格相加，输出按 Codex 的原值只算一次。 */
function diagnostic(pieces: Piece[], turn: number, context: ContextWindow): ContextDiagnostic | null {
  const { used, window, model } = context
  if (!used || !window || window <= 0) return null
  const output = Math.min(used, context.output ?? 0)
  const input = used - output
  const estimate = pieces.reduce((sum, p) => sum + p.tokens, 0)
  if (!estimate || input <= 0) return null
  // 本地记录可能不完整。差距显著时单列，无法仅凭 rollout 判断是否由上游添加。
  const missing = input >= 2 * estimate && input - estimate >= 1024 ? input - estimate : 0
  const groups = new Map<Category, Map<string, number>>()
  let sum = 0,
    allocated = 0
  for (const p of pieces) {
    sum += p.tokens
    const next = Math.round((sum / estimate) * (input - missing))
    const group = groups.get(p.category) ?? new Map<string, number>()
    group.set(p.name, (group.get(p.name) ?? 0) + next - allocated)
    groups.set(p.category, group)
    allocated = next
  }
  if (output) {
    const chat = groups.get('Messages') ?? new Map<string, number>()
    const key = String(turn)
    chat.set(key, (chat.get(key) ?? 0) + output)
    groups.set('Messages', chat)
  }
  const categories: ContextPart[] = []
  for (const name of ORDER) {
    const group = groups.get(name)
    if (!group) continue
    const items = Array.from(group, ([name, tokens]) => ({ name, tokens }))
      .filter(i => i.tokens > 0)
      .sort((a, b) => b.tokens - a.tokens)
    if (!items.length) continue
    if (items.length > MAX_ITEMS) {
      const rest = items.splice(MAX_ITEMS - 1)
      items.push({ name: 'Other', tokens: rest.reduce((sum, item) => sum + item.tokens, 0) })
    }
    categories.push({ name, kind: 'used', tokens: items.reduce((sum, i) => sum + i.tokens, 0), items })
  }
  if (missing) categories.push({ name: 'Unclassified', kind: 'used', tokens: missing })
  categories.push({ name: 'Free space', kind: 'free', tokens: Math.max(0, window - used) })
  return {
    model: model ?? 'Codex',
    used,
    window,
    categories,
    tools: [],
    memory: [],
    agents: [],
    skills: [],
    observedAt: Date.now(),
    detail: 'summary',
  }
}

class Prompt {
  private pieces: Piece[] = []
  private calls = new Map<string, ReturnType<typeof callTarget>>()
  private turn = 0
  private base = ''
  private generating = false
  private responseStart: number | null = null
  result: ContextDiagnostic | null = null

  constructor(private readonly context: ContextWindow) {}

  private add(category: Category, name: string, tokens: number) {
    if (tokens > 0) this.pieces.push({ category, name: name.slice(0, 200), tokens })
  }

  private tools(raw: unknown) {
    for (const entry of array(raw)) {
      const tool = object(entry)
      const name = string(tool.name ?? object(tool.function).name ?? tool.type)
      if (name === 'functions' && Array.isArray(tool.tools)) this.tools(tool.tools)
      else this.add('Tools', /^mcp__(.+?)(?:__|$)/.exec(name)?.[1] ?? name, rawTokens(tool))
    }
  }

  private instructions(text: string, role: string) {
    const rest = text.replace(/<(skills_instructions|available_skills)>[\s\S]*?<\/\1>/g, block => {
      // 逐项列出 Codex 给出的技能，目录、使用说明等也占用窗口。
      const instructions = block.replace(/^- (\S+): [^\r\n]*\(file: [^\r\n]+\)\s*$/gm, (line, name: string) => {
        this.add('Skills', name, estimateTokens(line))
        return ''
      })
      this.add('Skills', 'Skill instructions', estimateTokens(instructions))
      return ''
    })
    const file = /^# (\S+\.md) instructions\b/i.exec(rest)
    if (file) this.add('Memory files', file[1], estimateTokens(rest))
    else if (/^(## Memory\b|<system-reminder>|<memory_summary>)/.test(rest))
      this.add('Memory files', 'Memory', estimateTokens(rest))
    else this.add('System prompt', role === 'user' ? 'Environment' : 'Developer instructions', estimateTokens(rest))
  }

  private message(item: Message) {
    const role = string(item.role)
    let said = false
    for (const part of content(item.content)) {
      if (part.type === 'input_image') {
        this.add('Files', 'Images', IMAGE)
        said = true
        continue
      }
      const text = string(part.text).trim()
      if (!text) continue
      if (role === 'assistant') this.add('Messages', String(this.turn), estimateTokens(text))
      else if (role === 'developer' && text === this.base)
        this.base = '' // 新版已把 base_instructions 写成 developer 消息
      else if (
        role !== 'user' ||
        /^(# \S+\.md instructions\b|<(?:environment_context|user_instructions|turn_aborted|user_shell_command|system-reminder|skills_instructions)>)/i.test(
          text,
        )
      ) {
        this.instructions(text, role)
      } else {
        const rest = text.replace(
          /<attached_file name="([^"]+)"[^>]*>[\s\S]*?<\/attached_file>/g,
          (block, name: string) => {
            this.add('Files', name, estimateTokens(block))
            return ''
          },
        )
        this.add('Messages', String(this.turn + 1), estimateTokens(rest))
        said = true
      }
    }
    if (role === 'user' && said) this.turn++
  }

  private item(item: Message) {
    const type = string(item.type)
    const generated = item.role === 'assistant' || type === 'reasoning' || type.endsWith('_call')
    if (generated && !this.generating) this.responseStart = this.pieces.length
    this.generating = generated
    if (type === 'additional_tools' || type === 'tool_search_output') this.tools(item.tools)
    if (type === 'message') this.message(item)
    else if (type.endsWith('_call')) {
      const name = string(item.name) || type
      const input = string(item.input ?? item.arguments) || JSON.stringify(item.action ?? item.arguments ?? {})
      this.calls.set(string(item.call_id), callTarget(name, input))
      this.add('Messages', String(this.turn), estimateTokens(name) + estimateTokens(input))
    } else if (type.endsWith('_call_output') || type === 'tool_search_output') {
      const id = string(item.call_id)
      const call = this.calls.get(id)
      this.calls.delete(id)
      for (const part of content(item.output)) {
        if (part.type === 'input_image') this.add('Files', 'Images', IMAGE)
        else {
          const tokens = estimateTokens(string(part.text))
          if (call?.files.length) {
            const n = Math.floor(tokens / call.files.length)
            call.files.forEach((path, i) => this.add('Files', path, n + (i ? 0 : tokens % call.files.length)))
          } else this.add('Tool results', call?.name ?? 'Tool', tokens)
        }
      }
    } else if (type === 'reasoning' || type === 'compaction' || type === 'compaction_summary') {
      const summary = content(item.summary).reduce((n, part) => n + estimateTokens(string(part.text)), 0)
      this.add('Messages', String(this.turn), summary + sealedTokens(item))
    }
  }

  accept(row: Message) {
    const p = object(row.payload)
    if (row.type === 'session_meta') {
      const base = string(object(p.base_instructions).text ?? p.base_instructions)
      if (base && !this.pieces.length) {
        this.base = base.trim()
        this.add('System prompt', 'Agent prompt', estimateTokens(base))
      }
    } else if (row.type === 'response_item') this.item(p)
    else if (row.type === 'compacted' || p.type === 'thread_rolled_back') {
      const history = array(p.replacement_history).map(object)
      const tools = history.some(i => i.type === 'additional_tools')
      this.pieces = this.pieces.filter(
        i => (i.category === 'System prompt' && i.name === 'Agent prompt') || (!tools && i.category === 'Tools'),
      )
      this.turn = 0
      this.calls.clear()
      this.responseStart = null
      this.generating = false
      this.result = null
      for (const item of history) this.item(item)
      if (!history.length) this.add('Messages', '0', estimateTokens(string(p.message)))
    } else if (row.type === 'token_usage_record' || p.type === 'token_count') {
      // token_count 可能在工具返回后重发。按本次请求计数对齐，排除刚生成的调用及下一次输入。
      const usage = rolloutCounts(row.type === 'token_usage_record' ? p.usage : object(p.info).last_token_usage)
      if (
        usage.total !== this.context.used ||
        usage.input !== this.context.input ||
        usage.output !== this.context.output ||
        usage.cacheRead !== this.context.cacheRead ||
        usage.cacheWrite !== this.context.cacheWrite
      )
        return
      const end = this.responseStart ?? this.pieces.length
      this.result = diagnostic(this.pieces.slice(0, end), this.turn, this.context)
    }
  }
}

function content(value: unknown): Message[] {
  return typeof value === 'string' ? [{ text: value }] : array(value).map(object)
}

export async function codexContext(
  home: string,
  threadId: string,
  context: ContextWindow,
): Promise<ContextDiagnostic | null> {
  if (context.stale || context.compacting || !context.used || !context.window) return null
  const prompt = new Prompt(context)
  for (const file of findCodexRollouts(home, threadId)) {
    const stream = createReadStream(file)
    readJsonLines(stream, row => prompt.accept(row))
    await finished(stream)
  }
  return prompt.result
}
