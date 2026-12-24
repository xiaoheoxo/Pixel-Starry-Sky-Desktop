// Codex 回退 / 分叉（docs/codex-engine.md「回退与分叉」）：截断点纯函数 + 宿主 + 假 Codex
import { codexSideConfig } from '../src/codex/oneshot'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { HostEvent } from '@pixelsky/protocol'
import { CodexAdapter, EngineHost } from '../src'
import { codexAnchor, readCodexTurns, revertTarget, turnInfo, type CodexTurnInfo } from '../src/codex/branch'
import { NATIVE_TEXT } from '../src/native/text'
import { makeTmp, removeTmp } from './helpers/tmp'

const turn = (id: string, ...clientIds: string[]): CodexTurnInfo => ({ id, clientIds })

describe('Codex 截断点（纯函数）', () => {
  const turns = [turn('t1', 'm0'), turn('t2', 'm1'), turn('t3', 'm2', 'g1')]
  it('普通：最早含有被移除消息的一轮的前一轮', () => {
    expect(codexAnchor(turns, ['m1', 'm2'])).toEqual({ at: 't1' })
    expect(codexAnchor(turns, ['m2', 'g1'])).toEqual({ at: 't2' })
    // 被移除的 id 顺序不影响：按轮次位置找最早的
    expect(codexAnchor(turns, ['g1', 'm1'])).toEqual({ at: 't1' })
  })
  it('同一轮里还有保留的消息（steer 追加进当前轮）：整轮截不开，找不到', () => {
    // 回退 / 分叉到 g1：m2 要保留，但它和 g1 在同一轮
    expect(codexAnchor(turns, ['g1'])).toBeNull()
    expect(codexAnchor([turn('t1', 'm0', 'g0')], ['g0'])).toBeNull()
  })
  it('回退到第一条：一轮都不保留', () => {
    expect(codexAnchor(turns, ['m0', 'm1', 'm2'])).toEqual({ at: null })
  })
  it('被移除的消息没发到 Codex：保留全部轮次', () => {
    // unchanged：线程里什么都不用动，宿主不改待执行的回退 / 分叉
    expect(codexAnchor(turns, ['never-sent'])).toEqual({ at: 't3', unchanged: true })
  })
  it('没有 clientId（老会话）或读不到轮次：找不到', () => {
    expect(codexAnchor([turn('t1'), turn('t2')], ['m0'])).toBeNull()
    expect(codexAnchor([], ['m0'])).toBeNull()
  })
  it('读轮次：full 视图每页带 limit 翻完（不带时长线程单帧能超过协议上限）', async () => {
    const all = Array.from({ length: 12 }, (_, i) => ({
      id: `t${i}`,
      items: [{ type: 'userMessage', clientId: `m${i}` }],
    }))
    const calls: Record<string, unknown>[] = []
    const proc = {
      request: async (_method: string, params: Record<string, unknown>) => {
        calls.push(params)
        const start = Number(params.cursor) || 0
        const size = Number(params.limit) || all.length
        return {
          data: all.slice(start, start + size),
          nextCursor: start + size < all.length ? String(start + size) : null,
        }
      },
    }
    const turns = await readCodexTurns(proc as never, 'th')
    expect(turns.map(t => t.clientIds[0])).toEqual(all.map((_, i) => `m${i}`))
    expect(calls.length).toBeGreaterThan(1)
    for (const params of calls) expect(params).toMatchObject({ itemsView: 'full', limit: expect.any(Number) })
  })
  describe('按 turn id 对位（从终端导入的线程，docs/ui/codex-resume.md §4.7）', () => {
    // 终端里发的消息没有 clientId：用户条目 id 就是 turn id
    const imported = [turn('t1'), turn('t2'), turn('t3')]
    it('turn id 无条件参与匹配：最早含有被移除消息的一轮的前一轮', () => {
      expect(codexAnchor(imported, ['t2', 't3'])).toEqual({ at: 't1' })
      expect(codexAnchor(imported, ['t3'])).toEqual({ at: 't2' })
      expect(codexAnchor(imported, ['t1', 't2', 't3'])).toEqual({ at: null })
      // 不带 byTurnId 也认 turn id（像素星空的消息 id 是 v4、turn id 是 v7，不会误中）
      expect(codexAnchor(imported, ['t2'], { byTurnId: true })).toEqual({ at: 't1' })
    })
    it('clientId 和 turn id 混在一起（导入后又在像素星空里聊了）', () => {
      const mixed = [turn('t1'), turn('t2'), turn('t3', 'm0'), turn('t4', 'm1')]
      expect(codexAnchor(mixed, ['m1', 't2'])).toEqual({ at: 't1' })
      expect(codexAnchor(mixed, ['m0'])).toEqual({ at: 't2' })
    })
    it('线程是像素星空以前发的（轮次同时带 clientId）：按 turn id 回退照样截得开', () => {
      // 导入来的用户条目 id 是 turn id，不是 clientId；第一条的 clientId 不算「保留的消息」
      const sent = [turn('t1', 'c1'), turn('t2', 'c2'), turn('t3', 'c3')]
      expect(codexAnchor(sent, ['t3'], { byTurnId: true })).toEqual({ at: 't2' })
      expect(codexAnchor(sent, ['t1', 't2', 't3'], { byTurnId: true })).toEqual({ at: null })
      expect(codexAnchor(sent, ['t2', 't3'])).toEqual({ at: 't1' })
    })
    it('byTurnId：被移除的消息都不在线程里 → 保留全部；不带 byTurnId 时老规则不变（找不到）', () => {
      expect(codexAnchor(imported, ['never-sent'], { byTurnId: true })).toEqual({ at: 't3', unchanged: true })
      expect(codexAnchor(imported, ['never-sent'])).toBeNull()
      expect(codexAnchor([], ['x'], { byTurnId: true })).toBeNull()
    })
    it('引导消息（<turn id>-u1）归到它所在的那一轮：这一轮的第一条话还保留着 → 截不开，找不到（最后一轮）', () => {
      expect(codexAnchor(imported, ['t3-u1'], { byTurnId: true })).toBeNull()
      expect(codexAnchor(imported, ['t3-u1', 't3-u2'], { byTurnId: true })).toBeNull()
    })
    it('引导消息在中间某一轮：被移除的里有它的下一轮也一样，找不到（不能留下半轮）', () => {
      expect(codexAnchor(imported, ['t2-u1', 't3'], { byTurnId: true })).toBeNull()
      expect(codexAnchor(imported, ['t2-u1'], { byTurnId: true })).toBeNull()
      // 引导消息在更晚的一轮，最早命中的是前面保留着第一条的那一轮
      expect(codexAnchor(imported, ['t2-u1', 't3', 't3-u1'], { byTurnId: true })).toBeNull()
    })
    it('同时移除这一轮自己的话时整轮去掉；引导消息只是跟着一起走', () => {
      expect(codexAnchor(imported, ['t3', 't3-u1'], { byTurnId: true })).toEqual({ at: 't2' })
      expect(codexAnchor(imported, ['t2', 't2-u1', 't3'], { byTurnId: true })).toEqual({ at: 't1' })
      expect(codexAnchor(imported, ['t1', 't1-u1', 't2', 't3'], { byTurnId: true })).toEqual({ at: null })
    })
    it('像素星空发的轮次（带 clientId）里的引导消息：第一条保留就找不到；第一条的 clientId 一起移除就截得开', () => {
      const sent = [turn('t1', 'c1'), turn('t2', 'c2')]
      expect(codexAnchor(sent, ['t2-u1'], { byTurnId: true })).toBeNull()
      expect(codexAnchor(sent, ['c2', 't2-u1'], { byTurnId: true })).toEqual({ at: 't1' })
    })
    it('不像引导消息的 id（后缀不是数字、不是这一轮的）不算', () => {
      expect(codexAnchor(imported, ['t3-ux'], { byTurnId: true })).toEqual({ at: 't3', unchanged: true })
      expect(codexAnchor(imported, ['t3-u'], { byTurnId: true })).toEqual({ at: 't3', unchanged: true })
      expect(codexAnchor(imported, ['t9-u1'], { byTurnId: true })).toEqual({ at: 't3', unchanged: true })
    })
    it('按 clientId 匹配的老规则不变：整轮里有保留的用户消息，截不开', () => {
      expect(codexAnchor([turn('t1', 'm0', 'g0')], ['g0'], { byTurnId: true })).toBeNull()
    })
  })
  it('revertTarget：at 的下一轮；at 是最后一轮不用动；找不到', () => {
    expect(revertTarget(turns, 't1')).toBe('t2')
    expect(revertTarget(turns, 't2')).toBe('t3')
    expect(revertTarget(turns, 't3')).toBeNull()
    expect(revertTarget(turns, 'nope')).toBe('missing')
  })
  it('turnInfo：只取用户消息的 clientId', () => {
    expect(
      turnInfo({
        id: 't9',
        items: [
          { type: 'userMessage', clientId: 'a' },
          { type: 'agentMessage', clientId: 'x' },
          { type: 'userMessage', clientId: null },
          { type: 'userMessage', clientId: 'b' },
        ],
      }),
    ).toEqual({ id: 't9', clientIds: ['a', 'b'] })
  })
})

