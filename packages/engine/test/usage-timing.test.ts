// Token 速度、首字和热力图的数据（docs/ui/usage-learn.md §1.1、§2）
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  displayedUsageOutcome,
  emptyTotals,
  heatmapStart,
  outputSpeed,
  toCsv,
  type ModelTurnUsage,
  type UsageRecord,
} from '@pixelsky/protocol'
import { settleUsage } from '../src/billing'
import { codexUsageCalls } from '../src/codex/runs'
import { ClaudeTranslator } from '../src/claude/translate'
import { PixelTranslator } from '../src/pixel/translate'
import { GenTimer } from '../src/genTimer'
import { LiveOutput, type OutputRates } from '../src/liveOutput'
import { USAGE_RETENTION_DAYS, UsageStore } from '../src/usage'

const usage = (): ModelTurnUsage => ({ input: 1, cacheRead: 0, cacheWrite: 0, output: 500, costUsd: null })

describe('GenTimer', () => {
  it('同一个模型的多段累加，段之间的时间（跑工具）不算；首字从这一轮开始算', () => {
    let now = 1000
    const t = new GenTimer(() => now)
    now = 3000
    t.begin()
    now = 3500
    t.first()
    now = 5000
    t.update('m', 100)
    t.flush()
    now = 60_000 // 中间跑了将近一分钟工具
    t.begin()
    now = 61_000
    t.update('m', 50)
    t.update('m', 300) // 累计值：只认最后一次
    const models = { m: usage() }
    t.apply(models, 1000)
    expect(models.m).toMatchObject({ genMs: 3000, genOutput: 400, firstTokenMs: 2500 })
  })

  it('没报输出、短得不正常的段不算；用量里的模型名带后缀也能对上', () => {
    let now = 0
    const t = new GenTimer(() => now)
    t.begin() // 没有 update：中断了
    t.begin()
    now = 50
    t.update('m', 900) // 一次到的响应
    t.flush()
    t.begin()
    now = 1050
    t.update('m', 300)
    const models = { 'm[1m]': usage() }
    t.apply(models, 0)
    expect(models['m[1m]']).toMatchObject({ genMs: 1000, genOutput: 300 })
  })

  it('reset 之后不带上一轮的；首字记在第一段的模型上', () => {
    let now = 0
    const t = new GenTimer(() => now)
    t.begin()
    now = 500
    t.first()
    t.update('old', 10)
    t.reset()
    t.begin()
    now = 900
    t.first()
    now = 1500
    t.update('a', 200)
    t.flush()
    t.begin()
    now = 2500
    t.update('b', 200)
    const models = { a: usage(), b: usage(), old: usage() }
    t.apply(models, 0)
    expect(models.old.genMs).toBeUndefined()
    expect(models.a.firstTokenMs).toBe(900)
    expect(models.b.firstTokenMs).toBeUndefined()
  })
})

