// 主模型调度：网关现算候选（docs/ui/subagent-model-dispatch.md §3、§4）
import { once } from 'node:events'
import type { Server } from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SessionRecord } from '@pixelsky/protocol'
import { parseSubagentSettings, type SubagentTarget } from '../../shared/types/subagents'
import { platformGateway } from './gateway'
import { SUBAGENT_OPTIONS_PATH, answerOmpSubagent, subagentRouteKey } from './subagent-options'

const target = (groupId: string, model: string): SubagentTarget => ({
  kind: 'platform',
  groupId,
  account: 'a@b.c',
  model,
})
const record = (over: Partial<SessionRecord> = {}): SessionRecord =>
  ({
    id: 's',
    engine: 'omp',
    model: 'gpt-6-sol',
    platform: { groupId: '1', account: 'a@b.c' },
    provider: null,
    ...over,
  }) as SessionRecord

describe('oh-my-pi 的子智能体（docs/omp-engine.md §18）', () => {
  const omp = parseSubagentSettings({
    omp: {
      types: {
        scout: { target: target('2', 'other'), effort: 'low' },
        '*': { target: target('3', 'mine'), effort: 'follow' },
      },
    },
  }).omp
  const run = (request: Record<string, unknown>, rec: Partial<SessionRecord> = {}, problem: string | null = null) => {
    const issue = vi.fn((_type: string, t: SubagentTarget) => ({ route: { model: { id: t.model } }, secret: 'k' }))
    const reply = answerOmpSubagent({
      settings: omp,
      record: record({ engine: 'omp', ...rec }),
      request,
      problem: async () => problem,
      issue,
    })
    return { issue, reply }
  }

  it('启动时给规则和这个类型的线路；没列出来的类型用 *', async () => {
    expect(await run({ type: 'scout', spawn: true }).reply).toEqual({
      omp: {
        efforts: expect.objectContaining({ scout: 'low', task: 'pick' }),
        maxEffort: 'max',
        route: { model: { id: 'other' } },
        secret: 'k',
      },
    })
    const mine = run({ type: 'my agent', spawn: true })
    expect((await mine.reply).omp.route).toEqual({ model: { id: 'mine' } })
    expect(mine.issue.mock.calls[0]![0]).toBe('omp:my_agent')
  })

  it('派活时、跟随对话的类型、用自己登录的会话不给线路；不能用的给原因', async () => {
    for (const r of [
      run({ type: 'scout' }),
      run({ type: 'task', spawn: true }),
      run({ type: 'scout', spawn: true }, { platform: null }),
    ]) {
      expect((await r.reply).omp.route).toBeUndefined()
      expect(r.issue).not.toHaveBeenCalled()
    }
    expect((await run({ type: 'scout', spawn: true }, {}, '平台线路已经不在了').reply).omp).toMatchObject({
      problem: '平台线路已经不在了',
    })
  })

  it('会话单独设过（输入框上方的按钮）：强度、模型盖过所有类型，线路和对话同一条；关了带 off', async () => {
    const own = (subagent: SessionRecord['subagent']) => ({ subagent })
    // 只设强度：各类型都用这一档，模型照各类型的
    const effort = run({ type: 'scout', spawn: true }, own({ model: null, effort: 'high', off: false }))
    expect((await effort.reply).omp).toMatchObject({
      efforts: { scout: 'high', task: 'high', '*': 'high' },
      route: { model: { id: 'other' } },
    })
    // 设了模型：不看类型指定的，用对话这条线路上的那个模型
    const model = run({ type: 'scout', spawn: true }, own({ model: 'gpt-6-luna', effort: null, off: false }))
    expect((await model.reply).omp).toMatchObject({ efforts: { scout: 'low' }, route: { model: { id: 'gpt-6-luna' } } })
    expect(model.issue.mock.calls[0]![1]).toEqual(target('1', 'gpt-6-luna'))
    // 就是对话的模型、用自己登录的会话：不换线路
    for (const r of [
      run({ type: 'scout', spawn: true }, own({ model: 'gpt-6-sol', effort: null, off: false })),
      run({ type: 'scout', spawn: true }, { platform: null, ...own({ model: 'x', effort: null, off: false }) }),
    ]) {
      expect((await r.reply).omp.route).toBeUndefined()
      expect(r.issue).not.toHaveBeenCalled()
    }
    expect((await run({}, own({ model: null, effort: null, off: true })).reply).omp.off).toBe(true)
    expect((await run({}).reply).omp.off).toBeUndefined()
  })
})

describe('subagentRouteKey', () => {
  it('相同模型换账号或来源时使用不同路线，不覆盖运行中的目标', () => {
    const targets: SubagentTarget[] = [
      target('1', 'm'),
      { ...target('1', 'm'), account: 'other@b.c' } as SubagentTarget,
      { kind: 'custom', providerId: '1', model: 'm' },
    ]
    const keys = targets.map(t => subagentRouteKey('s1', 'explore', t))
    expect(new Set(keys).size).toBe(3)
  })
})

describe('网关的候选接口', () => {
  let server: Server
  afterEach(() => {
    server?.closeAllConnections()
    server?.close()
  })
  const start = async () => {
    const upstream = vi.fn(async () => new Response('ok'))
    const subagentOptions = vi.fn(async (token: string, request: unknown) =>
      token === 'options-secret' ? { echo: request } : null,
    )
    server = platformGateway({
      sessions: new Map([['s', { recordId: 's', secret: 'session-secret' }]]),
      record: () => record(),
      account: () => 'a@b.c',
      fetch: upstream,
      subagentOptions,
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`
    const post = (path: string, token: string, body: unknown = { type: 'explore' }) =>
      fetch(url + path, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: typeof body === 'string' ? body : JSON.stringify(body),
      })
    return { upstream, subagentOptions, post }
  }

  it('密钥对才回；不对 401；坏 JSON 400；过大 413', async () => {
    const { post, subagentOptions } = await start()
    const ok = await post(SUBAGENT_OPTIONS_PATH, 'options-secret')
    expect(ok.status).toBe(200)
    expect(await ok.json()).toEqual({ echo: { type: 'explore' } })
    expect((await post(SUBAGENT_OPTIONS_PATH, 'wrong')).status).toBe(401)
    expect((await post(SUBAGENT_OPTIONS_PATH, 'options-secret', '{bad')).status).toBe(400)
    subagentOptions.mockClear()
    expect((await post(SUBAGENT_OPTIONS_PATH, 'options-secret', 'x'.repeat(70_000))).status).toBe(413)
    expect(subagentOptions).not.toHaveBeenCalled()
  })

  it('查候选的密钥发不了模型请求', async () => {
    const { post, upstream } = await start()
    const res = await post('/v1/messages', 'options-secret', { model: 'gpt-6-sol' })
    expect(res.status).toBe(401)
    expect(upstream).not.toHaveBeenCalled()
  })
})