let root: string, host: EngineHost | undefined, events: HostEvent[]
beforeEach(() => {
  root = makeTmp('codex-branch')
  events = []
})
afterEach(async () => {
  await host?.shutdown()
  host = undefined
  removeTmp(root)
})
const wait = async (fn: () => boolean): Promise<void> => {
  for (let i = 0; i < 500; i++) {
    if (fn()) return
    await new Promise(r => setTimeout(r, 10))
  }
  throw new Error('Codex test timed out')
}
const stateFile = (): string => join(root, 'state', 'threads.json')
const threads = (): Record<string, { id: string; clientId: string | null }[]> =>
  JSON.parse(readFileSync(stateFile(), 'utf8'))
const clientIds = (thread: string): (string | null)[] => threads()[thread].map(t => t.clientId)

function setup(env: Record<string, string> = {}) {
  const log = join(root, 'rpc.jsonl')
  const adapter = new CodexAdapter({
    launcher: { command: process.execPath, args: [fileURLToPath(new URL('./fakes/fake-codex.mjs', import.meta.url))] },
    env: { ...process.env, FAKE_CODEX_LOG: log, FAKE_CODEX_STATE_DIR: join(root, 'state'), ...env },
    launchOptions: () => ({ askQuestions: true, steeringValidated: true }),
  })
  host = new EngineHost({
    dataDir: join(root, 'engine'),
    adapters: { codex: adapter },
    emit: e => events.push(e),
    idleMs: 60_000,
  })
  const session = host.createSession({
    projectId: host.addProject(root).id,
    engine: 'codex',
    model: 'fake-codex',
    effort: 'high',
    permissionMode: 'ask',
  })
  const messages = (): { method?: string; params?: Record<string, unknown> }[] =>
    existsSync(log)
      ? readFileSync(log, 'utf8')
          .trim()
          .split('\n')
          .map(line => JSON.parse(line))
      : []
  /** 发一条消息并等这一轮结束；消息 id 为 m0、m1… */
  const say = async (sessionId: string, text: string, clientMessageId: string): Promise<void> => {
    const done = () => host!.open(sessionId).items.filter(i => i.kind === 'turn_stats').length
    const before = done()
    await host!.send(sessionId, { text, clientMessageId })
    await wait(() => done() === before + 1 && host!.open(sessionId).state === 'idle')
  }
  const conversation = async (texts: string[]): Promise<void> => {
    for (const [i, text] of texts.entries()) await say(session.id, text, `m${i}`)
  }
  return { adapter, session, messages, say, conversation }
}
const methods = (list: { method?: string }[]): (string | undefined)[] => list.map(m => m.method)
const notices = (id: string): string[] => host!.open(id).items.flatMap(i => (i.kind === 'notice' ? [i.text] : []))

