// 用录下来的真实 Claude Code 输出测翻译（test/fixtures，来自 2026-10-06 调研，路径已替换成 D:\work）
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  emptySnapshot,
  reduce,
  type EngineEvent,
  type PermissionMode,
  type SessionRecord,
  type TurnOutcome,
} from '@pixelsky/protocol'
import { ClaudeTranslator, classifierDenial } from '../src/claude/translate'

function fixture(name: string): Record<string, unknown>[] {
  return readFileSync(fileURLToPath(new URL(`./fixtures/${name}.jsonl`, import.meta.url)), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map(l => JSON.parse(l) as Record<string, unknown>)
}

function translate(name: string, prepare?: (t: ClaudeTranslator) => void) {
  const events: EngineEvent[] = []
  const sessionIds: string[] = []
  const modes: PermissionMode[] = []
  const ends: TurnOutcome[] = []
  const t = new ClaudeTranslator('D:\\work', {
    emit: e => events.push(e),
    sessionId: id => sessionIds.push(id),
    permissionMode: m => modes.push(m),
    turnEnded: o => ends.push(o),
    fastState: () => {},
  })
  t.startTurn('turn-1')
  prepare?.(t)
  for (const m of fixture(name)) t.handle(m)
  return { events, sessionIds, modes, ends }
}

const record: SessionRecord = {
  id: 's',
  projectId: 'p',
  cwd: 'D:\\work',
  engine: 'claude',
  engineSessionId: null,
  title: 't',
  model: null,
  effort: null,
  permissionMode: 'ask',
  ultracode: false,
  fast: false,
  thinkingSummaries: true,
  createdAt: 0,
  updatedAt: 0,
  lastOutcome: null,
}

describe('ClaudeTranslator（真实录像）', () => {
  it('写文件 + 允许：文件改动条目、回复、用量、一轮完成', () => {
    const { events, sessionIds, modes, ends } = translate('claude-write-allow')
    expect(sessionIds[0]).toMatch(/^[0-9a-f-]{36}$/)
    expect(modes[0]).toBe('ask')
    expect(ends).toEqual(['completed'])

    const snap = events.reduce(reduce, emptySnapshot(record))
    const kinds = snap.items.map(i => i.kind)
    expect(kinds).toEqual(['file_change', 'assistant'])

    const fc = snap.items[0]
    expect(fc).toMatchObject({ kind: 'file_change', status: 'completed' })
    if (fc.kind === 'file_change') {
      expect(fc.changes).toEqual([{ path: 'hello.txt', kind: 'add', newText: 'hi', diff: '+hi', added: 1, removed: 0 }])
    }
    expect(snap.items[1]).toMatchObject({ kind: 'assistant', text: 'done', status: 'completed' })

    const usage = events.filter(e => e.type === 'usage').at(-1)
    expect(usage?.type === 'usage' && usage.usage.costUsd).toBeCloseTo(0.0952944)
    expect(usage?.type === 'usage' && usage.usage.contextWindow).toBe(1_000_000)
    expect(usage?.type === 'usage' && usage.usage.contextTokens).toBeGreaterThan(30_000)

    const done = events.at(-1)
    expect(done).toMatchObject({ type: 'turn_completed', turnId: 'turn-1', outcome: 'completed', error: null })
    // 这一轮的用量：一个模型、两次请求（工具调用一次 + 回复一次）
    const u = done?.type === 'turn_completed' ? done.usage : undefined
    expect(u?.models['claude-sonnet-5-5']).toMatchObject({
      input: 1198,
      cacheRead: 33742,
      cacheWrite: 33944,
      output: 129,
      requests: 2,
    })
    expect(u?.models['claude-sonnet-5-5'].costUsd).toBeCloseTo(0.0952944)
    expect(u?.durationMs).toBeGreaterThanOrEqual(0)
  })

  it('流式正文先 item_started 再增量，最后用完整内容完成', () => {
    const { events } = translate('claude-write-allow')
    const started = events.find(e => e.type === 'item_started' && e.item.kind === 'assistant')
    const deltas = events.filter(e => e.type === 'item_delta')
    expect(started).toBeTruthy()
    expect(deltas.map(d => (d.type === 'item_delta' ? d.delta : '')).join('')).toBe('done')
  })

  it('中断：回复标成 interrupted，一轮结果是 interrupted，不弹错误', () => {
    const { events, ends } = translate('claude-interrupt')
    expect(ends).toEqual(['interrupted'])
    const snap = events.reduce(reduce, emptySnapshot(record))
    expect(snap.items).toHaveLength(1)
    expect(snap.items[0]).toMatchObject({ kind: 'assistant', status: 'interrupted' })
    expect(snap.items.some(i => i.kind === 'notice')).toBe(false)
    expect(events.at(-1)).toMatchObject({ type: 'turn_completed', outcome: 'interrupted', error: null })
  })

  it('写文件被用户拒绝：条目标成 declined', () => {
    const toolUseId = (() => {
      for (const m of fixture('claude-write-deny')) {
        const content = (m.message as { content?: unknown })?.content
        if (m.type === 'assistant' && Array.isArray(content) && content[0]?.type === 'tool_use')
          return content[0].id as string
      }
      return ''
    })()
    const { events, ends } = translate('claude-write-deny', t => t.markDeclined(toolUseId))
    expect(ends).toEqual(['completed'])
    const snap = events.reduce(reduce, emptySnapshot(record))
    expect(snap.items[0]).toMatchObject({ kind: 'file_change', status: 'declined' })
    expect(snap.items[1]).toMatchObject({ kind: 'assistant', status: 'completed' })
  })

  it('没标记拒绝的出错工具：条目标成 failed', () => {
    const { events } = translate('claude-write-deny')
    const snap = events.reduce(reduce, emptySnapshot(record))
    expect(snap.items[0]).toMatchObject({ kind: 'file_change', status: 'failed' })
  })

  it('子 agent 的消息不进对话流', () => {
    const events: EngineEvent[] = []
    const t = new ClaudeTranslator('D:\\work', {
      emit: e => events.push(e),
      sessionId: () => {},
      permissionMode: () => {},
      turnEnded: () => {},
      fastState: () => {},
    })
    t.startTurn('t')
    t.handle({
      type: 'assistant',
      parent_tool_use_id: 'toolu_parent',
      message: { id: 'm', content: [{ type: 'text', text: '子任务内部' }] },
    })
    expect(events).toHaveLength(0)
  })

  it('子 agent 的工具调用：条目带子智能体名字和派出它的 Agent 调用 id（docs/ui/subagent-changes.md §2.3）', () => {
    const events: EngineEvent[] = []
    const t = new ClaudeTranslator('D:\work', {
      emit: e => events.push(e),
      sessionId: () => {},
      permissionMode: () => {},
      turnEnded: () => {},
      fastState: () => {},
    })
    t.startTurn('t')
    t.handle({
      type: 'assistant',
      parent_tool_use_id: 'toolu_parent',
      message: {
        id: 'm',
        content: [
          {
            type: 'tool_use',
            id: 'toolu_edit',
            name: 'Edit',
            input: { file_path: 'D:\work\a.ts', old_string: 'a', new_string: 'b' },
          },
        ],
      },
    })
    const started = events.find(e => e.type === 'item_started')
    expect(started?.type === 'item_started' && started.item).toMatchObject({
      kind: 'file_change',
      subagent: expect.any(String),
      subagentCall: 'toolu_parent',
    })
  })

  it('用量按进程累计求差：同一进程里没有新 token 的一轮不带 usage；换进程后基线清零', () => {
    const events: EngineEvent[] = []
    const t = new ClaudeTranslator('D:\\work', {
      emit: e => events.push(e),
      sessionId: () => {},
      permissionMode: () => {},
      turnEnded: () => {},
      fastState: () => {},
    })
    const turn = (name: string, id: string) => {
      t.startTurn(id)
      for (const m of fixture(name)) t.handle(m)
      const done = events.filter(e => e.type === 'turn_completed').at(-1)
      return done?.type === 'turn_completed' ? done.usage : undefined
    }
    expect(turn('claude-write-allow', 't1')?.models['claude-sonnet-5-5'].input).toBe(1198)
    // 录像里中断那一轮的累计值和上一轮一样：这一轮没有新用量
    expect(turn('claude-interrupt', 't2')).toBeUndefined()
    // 新进程：同样的累计值整个算这一轮
    t.resetUsageBaseline()
    expect(turn('claude-interrupt', 't3')?.models['claude-sonnet-5-5'].input).toBe(1198)
  })

  it('--resume 的新进程：第一次累计值带着恢复的旧用量时，这一轮按逐条请求算，下一轮照常求差', () => {
    const events: EngineEvent[] = []
    const t = new ClaudeTranslator('D:\work', {
      emit: e => events.push(e),
      sessionId: () => {},
      permissionMode: () => {},
      turnEnded: () => {},
      fastState: () => {},
    })
    const model = 'claude-opus-5-5'
    const request = (id: string, cacheRead: number, output: number) => {
      t.handle({
        type: 'stream_event',
        event: {
          type: 'message_start',
          message: {
            id,
            model,
            usage: { input_tokens: 10, cache_read_input_tokens: cacheRead, cache_creation_input_tokens: 100 },
          },
        },
      })
      t.handle({ type: 'stream_event', event: { type: 'message_delta', usage: { output_tokens: output } } })
      // 完整消息重复带同一份用量：按消息 ID 去重
      t.handle({
        type: 'assistant',
        message: {
          id,
          model,
          content: [{ type: 'text', text: 'ok' }],
          usage: {
            input_tokens: 10,
            cache_read_input_tokens: cacheRead,
            cache_creation_input_tokens: 100,
            output_tokens: output,
          },
        },
      })
    }
    const result = (cacheRead: number, output: number, costUSD: number) => {
      t.handle({
        type: 'result',
        subtype: 'success',
        modelUsage: {
          [model]: {
            inputTokens: 1000,
            cacheReadInputTokens: cacheRead,
            cacheCreationInputTokens: 5000,
            outputTokens: output,
            costUSD,
          },
        },
      })
      const done = events.filter(e => e.type === 'turn_completed').at(-1)
      return done?.type === 'turn_completed' ? done.usage?.models[model] : undefined
    }
    t.resetUsageBaseline(true)
    t.startTurn('t1')
    request('m1', 50_000, 300)
    request('m2', 60_000, 200)
    // 累计值里有恢复的 3 亿缓存读：不能算进这一轮
    const first = result(300_000_000, 800_000, 120)
    expect(first).toMatchObject({ input: 20, cacheRead: 110_000, cacheWrite: 200, output: 500, requests: 2 })
    expect(first?.calls).toMatchObject([
      { input: 10, cacheRead: 50_000, output: 300 },
      { input: 10, cacheRead: 60_000, output: 200 },
    ])
    expect(first?.costUsd).toBeCloseTo((20 * 4 + 500 * 20 + 110_000 * 0.2 + 200 * 5) / 1e6)
    // 同一进程的下一轮：照常按累计值求差（包括 Claude 自己算的费用）
    t.startTurn('t2')
    request('m3', 70_000, 100)
    expect(result(300_070_000, 800_100, 120.5)).toMatchObject({ cacheRead: 70_000, output: 100, costUsd: 0.5 })
  })

  describe('压缩上下文（docs/ui/compaction.md）', () => {
    const setup = () => {
      const events: EngineEvent[] = []
      const t = new ClaudeTranslator('D:\work', {
        emit: e => events.push(e),
        sessionId: () => {},
        permissionMode: () => {},
        turnEnded: () => {},
        fastState: () => {},
      })
      t.startTurn('t1')
      const compactions = () =>
        events.flatMap(e =>
          (e.type === 'item_started' || e.type === 'item_completed') && e.item.kind === 'compaction'
            ? [{ type: e.type, ...e.item }]
            : [],
        )
      const request = (id: string, input: number) => {
        const usage = { input_tokens: input, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
        t.handle({
          type: 'stream_event',
          event: { type: 'message_start', message: { id, model: 'claude-sonnet-5-5', usage } },
        })
        t.handle({ type: 'stream_event', event: { type: 'message_delta', usage: { ...usage, output_tokens: 10 } } })
      }
      return { t, events, compactions, request }
    }

    it('开始时带压缩前的大小，compact_boundary 补上压缩后大小、用时和触发方式', () => {
      const { t, compactions, request } = setup()
      request('m1', 150_000)
      t.handle({ type: 'system', subtype: 'status', status: 'compacting' })
      t.handle({ type: 'system', subtype: 'status', status: 'compacting' })
      expect(compactions()).toEqual([
        expect.objectContaining({ type: 'item_started', status: 'running', preTokens: 150_000 }),
      ])
      t.handle({
        type: 'system',
        subtype: 'compact_boundary',
        compact_metadata: { trigger: 'auto', pre_tokens: 160_000, post_tokens: 12_000, duration_ms: 31_000 },
      })
      t.handle({ type: 'system', subtype: 'status', status: null, compact_result: 'success' })
      const all = compactions()
      expect(all).toHaveLength(2)
      expect(all[1]).toMatchObject({
        type: 'item_completed',
        id: all[0].id,
        status: 'completed',
        trigger: 'auto',
        preTokens: 160_000,
        postTokens: 12_000,
        durationMs: 31_000,
      })
    })

    it('结果先到、没有压缩后大小：先完成，再用下一次请求的占用补上', () => {
      const { t, compactions, request } = setup()
      request('m1', 90_000)
      t.handle({ type: 'system', subtype: 'status', status: 'compacting' })
      t.handle({ type: 'system', subtype: 'status', status: null, compact_result: 'success' })
      t.handle({
        type: 'system',
        subtype: 'compact_boundary',
        compact_metadata: { trigger: 'manual', pre_tokens: 90_000 },
      })
      request('m2', 8_000)
      request('m3', 9_000)
      const all = compactions()
      expect(all.map(c => c.status)).toEqual(['running', 'completed', 'completed', 'completed'])
      expect(new Set(all.map(c => c.id)).size).toBe(1)
      expect(all.at(-1)).toMatchObject({ trigger: 'manual', preTokens: 90_000, postTokens: 8_000 })
    })

    it('压缩失败带原因；这一轮中断时进行中的压缩标成中断', () => {
      const { t, compactions } = setup()
      t.handle({ type: 'system', subtype: 'status', status: 'compacting' })
      t.handle({ type: 'system', subtype: 'status', status: null, compact_result: 'failed', compact_error: 'too long' })
      expect(compactions().at(-1)).toMatchObject({ status: 'failed', error: 'too long' })
      t.handle({ type: 'system', subtype: 'status', status: 'compacting' })
      t.interruptTurn()
      expect(compactions().at(-1)).toMatchObject({ status: 'interrupted' })
      expect(compactions().at(-1)?.durationMs).toEqual(expect.any(Number))
    })

    it('旧版 CLI 只有 compact_boundary：直接记一条完成的', () => {
      const { t, compactions } = setup()
      t.handle({
        type: 'system',
        subtype: 'compact_boundary',
        compact_metadata: { trigger: 'auto', pre_tokens: 50_000 },
      })
      expect(compactions()).toEqual([
        expect.objectContaining({ type: 'item_completed', status: 'completed', preTokens: 50_000, postTokens: null }),
      ])
    })
  })
})

describe('自动模式的审查拦下（classifierDenial）', () => {
  const meta = (decision: string, reason_type?: string) => [
    { id: 't1', permission_decision: { decision, reason_type } },
  ]
  it('reject + classifier：取 Reason 后面的原因', () => {
    const text = 'Permission for this action has been denied. Reason: force push overwrites remote work'
    expect(classifierDenial(meta('reject', 'classifier'), 't1', text)).toBe('force push overwrites remote work')
  })
  it('没有 meta 的版本按文字认', () => {
    expect(
      classifierDenial(undefined, 't1', 'x was denied by the Claude Code auto mode classifier. Reason: risky'),
    ).toBe('risky')
  })
  it('放行的、用户自己拒绝的、别的条目的不算', () => {
    expect(classifierDenial(meta('accept', 'classifier'), 't1', 'ok')).toBeNull()
    expect(classifierDenial(meta('reject'), 't1', 'The user rejected this')).toBeNull()
    expect(classifierDenial(meta('reject', 'classifier'), 't2', 'ok')).toBeNull()
  })
})