describe('各引擎量到的时间', () => {
  afterEach(() => vi.useRealTimers())

  it('路由按首末增量估速，等待和重试只清当前请求速度，本轮均速按有效生成时间累计', () => {
    vi.useFakeTimers({ now: 1000 })
    const send = vi.fn()
    const live = new LiveOutput('turn', 'codex:self:', new Map(), send)
    const t = new GenTimer(Date.now, () => live)
    t.begin('m')
    vi.advanceTimersByTime(4000)
    for (let i = 0; i < 400; i++) t.first('a')
    expect(send).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(250)
    expect(live.progress).toMatchObject({ output: 100, estimated: true, speed: null })
    vi.advanceTimersByTime(1750)
    t.first('字'.repeat(20))
    expect(live.progress).toMatchObject({ output: 120, speed: 60, samples: [60], estimatedTurnSpeed: 60 })
    t.update('m', 180)
    t.flush()
    expect(live.progress).toMatchObject({
      output: 180,
      estimated: false,
      speed: 30,
      turnSpeed: 30,
      estimatedTurnSpeed: null,
    })
    live.tool('cmd', true)
    expect(live.progress).toMatchObject({ phase: 'tool', output: 180, speed: null, turnSpeed: 30, samples: [60, 30] })
    // 纯工具请求没有正文，按本轮实际用量补上。重复通知不能重复记账。
    t.flush({ turnOutput: 210 })
    t.flush({ turnOutput: 210 })
    expect(live.progress).toMatchObject({ phase: 'tool', output: 210, speed: null, turnSpeed: 30 })
    vi.advanceTimersByTime(60_000)
    live.tool('cmd', false)
    expect(live.progress).toMatchObject({ phase: 'waiting', speed: null, samples: [60, 30] })
    t.begin('m')
    t.first('abcd')
    t.first('efgh')
    expect(live.progress).toMatchObject({ output: 211, estimated: true, speed: null, turnSpeed: 30 })
    vi.advanceTimersByTime(2000)
    t.first('字'.repeat(98))
    expect(live.progress.samples).toEqual([60, 30, 50])
    t.discard()
    live.retry()
    vi.advanceTimersByTime(500)
    expect(live.progress).toMatchObject({
      phase: 'retrying',
      output: 210,
      estimated: false,
      speed: null,
      turnSpeed: 30,
      samples: [60, 30],
    })
    t.begin('m')
    vi.advanceTimersByTime(2000)
    t.update('m', 300)
    t.flush()
    // 180 / 6s 和 300 / 2s 合计 480 / 8s，纯工具请求的 30 token 没有对应计时。
    expect(live.progress).toMatchObject({ output: 510, speed: 150, turnSpeed: 60, samples: [60, 30, 150] })
    // 工具先启动、用量后上报时，曲线仍要收到刚结束的请求样本。
    t.begin('m')
    vi.advanceTimersByTime(2000)
    live.tool('next', true)
    t.update('m', 200)
    t.flush()
    expect(live.progress).toMatchObject({ phase: 'tool', speed: null, samples: [60, 30, 150, 100] })
    live.tool('next', false)
    t.begin('m')
    t.first('word')
    t.first('word')
    live.close()
    send.mockClear()
    vi.advanceTimersByTime(500)
    expect(send).not.toHaveBeenCalled()
  })

  it('只有文字流时按段估算本轮均速，工具间隔和重试丢弃的流都不计入', () => {
    vi.useFakeTimers({ now: 1000 })
    const live = new LiveOutput('turn', 'antigravity:self:', new Map(), () => {})
    const stream = (tokens: number, ms: number) => {
      live.begin('m')
      live.content('字')
      vi.advanceTimersByTime(ms)
      live.content('字'.repeat(tokens - 1))
    }
    stream(100, 2000)
    live.tool('cmd', true)
    expect(live.progress).toMatchObject({ speed: null, turnSpeed: null, estimatedTurnSpeed: 50 })
    vi.advanceTimersByTime(60_000)
    live.tool('cmd', false)
    stream(900, 3000)
    live.retry()
    expect(live.progress.estimatedTurnSpeed).toBe(50)
    stream(500, 4000)
    live.tool('next', true)
    expect(live.progress).toMatchObject({ output: 600, speed: null, estimatedTurnSpeed: 100 })
  })

  it('连续短请求只有累计用量足够测速时才记录均速，工具状态切换不重复采样', () => {
    vi.useFakeTimers({ now: 1000 })
    const live = new LiveOutput('turn', 'codex:self:', new Map(), () => {})
    const t = new GenTimer(Date.now, () => live)
    for (const tokens of [50, 50, 80]) {
      t.begin('m')
      vi.advanceTimersByTime(1000)
      t.update('m', tokens)
      t.flush()
      live.tool('cmd', true)
      live.tool('cmd', false)
    }
    expect(live.progress).toMatchObject({ speed: null, turnSpeed: 60, samples: [50, 60] })
  })

  it('按来源和模型隔离样本，三个有用量的请求后按累计字节估算，不学习无用量请求', () => {
    vi.useFakeTimers({ now: 1000 })
    const rates: OutputRates = new Map()
    const sample = (source: string, model: string) => {
      const live = new LiveOutput('turn', source, rates, () => {})
      live.begin(model)
      live.content('中'.repeat(100))
      return live
    }
    for (const n of [0, 120, 180, 150]) {
      const live = sample('a', 'm')
      expect(live.progress.output).toBe(100)
      live.finish('m', n, 2000)
    }
    const learned = sample('a', 'm')
    expect(learned.progress.output).toBe(150)
    vi.advanceTimersByTime(2000)
    learned.content('x'.repeat(300))
    expect(learned.progress).toMatchObject({ output: 300, speed: 150 })
    expect(sample('b', 'm').progress.output).toBe(100)
    expect(sample('a', 'other').progress.output).toBe(100)
  })

  it('Claude：跑工具不算，子智能体的请求不算，隐藏思考也从 message_start 量起', () => {
    vi.useFakeTimers({ now: 1_000_000 })
    const events: Array<{ type: string; usage?: { models: Record<string, ModelTurnUsage> } }> = []
    const live = new LiveOutput('t1', 'claude:self:', new Map(), () => {})
    const t = new ClaudeTranslator('D:\\work', {
      genTimer: new GenTimer(Date.now, () => live),
      emit: e => events.push(e as never),
      sessionId: () => {},
      permissionMode: () => {},
      turnEnded: () => {},
      fastState: () => {},
    })
    const stream = (event: Record<string, unknown>, parent?: string) =>
      t.handle({ type: 'stream_event', event, ...(parent ? { parent_tool_use_id: parent } : {}) })
    const start = (id: string, parent?: string) =>
      stream({ type: 'message_start', message: { id, model: 'm', usage: { input_tokens: 1 } } }, parent)
    t.startTurn('t1')
    vi.advanceTimersByTime(3000) // 等第一个请求回来
    start('a')
    vi.advanceTimersByTime(2000) // 隐藏思考：没有内容事件，但在输出
    stream({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'x' } })
    vi.advanceTimersByTime(2000)
    stream({ type: 'message_delta', usage: { output_tokens: 400 } })
    stream({ type: 'message_stop' })
    vi.advanceTimersByTime(60_000) // 跑工具
    start('sub', 'tool-1')
    stream({ type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: '子任务' } }, 'tool-1')
    vi.advanceTimersByTime(9000)
    stream({ type: 'message_delta', usage: { output_tokens: 9000 } }, 'tool-1')
    stream({ type: 'message_stop' }, 'tool-1')
    expect(live.progress).toMatchObject({ output: 400, speed: 100, estimated: false })
    start('b')
    stream({ type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: 'abcd' } })
    expect(live.progress).toMatchObject({ output: 401, speed: null, estimated: true })
    vi.advanceTimersByTime(1000)
    stream({ type: 'message_delta', usage: { output_tokens: 100 } })
    stream({ type: 'error', error: { type: 'rate_limit_error', status: 429 } })
    t.handle({
      type: 'result',
      subtype: 'success',
      modelUsage: { m: { inputTokens: 3, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, outputTokens: 9500 } },
    })
    const done = events.filter(e => e.type === 'turn_completed').at(-1)
    expect(done?.usage?.models.m).toMatchObject({ genMs: 5000, genOutput: 500, firstTokenMs: 5000, output: 9500 })
    expect(done?.usage?.models.m.calls?.map(c => c.outcome)).toEqual(['completed', 'completed', 'rate_limited'])
    expect(done?.usage?.models.m.calls?.[2].httpStatus).toBe(429)
  })

  it('像素星空：每条助手消息一段，首字从这一轮开始算；中间没消息的时间不算', () => {
    vi.useFakeTimers({ now: 1_000_000 })
    const t = new PixelTranslator(() => {}, { cwd: '/proj' })
    t.beginTurn()
    const started = Date.now()
    vi.advanceTimersByTime(1000)
    t.event({ type: 'message_start', message: { role: 'assistant' } })
    vi.advanceTimersByTime(500)
    t.event({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'x' } })
    vi.advanceTimersByTime(1500)
    t.event({
      type: 'message_end',
      message: { role: 'assistant', model: 'p', content: [], usage: { input: 1, output: 300 } },
    })
    vi.advanceTimersByTime(30_000)
    expect(t.turnUsage(Date.now() - started).models.p).toMatchObject({
      genMs: 2000,
      genOutput: 300,
      firstTokenMs: 1500,
    })
  })
})