// 每条要起几个假 Codex 进程（会话 + 读轮次的临时进程），完整检查并发跑时会超过默认的 5 秒
describe('Codex 回退', { timeout: 20_000 }, () => {
  it('回退后下次发消息先 thread/revert（beforeTurnId 是被移除的第一轮）再 turn/start；轮次分页也能定位', async () => {
    const { session, messages, say, conversation } = setup({ FAKE_CODEX_PAGE: '1' })
    await conversation(['一', '二', '三'])
    const result = await host!.rewind(session.id, 'm1')
    expect(result.text).toBe('二')
    // 截断点 = 最后保留的一轮；Codex 记录这时还没动
    expect(host!.open(session.id).record.pendingRewind).toBe('turn-1')
    expect(clientIds('fake-thread')).toEqual(['m0', 'm1', 'm2'])
    const from = messages().length
    await say(session.id, '新的', 'n0')
    const sent = messages().slice(from)
    expect(sent.filter(m => m.method === 'thread/revert')).toEqual([
      expect.objectContaining({ params: { threadId: 'fake-thread', beforeTurnId: 'turn-2' } }),
    ])
    const order = methods(sent)
    expect(order.indexOf('thread/resume')).toBeLessThan(order.indexOf('thread/revert'))
    expect(order.indexOf('thread/revert')).toBeLessThan(order.indexOf('turn/start'))
    expect(clientIds('fake-thread')).toEqual(['m0', 'n0'])
    expect(host!.open(session.id).record.pendingRewind ?? null).toBeNull()
    expect(notices(session.id)).toEqual([])
  })

  it('回退后撤销再发：不调 thread/revert，上下文完整', async () => {
    const { session, messages, say, conversation } = setup()
    await conversation(['一', '二', '三'])
    await host!.rewind(session.id, 'm1')
    await host!.undoRewind(session.id)
    expect(host!.open(session.id).record.pendingRewind ?? null).toBeNull()
    const from = messages().length
    await say(session.id, '四', 'n0')
    expect(methods(messages().slice(from))).not.toContain('thread/revert')
    expect(clientIds('fake-thread')).toEqual(['m0', 'm1', 'm2', 'n0'])
  })

  it('回退到最后一条之外的消息都没发到 Codex：保留全部、不调 thread/revert', async () => {
    const { session, messages, say, conversation } = setup()
    await conversation(['一', '二'])
    // 界面里有这条消息、Codex 里没有：把 m1 的 clientId 改掉模拟发送失败
    const data = threads()
    data['fake-thread'][1].clientId = 'other'
    writeFileSync(stateFile(), JSON.stringify(data))
    await host!.rewind(session.id, 'm1')
    // 什么都不用动：不写 pendingRewind
    expect(host!.open(session.id).record.pendingRewind ?? null).toBeNull()
    const from = messages().length
    await say(session.id, '三', 'n0')
    expect(methods(messages().slice(from))).not.toContain('thread/revert')
    expect(clientIds('fake-thread')).toEqual(['m0', 'other', 'n0'])
  })

  it('回退到第一条：开新线程，不 resume、不 revert，也没有提示', async () => {
    const { session, messages, say, conversation } = setup()
    await conversation(['一', '二'])
    await host!.rewind(session.id, 'm0')
    const record = host!.open(session.id).record
    expect(record.engineSessionId ?? null).toBeNull()
    expect(record.pendingRewind ?? null).toBeNull()
    const from = messages().length
    await say(session.id, '新的', 'n0')
    const sent = methods(messages().slice(from))
    expect(sent).toContain('thread/start')
    expect(sent).not.toContain('thread/resume')
    expect(sent).not.toContain('thread/revert')
    expect(host!.open(session.id).record.engineSessionId).not.toBe('fake-thread')
    expect(notices(session.id)).toEqual([])
  })

  it('找不到截断点（Codex 记录没了）：新线程 + 提示里写 Codex', async () => {
    const { session, say, conversation } = setup()
    await conversation(['一', '二'])
    rmSync(stateFile())
    await host!.rewind(session.id, 'm1')
    expect(host!.open(session.id).record.engineSessionId ?? null).toBeNull()
    expect(notices(session.id)).toEqual([
      '无法在 Codex 记录中回退到这条消息，已开始新的引擎会话，下一条消息会带上之前对话的交接',
    ])
    await say(session.id, '新的', 'n0')
    expect(host!.open(session.id).record.engineSessionId).toBeTruthy()
  })

  it('启动时 thread/revert 失败（截断点已不在记录里）：改开新线程，把回退后的聊天注进去并提示', async () => {
    const { session, say, conversation } = setup()
    await conversation(['一', '二', '三'])
    await host!.rewind(session.id, 'm1')
    // 回退之后、下次启动之前记录被改动：turn-2 不见了
    const data = threads()
    data['fake-thread'] = data['fake-thread'].filter(t => t.id !== 'turn-1')
    writeFileSync(stateFile(), JSON.stringify(data))
    await say(session.id, '新的', 'n0')
    // 回退到 m1 之前：留下的只有第一轮
    expect(notices(session.id)).toEqual([NATIVE_TEXT.resumeLost(1, 'Codex')])
    expect(host!.open(session.id).record.pendingRewind ?? null).toBeNull()
    expect(host!.open(session.id).record.engineSessionId).not.toBe('fake-thread')
  })
})

