import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Runs, loadSavedRuns, loadSubagentUsage } from '../src/claude/runs'
import { makeTmp, removeTmp } from './helpers/tmp'

let root: string
beforeEach(() => {
  root = makeTmp('claude-subagent-files')
})
afterEach(() => removeTmp(root))

const jsonl = (rows: unknown[]) => rows.map(r => JSON.stringify(r)).join('\n')
const reply = (id: string, at: string, usage: Record<string, number>, content: unknown[]) => ({
  type: 'assistant',
  timestamp: at,
  message: { id, model: 'claude-opus-5-5', usage, content },
})

describe('Claude 重新打开会话：结果里没带总数的子智能体按磁盘上的记录找回', () => {
  it('后台跑的、技能分叉的都列出来；用量按回复去重相加，隔了很久的空档不算进用时', () => {
    const dir = join(root, 'sess')
    mkdirSync(join(dir, 'subagents', 'workflows', 'wf_1'), { recursive: true })
    writeFileSync(
      `${dir}.jsonl`,
      jsonl([
        {
          type: 'assistant',
          message: {
            content: [
              { type: 'tool_use', id: 'call-bg', name: 'Agent', input: { description: '查冰壳', prompt: '去查' } },
            ],
          },
        },
        // 后台启动：结果里只有 agentId，没有总数
        {
          type: 'user',
          message: { content: [{ type: 'tool_result', tool_use_id: 'call-bg', content: 'launched' }] },
          toolUseResult: { status: 'async_launched', agentId: 'abg1' },
        },
        {
          type: 'user',
          message: { content: [{ type: 'tool_result', tool_use_id: 'call-skill', content: 'done' }] },
          toolUseResult: { status: 'forked', agentId: 'afork1', commandName: 'code-review' },
        },
      ]),
    )
    const usage = { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 300, cache_creation_input_tokens: 40 }
    writeFileSync(
      join(dir, 'subagents', 'agent-abg1.jsonl'),
      jsonl([
        { type: 'user', timestamp: '2026-12-01T10:00:00.000Z', message: { content: '去查' } },
        // 同一条回复分两行写：用量只算一次
        reply('m1', '2026-12-01T10:00:10.000Z', usage, [{ type: 'tool_use', id: 't1', name: 'Bash', input: {} }]),
        reply('m1', '2026-12-01T10:00:20.000Z', usage, [{ type: 'tool_use', id: 't2', name: 'Bash', input: {} }]),
        // 一小时后被接着用
        { type: 'user', timestamp: '2026-12-01T11:00:00.000Z', message: { content: '接着做' } },
        reply('m2', '2026-12-01T11:00:30.000Z', usage, [{ type: 'text', text: '做完了' }]),
      ]),
    )
    writeFileSync(join(dir, 'subagents', 'agent-abg1.meta.json'), JSON.stringify({ agentType: 'general-purpose' }))
    writeFileSync(
      join(dir, 'subagents', 'agent-afork1.jsonl'),
      jsonl([
        { type: 'user', timestamp: '2026-12-01T12:00:00.000Z', message: { content: [{ type: 'text', text: '审查' }] } },
        reply('m3', '2026-12-01T12:00:05.000Z', usage, [{ type: 'tool_use', id: 't3', name: 'Read', input: {} }]),
      ]),
    )
    // 编排里的智能体由编排自己列，不在这里重复；用量照样算
    writeFileSync(
      join(dir, 'subagents', 'workflows', 'wf_1', 'agent-awf1.jsonl'),
      jsonl([reply('m4', '2026-12-01T09:00:00.000Z', usage, [{ type: 'text', text: 'ok' }])]),
    )

    const { agents } = loadSavedRuns(dir)
    expect(agents.map(a => [a.id, a.label, a.type, a.state, a.toolCalls, a.tokens, a.durationMs, a.toolUseId])).toEqual(
      [
        ['abg1', '查冰壳', 'general-purpose', 'completed', 2, 740, 50_000, 'call-bg'],
        ['afork1', '/code-review', '', 'stopped', 1, 370, 5_000, 'call-skill'],
      ],
    )
    expect(agents[0].model).toBe('claude-opus-5-5')
    // 最后一次请求（docs/ui/subagent-list-nav.md §2.5）：用时从它前面那一行算起，前面没有行时算不出
    const last = (at: string, ms: number | null) => ({
      at: Date.parse(at),
      model: 'claude-opus-5-5',
      input: 10,
      output: 20,
      cacheRead: 300,
      cacheWrite: 40,
      ms,
    })
    expect(loadSubagentUsage(dir)).toEqual({
      abg1: {
        model: 'claude-opus-5-5',
        input: 20,
        output: 40,
        cacheRead: 600,
        cacheWrite: 80,
        last: last('2026-12-01T11:00:30.000Z', 30_000),
      },
      afork1: {
        model: 'claude-opus-5-5',
        input: 10,
        output: 20,
        cacheRead: 300,
        cacheWrite: 40,
        last: last('2026-12-01T12:00:05.000Z', 5_000),
      },
      awf1: {
        model: 'claude-opus-5-5',
        input: 10,
        output: 20,
        cacheRead: 300,
        cacheWrite: 40,
        last: last('2026-12-01T09:00:00.000Z', null),
      },
    })
  })

  it('最后一次请求分几行写时取最后一行的用量，用时从第一行前面那一行算', () => {
    const dir = join(root, 'split')
    mkdirSync(join(dir, 'subagents'), { recursive: true })
    writeFileSync(`${dir}.jsonl`, '')
    const a = { input_tokens: 5, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
    const b = { ...a, output_tokens: 9 }
    writeFileSync(
      join(dir, 'subagents', 'agent-as1.jsonl'),
      jsonl([
        { type: 'user', timestamp: '2026-12-01T10:00:00.000Z', message: { content: '做' } },
        reply('m1', '2026-12-01T10:00:04.000Z', a, [{ type: 'text', text: '想' }]),
        reply('m1', '2026-12-01T10:00:07.000Z', b, [{ type: 'tool_use', id: 't1', name: 'Bash', input: {} }]),
      ]),
    )
    expect(loadSubagentUsage(dir).as1.last).toEqual({
      at: Date.parse('2026-12-01T10:00:07.000Z'),
      model: 'claude-opus-5-5',
      input: 5,
      output: 9,
      cacheRead: 0,
      cacheWrite: 0,
      ms: 7_000,
    })
  })
})

describe('子智能体最近动作的时间（docs/ui/subagent-list-nav.md §2.3）', () => {
  it('开始、进度、流出的帧都记下；帧离上次不到 5 秒不推，结束后不再记', () => {
    const runs = new Runs()
    runs.started({ task_id: 'a1', task_type: 'local_agent', tool_use_id: 'call-1', description: '查' })
    const t0 = runs.snapshot().agents[0].lastAt!
    expect(t0).toBeGreaterThan(0)
    expect(runs.touch('call-1', t0 + 1_000)).toBe(false)
    expect(runs.touch('call-1', t0 + 6_000)).toBe(true)
    expect(runs.snapshot().agents[0].lastAt).toBe(t0 + 6_000)
    expect(runs.touch('call-other', t0 + 20_000)).toBe(false)
    runs.finished({ task_id: 'a1', status: 'completed' })
    expect(runs.touch('call-1', t0 + 60_000)).toBe(false)
  })
})
