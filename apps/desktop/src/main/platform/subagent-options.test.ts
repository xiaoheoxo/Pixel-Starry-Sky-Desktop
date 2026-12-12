// 主模型调度：网关现算候选（docs/ui/subagent-model-dispatch.md §3、§4）
import { once } from 'node:events'
import type { Server } from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SessionRecord } from '@pixelsky/protocol'
import type { DispatchCatalog } from '../../shared/subagent-dispatch'
import { parseSubagentSettings, type SubagentSite, type SubagentTarget } from '../../shared/types/subagents'
import { platformGateway } from './gateway'
import {
  SUBAGENT_OPTIONS_PATH,
  answerOmpSubagent,
  answerSubagentOptions,
  staleSubagentKey,
  subagentRouteKey,
} from './subagent-options'

const target = (groupId: string, model: string): SubagentTarget => ({
  kind: 'platform',
  groupId,
  account: 'a@b.c',
  model,
})
const RULE = {
  main: { site: { kind: 'platform', groupId: '1' }, model: 'gpt-6-sol' },
  candidates: [
    { target: target('1', 'gpt-6-astra'), note: '', isDefault: true },
    { target: target('1', 'gpt-6-luna'), note: '便宜' },
    { target: target('2', 'other'), note: '' },
  ],
}
const settings = (over: Record<string, unknown> = {}) =>
  parseSubagentSettings({
    types: [{ id: 'explore', dispatch: { rules: [RULE], unruled: 'cheaper', ...over } }, { id: 'general' }],
  })
const record = (over: Partial<SessionRecord> = {}): SessionRecord =>
  ({
    id: 's',
    engine: 'pixel',
    model: 'gpt-6-sol',
    platform: { groupId: '1', account: 'a@b.c' },
    provider: null,
    ...over,
  }) as SessionRecord

const PRICES: Record<string, { input: number; output: number }> = {
  'gpt-6-sol': { input: 2, output: 10 },
  'gpt-6-astra': { input: 10, output: 50 },
  'gpt-6-luna': { input: 0.1, output: 0.5 },
}
const catalog = async (site: SubagentSite | null): Promise<DispatchCatalog> => ({
  problem: () => null,
  siteModels: site ? Object.keys(PRICES) : [],
  price: m => PRICES[m] ?? null,
})
const ask = (request: unknown, rec = record(), s = settings()) => {
  const issue = vi.fn((_type: string, t: SubagentTarget) => ({ route: { model: { id: t.model } }, secret: 'k' }))
  return { issue, reply: answerSubagentOptions({ settings: s, record: rec, request, catalog, issue }) }
}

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

describe('staleSubagentKey', () => {
  const prefix = 's1#subagent:'

  it('相同模型换账号或来源时使用不同路线，不覆盖运行中的目标', () => {
    const targets: SubagentTarget[] = [
      target('1', 'm'),
      { ...target('1', 'm'), account: 'other@b.c' } as SubagentTarget,
      { kind: 'custom', providerId: '1', model: 'm' },
    ]
    const keys = targets.map(t => subagentRouteKey('s1', 'explore', t))
    expect(new Set(keys).size).toBe(3)
    expect(keys.every(k => !staleSubagentKey(k, prefix, new Set()))).toBe(true)
  })

  it('固定站点的类型：没用到才作废', () => {
    expect(staleSubagentKey(`${prefix}explore`, prefix, new Set())).toBe(true)
    expect(staleSubagentKey(`${prefix}explore`, prefix, new Set([`${prefix}explore`]))).toBe(false)
  })

  it('主模型选的路线不清：旁聊也会算一次环境，这时子任务可能还在跑', () => {
    expect(staleSubagentKey(`${prefix}explore@1/gpt-6-luna`, prefix, new Set())).toBe(false)
  })

  it('别的会话和主会话自己的不动', () => {
    expect(staleSubagentKey('s2#subagent:explore', prefix, new Set())).toBe(false)
    expect(staleSubagentKey('s1', prefix, new Set())).toBe(false)
  })
})