// 每条要起几个假 Codex 进程（会话 + 读轮次的临时进程），完整检查并发跑时会超过默认的 5 秒
describe('Codex 旁聊（docs/ui/codex-sidechat.md）', { timeout: 20_000 }, () => {
  it('单次进程临时分叉（只读、不审批、会话目录），回答带上下文；不落盘，主对话和线程不变', async () => {
    const { session, messages, conversation } = setup()
    await conversation(['一', '二'])
    const before = host!.open(session.id).items.length
    const from = messages().length
    const answer = await host!.sideQuestion(session.id, '刚才说了什么', [{ question: '前一问', answer: '前一答' }])
    expect(answer).toContain('刚才说了什么')
    expect(answer).toContain('前一问')
    const sent = messages().slice(from)
    expect(sent.filter(m => m.method === 'thread/fork')).toEqual([
      expect.objectContaining({
        params: expect.objectContaining({
          threadId: 'fake-thread',
          ephemeral: true,
          excludeTurns: true,
          sandbox: 'read-only',
          approvalPolicy: 'never',
          cwd: root,
        }),
      }),
    ])
    expect(sent.find(m => m.method === 'thread/fork')!.params).toMatchObject({ modelProvider: expect.any(String) })
    expect(sent.find(m => m.method === 'thread/fork')!.params).not.toHaveProperty('lastTurnId')
    // 会话在计划模式时线程记着计划：旁聊这一轮显式切回默认
    expect(sent.filter(m => m.method === 'turn/start')).toEqual([
      expect.objectContaining({
        params: expect.objectContaining({ collaborationMode: expect.objectContaining({ mode: 'default' }) }),
      }),
    ])
    expect(Object.keys(threads())).toEqual(['fake-thread'])
    expect(clientIds('fake-thread')).toEqual(['m0', 'm1'])
    expect(host!.open(session.id).items.length).toBe(before)
  })
  it('能查东西时：带上图片和附件，关掉用户的 MCP；没带附件参数的（手机）照旧不放开', async () => {
    const { session, messages, conversation } = setup()
    await conversation(['一'])
    const from = messages().length
    const dataBase64 = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.alloc(8)]).toString(
      'base64',
    )
    await host!.sideQuestion(session.id, '图里是什么', [], {
      attachments: [{ id: 'i1', name: 'a.png', mediaType: 'image/png', bytes: 16, width: 1, height: 1, dataBase64 }],
      files: [{ id: 'f1', name: 'a.txt', bytes: 3, lines: 1, encoding: 'utf-8', text: '附件内容' }],
    })
    const sent = messages().slice(from)
    expect(sent.find(m => m.method === 'thread/fork')!.params).toMatchObject({
      sandbox: 'read-only',
      approvalPolicy: 'never',
      config: { mcp_servers: {}, web_search: 'live' },
    })
    const inputOf = (list: ReturnType<typeof messages>) =>
      list.find(m => m.method === 'turn/start')!.params!.input as { text?: string }[]
    const input = inputOf(sent)
    expect(input[0]!.text).toContain('附件内容')
    expect(input[0]!.text).not.toContain('不能使用任何工具')
    expect(input[1]).toEqual({ type: 'image', url: `data:image/png;base64,${dataBase64}` })
    const plain = messages().length
    await host!.sideQuestion(session.id, '问', [])
    const old = messages().slice(plain)
    expect(old.find(m => m.method === 'thread/fork')!.params).not.toHaveProperty('config')
    expect(inputOf(old)[0]!.text).toContain('不能使用任何工具')
  })
  it('能查东西时的配置：用户的 MCP 逐个关掉；Windows 没开沙箱才替他开；设过的网页搜索不动', () => {
    expect(codexSideConfig({ mcp_servers: { 'a.b': { command: 'x' } } }, true)).toEqual({
      mcp_servers: { 'a.b': { enabled: false } },
      windows: { sandbox: 'unelevated' },
      web_search: 'live',
    })
    expect(codexSideConfig({ windows: { sandbox: 'elevated' }, web_search: 'disabled' }, true)).toEqual({
      mcp_servers: {},
    })
    expect(codexSideConfig({}, false)).toEqual({ mcp_servers: {}, web_search: 'live' })
  })
  it('会话是 Persistent：旁聊这一轮按 max（一轮可能跑很久，旁聊有超时）', async () => {
    const { session, messages, conversation } = setup()
    await conversation(['一'])
    await host!.update(session.id, { effort: 'persistent' })
    expect(host!.open(session.id).record.effort).toBe('persistent')
    const from = messages().length
    await host!.sideQuestion(session.id, '问', [])
    const start = messages()
      .slice(from)
      .filter(m => m.method === 'turn/start')
    expect(start).toEqual([expect.objectContaining({ params: expect.objectContaining({ effort: 'max' }) })])
  })
  it('回退了还没发新消息：分叉截到保留的最后一轮（lastTurnId），不带已撤掉的内容', async () => {
    const { session, messages, conversation } = setup()
    await conversation(['一', '二', '三'])
    await host!.rewind(session.id, 'm1')
    expect(host!.open(session.id).record.pendingRewind).toBe('turn-1')
    const from = messages().length
    await host!.sideQuestion(session.id, '问', [])
    expect(
      messages()
        .slice(from)
        .find(m => m.method === 'thread/fork')!.params,
    ).toMatchObject({
      threadId: 'fake-thread',
      lastTurnId: 'turn-1',
    })
    // 截断仍等主会话下次启动才做
    expect(clientIds('fake-thread')).toEqual(['m0', 'm1', 'm2'])
  })
  it('没发过消息：先在主对话里发一条', async () => {
    const { session } = setup()
    await expect(host!.sideQuestion(session.id, '问', [])).rejects.toThrow('先在主对话里发一条消息')
  })
})