describe('平台结算不丢量到的时间', () => {
  it('账单换掉 token，输出时间和首字留着', () => {
    const settled = settleUsage(
      {
        durationMs: 1000,
        models: { m: { ...usage(), genMs: 800, genOutput: 400, firstTokenMs: 120 } },
        settlement: {
          account: 'a',
          startedAt: 0,
          complete: false,
          requests: [{ id: 'r', model: 'm', groupId: 'g' }],
        },
      },
      [
        {
          requestId: 'r',
          model: 'm',
          rateMultiplier: 1,
          groupId: 'g',
          input: 2,
          output: 450,
          cacheRead: 0,
          cacheWrite: 0,
          costUsd: 0.1,
          billing: 'balance',
        },
      ],
      true,
    )
    expect(settled.models.m).toMatchObject({ output: 450, costUsd: 0.1, genMs: 800, genOutput: 400, firstTokenMs: 120 })
  })
})

describe('平台结算的模型名不带 [1m]', () => {
  const original = (): Parameters<typeof settleUsage>[0] => ({
    durationMs: 10000,
    models: {
      'claude-opus-5-5[1m]': {
        input: 7,
        output: 500,
        cacheRead: 3,
        cacheWrite: 2,
        costUsd: null,
        genMs: 5000,
        genOutput: 500,
        firstTokenMs: 900,
      },
    },
    settlement: {
      account: 'a',
      requests: [{ id: 'r', model: 'claude-opus-5-5', groupId: 'g' }],
      startedAt: 0,
      complete: false,
    },
  })

  it('等结算时 Token 用引擎报的，量到的时间还在', () => {
    expect(settleUsage(original(), [], false).models['claude-opus-5-5']).toMatchObject({
      input: 7,
      output: 500,
      cacheRead: 3,
      cacheWrite: 2,
      costSource: 'pending',
      genMs: 5000,
      genOutput: 500,
      firstTokenMs: 900,
    })
  })

  it('最后也没结算成：Token 不是 0', () => {
    expect(settleUsage(original(), [], true).models['claude-opus-5-5']).toMatchObject({
      output: 500,
      costSource: 'unavailable',
    })
  })
})

