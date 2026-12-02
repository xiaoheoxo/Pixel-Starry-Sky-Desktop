import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { loadSavedRuns, loadSubagentUsage } from '../src/claude/runs'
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
    expect(loadSubagentUsage(dir)).toEqual({
      abg1: { model: 'claude-opus-5-5', input: 20, output: 40, cacheRead: 600, cacheWrite: 80 },
      afork1: { model: 'claude-opus-5-5', input: 10, output: 20, cacheRead: 300, cacheWrite: 40 },
      awf1: { model: 'claude-opus-5-5', input: 10, output: 20, cacheRead: 300, cacheWrite: 40 },
    })
  })
})