describe('Codex 分叉', { timeout: 20_000 }, () => {
  it('新会话第一次发送走 thread/fork(lastTurnId)，原会话不变', async () => {
    const { session, messages, say, conversation } = setup()
    await conversation(['一', '二', '三'])
    const forked = await host!.forkSession(session.id, 'm2')
    expect(forked.text).toBe('三')
    expect(forked.record.engineSessionId ?? null).toBeNull()
    expect(forked.record.pendingFork).toEqual({ from: 'fake-thread', at: 'turn-2' })
    const from = messages().length
    await say(forked.record.id, '另一条路', 'f0')
    const sent = messages().slice(from)
    expect(sent.filter(m => m.method === 'thread/fork')).toEqual([
      expect.objectContaining({
        params: expect.objectContaining({ threadId: 'fake-thread', lastTurnId: 'turn-2', cwd: root }),
      }),
    ])
    expect(methods(sent)).not.toContain('thread/resume')
    const after = host!.open(forked.record.id).record
    expect(after.pendingFork ?? null).toBeNull()
    expect(after.engineSessionId).toMatch(/^fake-fork-/)
    expect(clientIds(after.engineSessionId!)).toEqual(['m0', 'm1', 'f0'])
    expect(clientIds('fake-thread')).toEqual(['m0', 'm1', 'm2'])
    expect(notices(forked.record.id)).toEqual([])
  })

  it('开分支带上整个会话、换到副本目录：thread/fork 从最后一轮接着，cwd 是副本（docs/ui/branch-merge.md §3.2）', async () => {
    const { session, messages, say, conversation } = setup()
    await conversation(['一', '二'])
    const copy = mkdtempSync(join(root, 'copy-'))
    const forked = await host!.forkSession(session.id, null, '副本里', {
      cwd: copy,
      branch: { copyId: 'c1', gitBranch: 'pixelsky/x', baseBranch: 'main', startCommit: 'abc' },
    })
    expect(forked.text).toBe('')
    expect(forked.record.pendingFork).toEqual({ from: 'fake-thread', at: 'turn-2' })
    const from = messages().length
    await say(forked.record.id, '在副本里', 'f0')
    expect(
      messages()
        .slice(from)
        .filter(m => m.method === 'thread/fork'),
    ).toEqual([
      expect.objectContaining({
        params: expect.objectContaining({ threadId: 'fake-thread', lastTurnId: 'turn-2', cwd: copy }),
      }),
    ])
    expect(clientIds(host!.open(forked.record.id).record.engineSessionId!)).toEqual(['m0', 'm1', 'f0'])
  })

  it('thread/fork 显式带 modelProvider：平台 / 自定义接口是网关的 provider，自己账号是 config 里的当前 provider', async () => {
    for (const [env, expected] of [
      [{ FAKE_CODEX_PROVIDER: 'openai' }, 'openai'],
      [{ PIXELSKY_CODEX_BASE_URL: 'http://127.0.0.1:9/v1', PIXELSKY_CODEX_TOKEN: 'tok' }, 'pixelsky-custom'],
    ] as const) {
      const { session, messages, say, conversation } = setup(env)
      if (expected === 'pixelsky-custom') await host!.update(session.id, { provider: { id: 'my-api' } })
      await conversation(['一', '二', '三'])
      const forked = await host!.forkSession(session.id, 'm2')
      await say(forked.record.id, '另一条路', 'f0')
      const fork = messages().find(m => m.method === 'thread/fork')
      expect(fork?.params?.modelProvider).toBe(expected)
      await host!.shutdown()
      host = undefined
      rmSync(join(root, 'state'), { recursive: true, force: true })
      rmSync(join(root, 'rpc.jsonl'), { force: true })
    }
  })

  it('分叉到第一条：新线程，没有 pendingFork，也不调 thread/fork', async () => {
    const { session, messages, say, conversation } = setup()
    await conversation(['一', '二'])
    const forked = await host!.forkSession(session.id, 'm0')
    expect(forked.record.engineSessionId ?? null).toBeNull()
    expect(forked.record.pendingFork ?? null).toBeNull()
    const from = messages().length
    await say(forked.record.id, '新的', 'f0')
    const sent = methods(messages().slice(from))
    expect(sent).toContain('thread/start')
    expect(sent).not.toContain('thread/fork')
    expect(sent).not.toContain('thread/resume')
    expect(notices(forked.record.id)).toEqual([])
  })

  it('找不到截断点：分叉出的会话没有上下文，提示里写 Codex', async () => {
    const { session, conversation } = setup()
    await conversation(['一', '二'])
    rmSync(stateFile())
    const forked = await host!.forkSession(session.id, 'm1')
    expect(forked.record.pendingFork ?? null).toBeNull()
    expect(notices(forked.record.id)).toEqual([
      '无法在 Codex 记录中找到这条消息，分叉出的会话是新的引擎会话，第一条消息会带上之前对话的交接',
    ])
  })

  it('还没启动的分叉会话再回退：按原线程重算 pendingFork，不会带上已移除的消息', async () => {
    const { session, messages, say, conversation } = setup()
    await conversation(['一', '二', '三'])
    const forked = await host!.forkSession(session.id, 'm2')
    await host!.rewind(forked.record.id, 'm1')
    expect(host!.open(forked.record.id).record.pendingFork).toEqual({ from: 'fake-thread', at: 'turn-1' })
    // 撤销回退：pendingFork 回到回退之前
    await host!.undoRewind(forked.record.id)
    expect(host!.open(forked.record.id).record.pendingFork).toEqual({ from: 'fake-thread', at: 'turn-2' })
    await host!.rewind(forked.record.id, 'm1')
    const from = messages().length
    await say(forked.record.id, '另一条路', 'f0')
    const sent = messages().slice(from)
    expect(sent.filter(m => m.method === 'thread/fork')).toEqual([
      expect.objectContaining({ params: expect.objectContaining({ threadId: 'fake-thread', lastTurnId: 'turn-1' }) }),
    ])
    expect(clientIds(host!.open(forked.record.id).record.engineSessionId!)).toEqual(['m0', 'f0'])
  })

  it('还没启动的分叉会话回退到第一条：清掉 pendingFork，开新线程', async () => {
    const { session, messages, say, conversation } = setup()
    await conversation(['一', '二'])
    const forked = await host!.forkSession(session.id, 'm1')
    await host!.rewind(forked.record.id, 'm0')
    expect(host!.open(forked.record.id).record.pendingFork ?? null).toBeNull()
    const from = messages().length
    await say(forked.record.id, '新的', 'f0')
    const sent = methods(messages().slice(from))
    expect(sent).toContain('thread/start')
    expect(sent).not.toContain('thread/fork')
  })

  it('从还没启动的分叉会话再分叉：从原线程算截断点', async () => {
    const { session, conversation } = setup()
    await conversation(['一', '二', '三'])
    const first = await host!.forkSession(session.id, 'm2')
    const second = await host!.forkSession(first.record.id, 'm1')
    expect(second.record.pendingFork).toEqual({ from: 'fake-thread', at: 'turn-1' })
    expect(notices(second.record.id)).toEqual([])
    // 原线程没了：和普通分叉一样给提示
    rmSync(stateFile())
    const third = await host!.forkSession(first.record.id, 'm1')
    expect(third.record.pendingFork ?? null).toBeNull()
    expect(notices(third.record.id)).toEqual([
      '无法在 Codex 记录中找到这条消息，分叉出的会话是新的引擎会话，第一条消息会带上之前对话的交接',
    ])
  })

  it('分叉时原线程已经没了：改开新线程，把分叉点之前的聊天注进去并提示，清掉 pendingFork', async () => {
    const { session, say, conversation } = setup()
    await conversation(['一', '二', '三'])
    const forked = await host!.forkSession(session.id, 'm2')
    const data = threads()
    delete data['fake-thread']
    writeFileSync(stateFile(), JSON.stringify(data))
    await say(forked.record.id, '另一条路', 'f0')
    // 从 m2 分叉：带过去的是前两轮
    expect(notices(forked.record.id)).toEqual([NATIVE_TEXT.resumeLost(2, 'Codex')])
    const after = host!.open(forked.record.id).record
    expect(after.pendingFork ?? null).toBeNull()
    expect(after.engineSessionId).toBeTruthy()
  })
})