describe('answerSubagentOptions', () => {
  it('明确跟随主会话不查询被覆盖的调度目录', async () => {
    const lookup = vi.fn().mockRejectedValue(new Error('offline'))
    const reply = await answerSubagentOptions({
      settings: settings(),
      record: record({ subagentOverrides: [{ type: 'explore', model: null }] }),
      request: { type: 'explore', configure: true, pick: true },
      catalog: lookup,
      issue: () => null,
    })
    expect(reply.override).toEqual({ model: null })
    expect(lookup).not.toHaveBeenCalled()
  })
  it('session model override takes precedence over dispatch, restricted to the current source', async () => {
    const rec = record({ subagentOverrides: [{ type: 'explore', model: 'gpt-6-luna', effort: 'high' }] })
    const { reply, issue } = ask({ type: 'explore', pick: true, configure: true, model: 'gpt-6-astra' }, rec)
    expect((await reply).override).toMatchObject({ model: 'gpt-6-luna', effort: 'high', secret: 'k' })
    expect(issue).toHaveBeenCalledWith('explore', target('1', 'gpt-6-luna'))
    expect((await reply).pick).toBeUndefined()
    await expect(
      ask({ type: 'explore', configure: true }, record({ subagentOverrides: [{ type: 'explore', model: 'other' }] }))
        .reply,
    ).rejects.toThrow()
  })

  it('effort-only override preserves dispatch; explicit main-model override disables the type route', async () => {
    const req = { type: 'explore', pick: true, configure: true }
    const effort = await ask(req, record({ subagentOverrides: [{ type: 'explore', effort: 'low' }] })).reply
    expect(effort.override).toEqual({ effort: 'low' })
    expect(effort.pick).toMatchObject({ outcome: 'route' })
    const follow = await ask(req, record({ subagentOverrides: [{ type: 'explore', model: null, effort: null }] })).reply
    expect(follow.override).toEqual({ model: null, effort: null })
    expect(follow.pick).toBeUndefined()
    expect((await ask(req, record()).reply).override).toBeUndefined()
  })

  it('live：类型现在的站点、强度等一起回（改了设置不用重启会话）；不带 live 的旧命令行照旧', async () => {
    const s = parseSubagentSettings({
      types: [
        { id: 'general', target: target('2', 'gpt-6.2-sol'), effort: 'high', maxMinutes: 60, instructions: '简短' },
        { id: 'explore', target: target('2', 'm'), enabled: false },
      ],
      fallback: false,
    })
    const request = { type: 'general', pick: true, configure: true, live: true }
    const { reply, issue } = ask(request, record(), s)
    expect(await reply).toMatchObject({
      pick: { outcome: 'self' },
      current: {
        tools: 'all',
        maxMs: 3_600_000,
        instructions: '简短',
        effort: 'high',
        fallback: false,
        route: { model: { id: 'gpt-6.2-sol' } },
        secret: 'k',
      },
    })
    expect(issue).toHaveBeenCalledWith('general', target('2', 'gpt-6.2-sol'))
    expect(await ask({ ...request, live: undefined }, record(), s).reply).not.toHaveProperty('current')
    expect(await ask({ ...request, type: 'explore' }, record(), s).reply).not.toHaveProperty('current')
    // 本会话单独指定了模型：不给类型的站点发密钥，其余照回
    const over = ask(request, record({ subagentOverrides: [{ type: 'general', model: null }] } as never), s)
    expect((await over.reply).current).toMatchObject({ effort: 'high', maxMs: 3_600_000 })
    expect((await over.reply).current).not.toHaveProperty('route')
    expect(over.issue).not.toHaveBeenCalled()
    // 主模型调度的类型：站点由调度定
    expect((await ask({ ...request, type: 'explore' }).reply).current).not.toHaveProperty('route')
    // 站点不能用了：跟随主会话
    const gone = await answerSubagentOptions({ settings: s, record: record(), request, catalog, issue: () => null })
    expect(gone.current).toMatchObject({ effort: 'high' })
    expect(gone.current).not.toHaveProperty('route')
  })

  it('只列候选时不发密钥', async () => {
    const { issue, reply } = ask({ type: 'explore' })
    expect(await reply).toEqual({
      currentModel: 'gpt-6-sol',
      options: [
        { model: 'gpt-6-astra', note: '', outside: false },
        { model: 'gpt-6-luna', note: '便宜', outside: false },
      ],
      defaultModel: 'gpt-6-astra',
    })
    expect(issue).not.toHaveBeenCalled()
  })

  it('选列表里的：发密钥；不填用默认；列表外的不发', async () => {
    const chosen = ask({ type: 'explore', pick: true, model: 'gpt-6-luna' })
    expect((await chosen.reply).pick).toMatchObject({ outcome: 'route', source: 'chosen', secret: 'k', outside: false })
    expect(chosen.issue).toHaveBeenCalledWith('explore', target('1', 'gpt-6-luna'))
    const dflt = ask({ type: 'explore', pick: true })
    expect((await dflt.reply).pick).toMatchObject({ outcome: 'route', source: 'default' })
    const bad = ask({ type: 'explore', pick: true, model: 'other' })
    expect((await bad.reply).pick).toEqual({ outcome: 'rejected' })
    expect(bad.issue).not.toHaveBeenCalled()
  })

  it('分组外：打开开关后才能选，标上分组外', async () => {
    const { reply } = ask({ type: 'explore', pick: true, model: 'other' }, record(), settings({ outsideGroup: true }))
    expect((await reply).pick).toMatchObject({ outcome: 'route', outside: true })
  })

  it('会话换了分组：同名主模型立刻不按原规则走，原来的同分组模型不再给', async () => {
    const moved = record({ platform: { groupId: '2', account: 'a@b.c' } })
    const { issue, reply } = ask({ type: 'explore', pick: true, model: 'gpt-6-astra' }, moved)
    const out = await reply
    // 分组 2 的 gpt-6-sol 没写规则：不比它贵的，gpt-6-astra 更贵
    expect(out.options.map(o => o.model)).toEqual(['gpt-6-luna'])
    expect(out.pick).toEqual({ outcome: 'rejected' })
    expect(issue).not.toHaveBeenCalled()
  })

  it('没写规则：不填用主模型自己；写自己的名字也算', async () => {
    const rec = record({ model: 'gpt-6-astra' })
    const s = parseSubagentSettings({ types: [{ id: 'explore', dispatch: { rules: [] } }] })
    expect((await ask({ type: 'explore', pick: true }, rec, s).reply).pick).toEqual({ outcome: 'self' })
    const own = await ask({ type: 'explore', pick: true, model: 'gpt-6-astra' }, rec, s).reply
    expect(own.pick).toEqual({ outcome: 'self' })
    // 规则里没列自己时，写自己不行
    const ruled = await ask({ type: 'explore', pick: true, model: 'gpt-6-sol' }).reply
    expect(ruled.pick).toEqual({ outcome: 'rejected' })
  })

  it('用自己的登录、类型关了、删了、不是这种类型：用主模型自己', async () => {
    const own = record({ platform: null, provider: null })
    expect((await ask({ type: 'explore', pick: true }, own).reply).pick).toEqual({ outcome: 'self' })
    for (const type of ['general', 'gone', 1]) {
      expect((await ask({ type, pick: true }).reply).pick).toEqual({ outcome: 'self' })
    }
    const off = parseSubagentSettings({ types: [{ id: 'explore', enabled: false, dispatch: { rules: [RULE] } }] })
    expect((await ask({ type: 'explore', pick: true }, record(), off).reply).pick).toEqual({ outcome: 'self' })
  })

  it('记录没写模型才用命令行报的；[1m] 去掉', async () => {
    const reported = await ask({ type: 'explore', mainModel: 'gpt-6-sol' }, record({ model: null })).reply
    expect(reported.currentModel).toBe('gpt-6-sol')
    const lied = await ask({ type: 'explore', mainModel: 'evil' }).reply
    expect(lied.currentModel).toBe('gpt-6-sol')
    const long = await ask({ type: 'explore' }, record({ model: 'gpt-6-sol[1m]' })).reply
    expect(long.defaultModel).toBe('gpt-6-astra')
  })

  it('临到发密钥时不能用了：当不允许', async () => {
    const reply = await answerSubagentOptions({
      settings: settings(),
      record: record(),
      request: { type: 'explore', pick: true },
      catalog,
      issue: () => null,
    })
    expect(reply.pick).toEqual({ outcome: 'rejected' })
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
