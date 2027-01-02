import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import type { EngineEvent } from '@pixelsky/protocol'
import { entries, sessionFileUsage } from '../src/pi/agents'
import { LINE_MAX } from '../src/jsonl'
import { PiTranslator } from '../src/pi/translate'
import { transcriptItems } from '../src/pi/transcript'

const root = mkdtempSync(join(tmpdir(), 'omp-agents-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const jsonl = (rows: unknown[]) => rows.map(r => JSON.stringify(r)).join('\n') + '\n'

describe('oh-my-pi 子智能体对话', () => {
  it('重新打开子智能体的对话时保留工具结果，未完成的调用显示为中断', () => {
    const child = join(root, 'child.jsonl')
    writeFileSync(
      child,
      jsonl([
        { type: 'session', id: 's' },
        {
          type: 'message',
          id: 'm1',
          timestamp: '2026-10-17T00:00:00Z',
          message: { role: 'user', content: [{ type: 'text', text: '找 foo' }] },
        },
        {
          type: 'message',
          id: 'm2',
          message: {
            role: 'assistant',
            content: [
              { type: 'thinking', thinking: '想想' },
              { type: 'toolCall', id: 'k1', name: 'grep', arguments: { pattern: 'foo' } },
            ],
          },
        },
        {
          type: 'message',
          id: 'm3',
          message: {
            role: 'toolResult',
            toolCallId: 'k1',
            content: [{ type: 'text', text: 'a.ts:1: foo' }],
            isError: false,
          },
        },
        { type: 'message', id: 'm4', message: { role: 'assistant', content: [{ type: 'text', text: '在 a.ts' }] } },
        {
          type: 'message',
          id: 'm5',
          message: {
            role: 'assistant',
            content: [{ type: 'toolCall', id: 'k2', name: 'bash', arguments: { command: 'ls' } }],
          },
        },
      ]) + '{"type":"message","id":"half',
    )
    const items = transcriptItems(child, '/proj')
    expect(items.map(i => i.kind)).toEqual(['user', 'reasoning', 'tool', 'assistant', 'command'])
    expect(items[2]).toMatchObject({ kind: 'tool', tool: 'search', status: 'completed', output: 'a.ts:1: foo' })
    // 没等到结果的命令：算中断
    expect(items[4]).toMatchObject({ kind: 'command', command: 'ls', status: 'interrupted' })
    expect(transcriptItems(join(root, 'missing.jsonl'), '/proj')).toEqual([])
  })

  it('子智能体读到的图片：追踪窗口的工具条目带上图片', () => {
    const file = join(root, 'child-image.jsonl')
    writeFileSync(
      file,
      jsonl([
        {
          type: 'message',
          id: 'm1',
          message: {
            role: 'assistant',
            content: [{ type: 'toolCall', id: 'k1', name: 'read', arguments: { path: '/proj/a.png' } }],
          },
        },
        {
          type: 'message',
          id: 'm2',
          message: {
            role: 'toolResult',
            toolCallId: 'k1',
            content: [
              { type: 'text', text: 'Read image file [image/png]' },
              { type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' },
            ],
          },
        },
      ]),
    )
    const [item] = transcriptItems(file, '/proj')
    expect(item).toMatchObject({
      kind: 'tool',
      status: 'completed',
      images: [{ id: `${item.id}-img0`, mediaType: 'image/png', dataBase64: 'iVBORw0KGgo=' }],
    })
  })
})

describe('读 Pi 的会话文件（长会话的文件可能超过 512 MB）', () => {
  it('按块读、按行切：跨块的行、跨块的中文、超长行、没写完的最后一行', () => {
    const file = join(root, 'big.jsonl')
    const pad = 'x'.repeat(1024 * 1024 - 20)
    const rows = [
      JSON.stringify({ type: 'session', id: 's' }),
      // 刚好跨过 1 MB 的块边界，中文落在边界上
      JSON.stringify({ type: 'message', id: 'm1', text: pad + '中文跨块' }),
      JSON.stringify({ type: 'custom', customType: 'test-entry', data: { toolCallId: 'c1', text: '子' } }),
      '',
      '{"type":"message","id":"half"',
    ]
    writeFileSync(file, rows.join('\n'))
    const all = entries(file)
    expect(all.map(e => e.id ?? e.customType)).toEqual(['s', 'm1', 'test-entry'])
    expect(String(all[1].text).endsWith('中文跨块')).toBe(true)
    expect(entries(file, 'test-entry')).toEqual([JSON.parse(rows[2])])
    expect(entries(join(root, 'missing.jsonl'))).toEqual([])
  })

  it('超过 LINE_MAX 的一行整行跳过，后面的行照常读', () => {
    const file = join(root, 'huge-line.jsonl')
    writeFileSync(file, `{"type":"message","text":"${'y'.repeat(LINE_MAX + 10)}"}\n{"type":"custom","id":"after"}`)
    expect(entries(file).map(e => e.id)).toEqual(['after'])
  })
})

describe('子智能体花费、最后一次请求、最后动作（docs/ui/subagent-all-engines.md）', () => {
  const reply = (at: string, model: string, input: number, output: number, cacheRead = 0) => ({
    type: 'message',
    timestamp: at,
    message: { role: 'assistant', model, content: [], usage: { input, output, cacheRead, cacheWrite: 0 } },
  })
  it('从 subagents/ 里「时间_子智能体 id.jsonl」读：合计、用得最多的模型、最后一次回复和它前面那一行到它的用时', () => {
    const dir = join(root, 'usage-project')
    mkdirSync(join(dir, 'subagents'), { recursive: true })
    const child = join(dir, 'subagents', '2026-12-09T00-00-01-000Z_child-1.jsonl')
    writeFileSync(
      child,
      jsonl([
        { type: 'session', id: 'child-1', timestamp: '2026-12-09T00:00:01.000Z' },
        { type: 'message', timestamp: '2026-12-09T00:00:01.000Z', message: { role: 'user', content: [] } },
        reply('2026-12-09T00:00:03.000Z', 'big', 1000, 100, 500),
        {
          type: 'message',
          timestamp: '2026-12-09T00:00:04.000Z',
          message: { role: 'toolResult', toolCallId: 'k', content: [] },
        },
        reply('2026-12-09T00:00:06.500Z', 'small', 10, 5),
      ]),
    )
    expect(sessionFileUsage(child)).toEqual({
      model: 'big',
      input: 1010,
      output: 105,
      cacheRead: 500,
      cacheWrite: 0,
      last: {
        at: Date.parse('2026-12-09T00:00:06.500Z'),
        model: 'small',
        input: 10,
        output: 5,
        cacheRead: 0,
        cacheWrite: 0,
        ms: 2500,
      },
    })
  })
  it('进度重复报（用时在涨）不算动静；工具次数、最后一个工具变了才记最后动作时间', () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(10_000)
      const events: EngineEvent[] = []
      const t = new PiTranslator(e => events.push(e), { cwd: '/proj' })
      const update = (extra: Record<string, unknown>) =>
        t.event({
          type: 'tool_execution_update',
          toolCallId: 'c1',
          toolName: 'task',
          partialResult: { details: { results: [], progress: [{ id: 'A', status: 'running', ...extra }] } },
        })
      const lastAt = () =>
        (events.filter(e => e.type === 'runs').pop() as Extract<EngineEvent, { type: 'runs' }>).runs.agents[0].lastAt
      t.beginTurn()
      update({})
      expect(lastAt()).toBe(10_000)
      vi.setSystemTime(20_000)
      update({ durationMs: 10_050 })
      expect(lastAt()).toBe(10_000)
      update({ toolCount: 3, currentTool: 'read' })
      expect(lastAt()).toBe(20_000)
    } finally {
      vi.useRealTimers()
    }
  })
})