// 新版 Codex 线程绑死 provider，换额度来源后 resume 接不上：分叉到新来源接着聊（docs/codex-engine.md §15）
describe('Codex 换来源接线程', { timeout: 20_000 }, () => {
  const gateway = {
    FAKE_CODEX_PROVIDER: 'openai',
    PIXELSKY_CODEX_BASE_URL: 'http://127.0.0.1:9/v1',
    PIXELSKY_CODEX_TOKEN: 'tok',
    FAKE_CODEX_PROVIDER_LOCK: '1',
  }
  it('自己账号换到自定义接口：resume 被拒后 thread/fork 带新 provider，上下文整条带过去，不开新线程、不提示、不注入', async () => {
    const { session, messages, say, conversation } = setup(gateway)
    await conversation(['一', '二'])
    expect(host!.open(session.id).record.engineSessionId).toBe('fake-thread')
    await host!.update(session.id, { provider: { id: 'my-api' } })
    const from = messages().length
    await say(session.id, '三', 'm2')
    const sent = messages().slice(from)
    expect(sent.filter(m => m.method === 'thread/fork')).toEqual([
      expect.objectContaining({
        params: expect.objectContaining({ threadId: 'fake-thread', modelProvider: 'pixelsky-custom' }),
      }),
    ])
    expect(methods(sent)).not.toContain('thread/start')
    expect(methods(sent)).not.toContain('thread/inject_items')
    // 回归（审查）：原线程没会话认了，归档掉，「继续 Codex 对话」列表里不多一份旧副本
    expect(sent.filter(m => m.method === 'thread/archive')).toEqual([
      expect.objectContaining({ params: { threadId: 'fake-thread' } }),
    ])
    const forked = host!.open(session.id).record.engineSessionId!
    expect(forked).not.toBe('fake-thread')
    expect(clientIds(forked)).toEqual(['m0', 'm1', 'm2'])
    expect(notices(session.id)).toEqual([])
    // 换回自己账号：分叉出来的线程绑的是 pixelsky-custom，再分叉回 openai
    await host!.update(session.id, { provider: null })
    const back = messages().length
    await say(session.id, '四', 'm3')
    expect(
      messages()
        .slice(back)
        .filter(m => m.method === 'thread/fork'),
    ).toEqual([
      expect.objectContaining({ params: expect.objectContaining({ threadId: forked, modelProvider: 'openai' }) }),
    ])
    expect(clientIds(host!.open(session.id).record.engineSessionId!)).toEqual(['m0', 'm1', 'm2', 'm3'])
    expect(notices(session.id)).toEqual([])
  })

  it('回退后换来源：在分叉出来的线程上 thread/revert（轮次 id 不变）', async () => {
    const { session, messages, say, conversation } = setup(gateway)
    await conversation(['一', '二', '三'])
    await host!.rewind(session.id, 'm1')
    await host!.update(session.id, { provider: { id: 'my-api' } })
    const from = messages().length
    await say(session.id, '新的', 'n0')
    const forked = host!.open(session.id).record.engineSessionId!
    expect(
      messages()
        .slice(from)
        .filter(m => m.method === 'thread/revert'),
    ).toEqual([expect.objectContaining({ params: { threadId: forked, beforeTurnId: 'turn-2' } })])
    expect(clientIds(forked)).toEqual(['m0', 'n0'])
    expect(clientIds('fake-thread')).toEqual(['m0', 'm1', 'm2'])
    expect(notices(session.id)).toEqual([])
  })

  it('换来源后没发消息就切终端：读出线程绑着旧来源，分叉过去再 codex resume 分叉的线程，原线程归档（§15.8）', async () => {
    const { session, messages, conversation } = setup(gateway)
    await conversation(['一', '二'])
    await host!.update(session.id, { provider: { id: 'my-api' } })
    const launch = await host!.prepareTui(session.id)
    const forked = host!.open(session.id).record.engineSessionId!
    expect(forked).not.toBe('fake-thread')
    expect(launch.engineSessionId).toBe(forked)
    expect(launch.args.slice(launch.args.indexOf('resume'), launch.args.indexOf('resume') + 2)).toEqual([
      'resume',
      forked,
    ])
    expect(host!.open(session.id).record.engineSessions?.codex?.id).toBe(forked)
    expect(clientIds(forked)).toEqual(['m0', 'm1'])
    expect(messages().filter(m => m.method === 'thread/fork')).toEqual([
      expect.objectContaining({
        params: expect.objectContaining({ threadId: 'fake-thread', modelProvider: 'pixelsky-custom' }),
      }),
    ])
    expect(messages().filter(m => m.method === 'thread/archive')).toEqual([
      expect.objectContaining({ params: { threadId: 'fake-thread' } }),
    ])
  })

  it('没换来源时切终端：只读一次线程，不分叉', async () => {
    const { session, messages, conversation } = setup(gateway)
    await conversation(['一'])
    const launch = await host!.prepareTui(session.id)
    expect(launch.engineSessionId).toBe('fake-thread')
    expect(messages().some(m => m.method === 'thread/read' && m.params?.threadId === 'fake-thread')).toBe(true)
    expect(messages().some(m => m.method === 'thread/fork')).toBe(false)
  })

  it('线程找不到（分叉也失败）：照旧开新线程，把聊天文字带过去', async () => {
    const { session, conversation } = setup({ FAKE_CODEX_RESUME_FAIL_FILE: join(root, 'resume-fail') })
    await conversation(['一'])
    writeFileSync(join(root, 'resume-fail'), '1')
    await host!.shutdown()
    host = undefined
    const again = setup({ FAKE_CODEX_RESUME_FAIL_FILE: join(root, 'resume-fail') })
    const from = again.messages().length
    await again.say(session.id, '二', 'm1')
    const sent = methods(again.messages().slice(from))
    expect(sent).toEqual(
      expect.arrayContaining(['thread/resume', 'thread/fork', 'thread/start', 'thread/inject_items']),
    )
    expect(host!.open(session.id).record.engineSessionId).not.toBe('fake-thread')
  })
})