describe('UsageStore 按天合计', () => {
  const dirs: string[] = []
  afterEach(() => {
    vi.restoreAllMocks()
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })
  const store = () => {
    const dir = mkdtempSync(join(tmpdir(), 'usage-'))
    dirs.push(dir)
    return new UsageStore(dir)
  }
  const now = new Date(2026, 10, 6, 15).getTime()
  const record = (over: Partial<UsageRecord>): UsageRecord => ({
    v: 1,
    id: 's:t:m',
    sessionId: 's',
    turnId: 't',
    startedAt: now - 1000,
    endedAt: now - 500,
    durationMs: 500,
    sessionTitle: '',
    project: null,
    engine: 'claude',
    model: 'm',
    route: 'cli',
    input: 10,
    cacheRead: 0,
    cacheWrite: 0,
    output: 200,
    costUsd: null,
    outcome: 'completed',
    ...over,
  })

  it('旧 Codex 记录按响应 ID 去重后拆分，先排序再分页，无法对账的整轮不充当请求', async () => {
    const s = store()
    const id = '01900000-0000-7000-8000-000000000000'
    const dir = join(s.dir, 'sessions', '2026', '11', '06')
    mkdirSync(dir, { recursive: true })
    const response = (response_id: string, at: number, cached: number) =>
      JSON.stringify({
        timestamp: new Date(at).toISOString(),
        type: 'token_usage_record',
        payload: {
          thread_id: id,
          model: 'm',
          response_id,
          usage: { input_tokens: cached + 5, cached_input_tokens: cached, output_tokens: 100 },
        },
      })
    const a = response('a', now - 900, 500)
    writeFileSync(join(dir, 'rollout-' + id + '.jsonl'), [a, a, response('b', now - 800, 200), '{'].join('\n'))
    const old = record({ engine: 'codex', cacheRead: 700, costUsd: 2, firstTokenMs: 400 })
    s.append([old, { ...old, id: 'missing', cacheRead: 701 }])
    const q = { detail: 'requests' as const, range: 'today' as const, filter: {}, now, offset: 0, limit: 1 }
    const recover = () => codexUsageCalls(s.dir, id)
    const page = await s.details({ ...q, view: { sort: 'total', dir: -1, status: 'all' } }, recover)
    expect(page).toMatchObject({
      total: 2,
      omitted: 1,
      records: [{ input: 5, requests: 1, cacheRead: 500, costUsd: null }],
    })
    expect(page.records[0].firstTokenMs).toBeUndefined()
    const partial = await s.details({ ...q, range: { from: now - 950, to: now - 850, exact: true } }, recover)
    expect(partial).toMatchObject({
      total: 1,
      records: [{ requests: 1, cacheRead: 500, outcome: 'unknown' }],
      summary: { totals: { requests: 1, turns: 1, input: 5, cacheRead: 500, output: 100 } },
    })
    expect(
      (await s.details({ ...q, offset: 1, view: { sort: 'total', dir: -1, status: 'all' } }, recover)).records[0]
        .cacheRead,
    ).toBe(200)
    expect((await s.details({ ...q, detail: 'turns', limit: 2 }, recover)).records).toMatchObject([
      { cacheRead: 700, requests: 2 },
      { cacheRead: 701 },
    ])
  })

  it('单次请求沿用轮次结果，完成轮次中的平台请求优先保留各自的状态，筛选在分页前生效', async () => {
    const s = store()
    const counts = { input: 5, output: 100, cacheRead: 0, cacheWrite: 0 }
    s.append([
      record({ requests: 1, outcome: 'interrupted' }),
      record({
        id: 'platform',
        turnId: 'platform',
        route: 'pixelsky',
        costSource: 'platform',
        requests: 2,
        calls: [
          { ...counts, at: now - 950, outcome: 'rate_limited' },
          { ...counts, at: now - 800, costUsd: 0.02, outcome: 'completed' },
        ],
      }),
    ])
    const q = { detail: 'requests' as const, range: 'today' as const, filter: {}, now, offset: 0, limit: 3 }
    const recover = async () => undefined
    expect((await s.details(q, recover)).records).toMatchObject([
      { outcome: 'unknown', turnOutcome: 'interrupted' },
      { outcome: 'completed', turnOutcome: 'completed' },
      { outcome: 'rate_limited', turnOutcome: 'completed' },
    ])
    const page = await s.details({ ...q, limit: 1, view: { sort: 'time', dir: -1, status: 'rate_limited' } }, recover)
    expect(page).toMatchObject({ total: 1, records: [{ id: 'platform#1' }] })
  })

  it('Codex 中断前已返回的请求按响应状态显示，不把整轮中断复制给其他请求', async () => {
    const s = store()
    const id = '01900000-0000-7000-8000-000000000000'
    const dir = join(s.dir, 'sessions', '2026', '11', '06')
    mkdirSync(dir, { recursive: true })
    const counts = { input: 5, output: 100, cacheRead: 0, cacheWrite: 0 }
    const calls = [
      { ...counts, at: now - 900, genMs: 700 },
      { ...counts, at: now - 700 },
    ]
    const response = (index: number) => ({
      timestamp: new Date(calls[index].at - 20).toISOString(),
      type: 'token_usage_record',
      payload: {
        thread_id: id,
        turn_id: 'local',
        response_id: 'r' + index,
        usage: { input_tokens: 5, output_tokens: 100 },
      },
    })
    const tool = {
      type: 'response_item',
      payload: {
        type: 'custom_tool_call',
        status: 'completed',
        internal_chat_message_metadata_passthrough: { turn_id: 'upstream' },
      },
    }
    const notice = { type: 'event_msg', payload: { type: 'item_completed', item: { type: 'FileChange' } } }
    const result = { type: 'response_item', payload: { type: 'custom_tool_call_output' } }
    const lines = [tool, notice, response(0), tool, result, response(1)].map(r => JSON.stringify(r))
    writeFileSync(join(dir, 'rollout-' + id + '.jsonl'), lines.join('\n'))
    s.append([record({ engine: 'codex', outcome: 'interrupted', calls })])
    const q = { detail: 'requests' as const, range: 'today' as const, filter: {}, now, offset: 0, limit: 2 }
    const page = await s.details(q, () => codexUsageCalls(s.dir, id))
    expect(page.records).toMatchObject([
      { outcome: 'unknown', turnOutcome: 'interrupted' },
      { outcome: 'completed', turnOutcome: 'interrupted', endedAt: calls[0].at, genMs: 700 },
    ])
    const mismatch = await s.details(q, async () => [
      { ...calls[0], input: 6, outcome: 'completed' },
      { ...calls[1], input: 4 },
    ])
    expect(mismatch.records.map(r => r.outcome)).toEqual(['unknown', 'unknown'])
  })

  it('Codex 整轮完成也要核对逐次状态，保留重试前的失败、中断和已经落盘的限流', async () => {
    const s = store()
    const id = '01900000-0000-7000-8000-000000000000'
    const dir = join(s.dir, 'sessions', '2026', '11', '06')
    mkdirSync(dir, { recursive: true })
    const calls = ['failed', 'cancelled', 'completed', 'completed'].map((status, i) => ({
      at: now - 900 + i * 100,
      input: 5,
      output: 100,
      cacheRead: 0,
      cacheWrite: 0,
      status,
    }))
    const lines = calls.flatMap(({ status, at }, i) => [
      { type: 'response_item', payload: { type: 'message', role: 'assistant', status } },
      {
        timestamp: new Date(at).toISOString(),
        type: 'token_usage_record',
        payload: { thread_id: id, response_id: 'r' + i, usage: { input_tokens: 5, output_tokens: 100 } },
      },
    ])
    writeFileSync(join(dir, 'rollout-' + id + '.jsonl'), lines.map(r => JSON.stringify(r)).join('\n'))
    s.append([
      record({
        engine: 'codex',
        input: 20,
        output: 400,
        calls: calls.map(({ status: _, ...c }, i) => (i === 2 ? { ...c, outcome: 'rate_limited' } : c)),
      }),
    ])
    const page = await s.details({ detail: 'requests', range: 'today', filter: {}, now, offset: 0, limit: 4 }, () =>
      codexUsageCalls(s.dir, id),
    )
    expect(page.records.map(r => r.outcome)).toEqual(['completed', 'rate_limited', 'interrupted', 'failed'])
    expect(page.records.every(r => r.turnOutcome === 'completed')).toBe(true)
  })

  it('筛选到单个模型也不能把同轮多个模型的请求当作唯一一次失败', async () => {
    const s = store()
    const row = record({ requests: 1, outcome: 'failed' })
    s.append([row, { ...row, id: 's:t:n', model: 'n' }])
    const page = await s.details(
      { detail: 'requests', range: 'today', filter: { model: 'm' }, now, offset: 0, limit: 10 },
      async () => undefined,
    )
    expect(page.records).toMatchObject([{ outcome: 'unknown', turnOutcome: 'failed' }])
  })

  it('未结算的 401 和 499 按原码保留，重试成功不覆盖它们，缺码时不虚构 200', async () => {
    const s = store()
    const model = settleUsage(
      {
        durationMs: 1000,
        settlement: {
          startedAt: now - 1000,
          complete: false,
          account: 'a',
          requests: [401, 499, 200].map((httpStatus, i) => ({
            id: 'r' + i,
            groupId: '7',
            at: now - 900 + i * 100,
            model: 'm',
            httpStatus,
          })),
        },
        models: { m: { input: 10, output: 200, cacheRead: 0, cacheWrite: 0, requests: 1, costUsd: 123 } },
      },
      [],
      true,
    ).models.m
    s.append([record({ ...model, route: 'pixelsky' }), record({ id: 'other', turnId: 'other', requests: 1 })])
    const query = { detail: 'requests' as const, range: 'today' as const, filter: {}, now, offset: 0, limit: 4 }
    const page = await s.details({ ...query, view: { sort: 'status', dir: 1, status: 'all' } }, async () => undefined)
    expect(page.records.map(r => [r.httpStatus, displayedUsageOutcome(r), r.output])).toEqual([
      [200, 'completed', 200],
      [401, 'failed', 0],
      [499, 'interrupted', 0],
      [undefined, 'completed', 200],
    ])
    expect(page.records.every(r => r.costUsd === null)).toBe(true)
    expect(
      toCsv(page.records)
        .trimEnd()
        .split('\r\n')
        .map(line => line.split(',').at(-1)),
    ).toEqual(['HTTP 状态码', '200', '401', '499', ''])
  })

  it('保留期够一年热力图', () => {
    expect(USAGE_RETENTION_DAYS).toBeGreaterThan(53 * 7)
  })

  it('一列 7 格从周一开始，今天是最后一格；筛选生效；同一轮多个模型算一轮', () => {
    const s = store()
    s.append([
      record({ id: 'a' }),
      record({ id: 'b', model: 'n', genMs: 1000, genOutput: 200, outcome: 'failed' }),
      record({ id: 'c', turnId: 't2', endedAt: new Date(2026, 3, 1, 12).getTime() }),
    ])
    const days = s.daily({ filter: {}, now })
    expect(new Date(days[0].start).getDay()).toBe(1)
    expect(days[0].start).toBe(heatmapStart(now))
    expect(days.at(-1)).toMatchObject({ records: 2, turns: 1, failed: 1, genMs: 1000 })
    expect(outputSpeed(days.at(-1)!)).toBe(200)
    expect(days.filter(d => d.records > 0)).toHaveLength(2)
    expect(s.daily({ filter: { model: 'n' }, now }).at(-1)).toMatchObject({ records: 1 })
  })

  it('多选在同一维度取并集、跨维度取交集，汇总、热力图、分页和导出一致', () => {
    const s = store()
    s.append([
      record({ id: 'a', model: 'first', account: 'work' }),
      record({ id: 'b', model: 'second', account: 'work', endedAt: now - 600 }),
      record({ id: 'c', turnId: 'old', model: 'second', endedAt: now - 700 }),
      record({ id: 'd', model: 'other-model', account: 'work' }),
      record({ id: 'e', model: 'first', account: 'other-account' }),
      record({ id: 'f', model: 'first', account: 'work', route: 'api-key' }),
    ])
    const q = {
      range: 'today' as const,
      filter: { model: ['first', 'second'], account: ['work', ''], route: 'cli' },
      now,
    }
    expect(s.summary(q).totals).toMatchObject({ records: 3, turns: 2 })
    expect(s.daily(q).at(-1)).toMatchObject({ records: 3, turns: 2 })
    expect(s.list({ ...q, offset: 1, limit: 1 })).toMatchObject({ total: 3, records: [{ id: 'b' }] })
    const csv = s.csv(q)
    expect(csv.trim().split(/\r?\n/)).toHaveLength(4)
    expect(csv).not.toMatch(/other-model|other-account|api-key/)
  })

  it('文件没变不重读，追加之后读到新的，清空之后没有', () => {
    const s = store()
    s.append([record({ id: 'a' })])
    const before = s.daily({ filter: {}, now }).at(-1)!
    // 同一个文件再读一次，结果不能叠加
    expect(s.daily({ filter: {}, now }).at(-1)).toEqual(before)
    s.append([record({ id: 'b' })])
    expect(s.daily({ filter: {}, now }).at(-1)).toMatchObject({ records: 2 })
    // 同 id 的修正行：只算最后一条
    s.append([record({ id: 'b', input: 99 })])
    expect(s.daily({ filter: {}, now }).at(-1)).toMatchObject({ records: 2, input: 109 })
    s.clear()
    expect(s.daily({ filter: {}, now }).at(-1)).toMatchObject({ records: 0 })
  })

  it('写坏的行不影响；一年前的文件不读', () => {
    const s = store()
    writeFileSync(join(s.dir, 'usage-2026-11.jsonl'), `{broken\n${JSON.stringify(record({ id: 'a' }))}\n`)
    writeFileSync(
      join(s.dir, 'usage-2024-01.jsonl'),
      `${JSON.stringify(record({ id: 'old', endedAt: new Date(2024, 0, 5).getTime() }))}\n`,
    )
    const days = s.daily({ filter: {}, now })
    const sum = days.reduce((n, d) => n + d.records, emptyTotals().records)
    expect(sum).toBe(1)
  })

  it('旧记录没有时间：合计里不算，速度是 null，不是偏低的数', () => {
    const s = store()
    s.append([record({ id: 'old', output: 5000 }), record({ id: 'new', output: 300, genMs: 3000, genOutput: 300 })])
    const today = s.daily({ filter: {}, now }).at(-1)!
    expect(outputSpeed(today)).toBe(100)
    const onlyOld = store()
    onlyOld.append([record({ id: 'old', output: 5000 })])
    expect(outputSpeed(onlyOld.daily({ filter: {}, now }).at(-1)!)).toBeNull()
  })
})
