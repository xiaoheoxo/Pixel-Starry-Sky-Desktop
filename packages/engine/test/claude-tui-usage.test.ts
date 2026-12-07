import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { usageSince } from '../src/claude/runs'
import { makeTmp, removeTmp } from './helpers/tmp'

let root: string
beforeEach(() => {
  root = makeTmp('claude-tui-usage')
})
afterEach(() => removeTmp(root))

const jsonl = (rows: unknown[]) => rows.map(r => JSON.stringify(r)).join('\n')
const reply = (id: string, at: string, model: string, input: number, output: number) => ({
  type: 'assistant',
  timestamp: at,
  message: {
    id,
    model,
    usage: { input_tokens: input, output_tokens: output, cache_read_input_tokens: 1 },
    content: [],
  },
})

describe('终端模式的用量（docs/ui/tui-toggle.md §14）', () => {
  it('只算切过去之后的；同一条回复流式写的多行只算最后一份；子智能体的按模型分开加上', () => {
    const file = join(root, 'sess.jsonl')
    mkdirSync(join(root, 'sess', 'subagents'), { recursive: true })
    writeFileSync(
      file,
      jsonl([
        reply('m0', '2026-12-07T09:00:00Z', 'claude-opus-5-5', 999, 999),
        reply('m1', '2026-12-07T10:00:01Z', 'claude-opus-5-5', 10, 1),
        reply('m1', '2026-12-07T10:00:02Z', 'claude-opus-5-5', 10, 5),
        { type: 'user', timestamp: '2026-12-07T10:00:03Z', message: { content: 'hi' } },
        reply('m2', '2026-12-07T10:00:04Z', '<synthetic>', 7, 7),
      ]),
    )
    writeFileSync(
      join(root, 'sess', 'subagents', 'agent-a1.jsonl'),
      jsonl([reply('s1', '2026-12-07T10:00:05Z', 'claude-haiku-5-5', 3, 2)]),
    )
    const usage = usageSince(file, Date.parse('2026-12-07T10:00:00Z'))
    expect(usage).toEqual({
      'claude-opus-5-5': { input: 10, output: 5, cacheRead: 1, cacheWrite: 0, costUsd: null, requests: 1 },
      'claude-haiku-5-5': { input: 3, output: 2, cacheRead: 1, cacheWrite: 0, costUsd: null, requests: 1 },
    })
  })
})
