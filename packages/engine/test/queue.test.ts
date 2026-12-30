import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parseCodedError } from '@pixelsky/protocol'
import type {
  EngineEvent,
  EngineInfo,
  FileAttachment,
  ImageAttachment,
  SessionRecord,
  SessionSettings,
} from '@pixelsky/protocol'
import type { EngineAdapter, EngineSession, SessionContext } from '../src/adapter'
import { EngineHost, type EngineHostOptions } from '../src/host'
import { ENGINES } from '../src/registry'
import { Store } from '../src/store'

let root: string
let hosts: EngineHost[]
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'pixelsky-queue-'))
  hosts = []
})
afterEach(async () => {
  await Promise.all(hosts.map(h => h.shutdown()))
  rmSync(root, { recursive: true, force: true })
})
const until = async (fn: () => boolean) => {
  for (let i = 0; i < 100; i++) {
    if (fn()) return
    await new Promise(r => setTimeout(r, 5))
  }
  throw new Error('queue timeout')
}

class ScriptedSession implements EngineSession {
  active: string | null = null
  inputs: Array<{ text: string; id: string; settings: SessionRecord; attachments?: ImageAttachment[] }> = []
  constructor(readonly ctx: SessionContext) {}
  send(text: string, turnId: string, id: string, attachments?: ImageAttachment[]) {
    this.active = turnId
    this.inputs.push({ text, id, settings: { ...this.ctx.record() }, attachments })
  }
  finish(outcome: 'completed' | 'failed' | 'interrupted' = 'completed') {
    const turnId = this.active!
    this.active = null
    this.ctx.emit({ type: 'turn_completed', turnId, outcome, error: outcome === 'failed' ? 'failed' : null })
  }
  async interrupt() {
    if (this.active) this.finish('interrupted')
  }
  answer() {}
  async update(_patch: Partial<SessionSettings>) {}
  async close() {
    if (this.active) this.finish('interrupted')
  }
  async stopTask() {}
  async taskOutput() {
    return { output: '', truncated: false }
  }
  async steer(_text: string, id: string) {
    this.ctx.emit({ type: 'input_ack', id, state: 'consumed' })
  }
}
class ScriptedAdapter implements EngineAdapter {
  sessions: ScriptedSession[] = []
  beforeInfo: (() => Promise<void>) | null = null
  async info(): Promise<EngineInfo> {
    await this.beforeInfo?.()
    return { ...ENGINES.claude, status: 'ready', version: 'fake', path: 'fake', message: null }
  }
  createSession(ctx: SessionContext) {
    const s = new ScriptedSession(ctx)
    this.sessions.push(s)
    return s
  }
}
function setup(opts: Partial<EngineHostOptions> = {}) {
  const adapter = new ScriptedAdapter(),
    events: EngineEvent[] = []
  const host = new EngineHost({
    dataDir: join(root, 'data'),
    adapters: { claude: adapter },
    emit: e => {
      if (e.kind === 'session') events.push(e.event)
    },
    ...opts,
  })
  hosts.push(host)
  const p = host.addProject(root),
    record = host.createSession({ projectId: p.id, model: 'alpha', effort: 'low' })
  const send = (id: string, text = id) => host.send(record.id, { text, clientMessageId: id })
  return { host, adapter, record, send, events }
}

describe('消息队列：调度与恢复', () => {
  it('频道重试仍把必要背景交给引擎，标题和消息历史只留原文与当轮来源', async () => {
    const { host, adapter, record, events } = setup()
    const text = '核对按钮'
    const channelPrompt = '只检查测试目录，禁止改动。\n\n' + text
    const clientMessageId = 'ch-task1-1'
    await host.send(record.id, {
      text,
      channelPrompt,
      clientMessageId,
      origin: {
        kind: 'channel',
        channelId: 'c1',
        channelName: '测试',
        taskId: 'task1',
        taskAt: 1,
        round: 1,
        assigneeId: 'a',
        assigneeName: '审查员',
        lead: false,
        tools: true,
        sources: [{ kind: 'proposal', authorId: 'u', authorName: '小林', end: text.length }],
      },
    })
    await until(() => !!adapter.sessions[0]?.active)
    expect(adapter.sessions[0].inputs[0].text).toBe(channelPrompt)
    expect(host.open(record.id).record.title).toBe(text)
    adapter.sessions[0].finish('failed')
    await host.shutdown()
    const resumed = new EngineHost({ dataDir: join(root, 'data'), adapters: { claude: adapter }, emit() {} })
    hosts.push(resumed)
    expect(resumed.open(record.id).queue[0]).toMatchObject({ text, origin: { channelId: 'c1' } })
    expect(resumed.openSession(record.id).snapshot.queue[0]).not.toHaveProperty('channelPrompt')
    expect(
      events
        .filter(event => event.type === 'queue')
        .flatMap(event => event.items)
        .some(q => q.channelPrompt),
    ).toBe(false)
    await resumed.runQueuedNow(record.id, clientMessageId)
    await until(() => !!adapter.sessions.at(-1)?.active)
    expect(adapter.sessions.at(-1)!.inputs.at(-1)?.text).toBe(channelPrompt)
    const users = resumed.open(record.id).items.filter(i => i.kind === 'user')
    expect(users).toHaveLength(2)
    for (const user of users) {
      expect(user).toMatchObject({ text, origin: { channelName: '测试', round: 1, cwd: record.cwd } })
      expect(user).not.toHaveProperty('channelPrompt')
    }
    adapter.sessions.at(-1)!.finish()
    await resumed.send(record.id, { text: '普通消息', clientMessageId: 'next' })
    await until(() => !!adapter.sessions.at(-1)?.active)
    expect(adapter.sessions.at(-1)!.inputs.at(-1)?.text).toBe('普通消息')
    expect(resumed.item(record.id, 'next')).not.toHaveProperty('origin')
  })

  it('只核对指定会话的发送编号，移出队列后返回接收或撤回回执，不带消息内容', async () => {
    const { host, adapter, record, send } = setup()
    const other = host.createSession({ projectId: record.projectId })
    host.open(other.id)
    await send('a', '正文')
    await until(() => !!adapter.sessions[0]?.active)
    await send('b', '排队原文')
    expect(host.sendStatus(record.id, 'a')).toEqual({ queueId: 'a', status: 'running' })
    expect(host.sendStatus(record.id, 'b')).toEqual({ queueId: 'b', status: 'queued' })
    expect(host.sendStatus(record.id, 'missing')).toBeNull()
    expect(host.sendStatus(other.id, 'a')).toBeNull()
    host.cancelQueued(record.id, 'b')
    adapter.sessions[0].finish()
    expect(host.sendStatus(record.id, 'a')).toEqual({ queueId: 'a', status: 'accepted' })
    expect(host.sendStatus(record.id, 'b')).toEqual({ queueId: 'b', status: 'cancelled' })
    expect(host.sendStatus(other.id, 'b')).toBeNull()
  })

  it('核对不会加载历史会话，打开后只查最近 256 条回执，同编号以队列为准', async () => {
    const { host, adapter, record, send } = setup()
    await send('q256')
    await until(() => !!adapter.sessions[0]?.active)
    adapter.sessions[0].finish('failed')
    await host.shutdown()
    const dataDir = join(root, 'data')
    const store = new Store(dataDir)
    store.saveQueue(record.id, {
      ...store.loadQueue(record),
      receipts: Array.from({ length: 257 }, (_, i) => ({ queueId: `q${i}`, status: 'accepted' })),
    })
    const resumed = new EngineHost({ dataDir, adapters: { claude: adapter }, emit() {} })
    hosts.push(resumed)
    expect(resumed.sendStatus(record.id, 'q256')).toBeNull()
    expect(resumed.loaded(record.id)).toBeNull()
    resumed.open(record.id)
    expect(resumed.sendStatus(record.id, 'q0')).toBeNull()
    expect(resumed.sendStatus(record.id, 'q1')).toEqual({ queueId: 'q1', status: 'accepted' })
    expect(resumed.sendStatus(record.id, 'q256')).toEqual({ queueId: 'q256', status: 'failed' })
  })

  it('纯图片入队、失败后保留、重启恢复与撤回均不丢图片，搜索不索引 Base64', async () => {
    const { host, adapter, record } = setup()
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQAAAABJRU5ErkJggg=='
    const image: ImageAttachment = {
      id: 'image-1',
      name: '测试.png',
      mediaType: 'image/png',
      bytes: Buffer.from(png, 'base64').length,
      width: 1,
      height: 1,
      dataBase64: png,
    }
    await host.send(record.id, { text: '', clientMessageId: 'image-only', attachments: [image] })
    await until(() => !!adapter.sessions[0]?.active)
    expect(adapter.sessions[0].inputs[0]).toMatchObject({ text: '', attachments: [image] })
    adapter.sessions[0].finish('failed')
    expect(host.open(record.id).queue[0]).toMatchObject({ status: 'failed', attachments: [image] })
    await host.shutdown()
    const resumed = new EngineHost({ dataDir: join(root, 'data'), adapters: { claude: adapter }, emit() {} })
    hosts.push(resumed)
    expect(resumed.open(record.id).queue[0]).toMatchObject({ attachments: [image], status: 'failed' })
    // 快照里的条目截掉了图片数据，按 id 从磁盘补回
    expect(resumed.item(record.id, 'image-only')).toMatchObject({ attachments: [image] })
    expect(resumed.cancelQueued(record.id, 'image-only')).toBe('')
    expect(resumed.open(record.id).queue).toEqual([])
  })
  it('关掉发送失败的带图消息：对话里那条标「未送达」，磁盘上图片数据还在', async () => {
    const { host, adapter, record } = setup()
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQAAAABJRU5ErkJggg=='
    const image: ImageAttachment = {
      id: 'image-1',
      name: '测试.png',
      mediaType: 'image/png',
      bytes: Buffer.from(png, 'base64').length,
      width: 1,
      height: 1,
      dataBase64: png,
    }
    await host.send(record.id, { text: '看图', clientMessageId: 'with-image', attachments: [image] })
    await until(() => !!adapter.sessions[0]?.active)
    adapter.sessions[0].finish('failed')
    expect(host.open(record.id).items.find(i => i.id === 'with-image')).toMatchObject({ cut: true })
    host.dismissQueued(record.id, 'with-image')
    expect(new Store(join(root, 'data')).readItem(record.id, 'with-image')).toMatchObject({
      dismissed: true,
      attachments: [image],
    })
  })
  it('回退掉发送失败的消息：队列里那张失败卡一起清掉（以前留下的卡点「关掉」报「还没发出去」）', async () => {
    const { host, adapter, record, send } = setup()
    await send('m1', '一')
    await until(() => !!adapter.sessions[0]?.active)
    adapter.sessions[0].finish('completed')
    await until(() => host.open(record.id).state === 'idle')
    await send('m2', '二')
    await until(() => !!adapter.sessions[0]?.active)
    adapter.sessions[0].finish('failed')
    await until(() => host.open(record.id).queue[0]?.status === 'failed')
    await expect(host.rewind(record.id, 'm2', { conversation: true, code: false })).resolves.toMatchObject({
      text: '二',
    })
    const s = host.open(record.id)
    expect(s.items.some(i => i.id === 'm2')).toBe(false)
    expect(s.queue).toEqual([])
    expect(s.queuePaused).toBe(false)
  })
  it('文本文件：接在消息后面发给引擎，对话和队列里单独保留，重启恢复不丢', async () => {
    const { host, adapter, record } = setup()
    const file: FileAttachment = {
      id: 'file-1',
      name: 'app.log',
      bytes: 12,
      lines: 1,
      encoding: 'utf-8',
      text: 'ERROR boom\n',
    }
    await host.send(record.id, { text: '', clientMessageId: 'file-only', files: [file] })
    await until(() => !!adapter.sessions[0]?.active)
    expect(adapter.sessions[0].inputs[0].text).toBe(
      '<attached_file name="app.log" size="1 KB" lines="1">\nERROR boom\n</attached_file>',
    )
    const user = host.open(record.id).items.find(i => i.kind === 'user')
    expect(user).toMatchObject({ text: '', files: [file] })
    expect(host.open(record.id).record.title).toBe('app.log')
    adapter.sessions[0].finish('failed')
    await host.shutdown()
    const resumed = new EngineHost({ dataDir: join(root, 'data'), adapters: { claude: adapter }, emit() {} })
    hosts.push(resumed)
    expect(resumed.open(record.id).queue[0]).toMatchObject({ files: [file], status: 'failed' })
    expect(resumed.open(record.id).items.find(i => i.kind === 'user')).toMatchObject({ files: [file] })
  })
  it('并发入队与重复请求只有一个首轮，之后依次执行，每条只出现一次', async () => {
    const { host, adapter, record, send } = setup()
    await Promise.all([send('a'), send('b'), send('b'), send('c')])
    await until(() => adapter.sessions[0]?.inputs.length === 1)
    const session = adapter.sessions[0]
    expect(session.inputs.map(i => i.id)).toEqual(['a'])
    expect(host.open(record.id).queue.map(q => q.id)).toEqual(['a', 'b', 'c'])
    session.finish()
    await until(() => session.inputs.length === 2)
    session.finish()
    await until(() => session.inputs.length === 3)
    session.finish()
    expect(host.open(record.id).queue).toEqual([])
    await send('b')
    expect(session.inputs).toHaveLength(3)
    expect(
      host
        .open(record.id)
        .items.filter(i => i.kind === 'user')
        .map(i => i.id),
    ).toEqual(['a', 'b', 'c'])
  })

  it('撤回与调序不触及当前任务；撤回返回文本，重复请求不会重新执行', async () => {
    const { host, adapter, record, send } = setup()
    await send('a')
    await until(() => !!adapter.sessions[0]?.active)
    await send('b', '原文')
    await send('c')
    host.moveQueued(record.id, 'c', 1)
    expect(host.open(record.id).queue.map(q => q.id)).toEqual(['a', 'c', 'b'])
    expect(host.cancelQueued(record.id, 'b')).toBe('原文')
    await send('b')
    expect(host.open(record.id).queue.map(q => q.id)).toEqual(['a', 'c'])
    expect(() => host.cancelQueued(record.id, 'a')).toThrow('无法撤回')
  })

  it('按消息 id 调序：排到某条前面 / 最后；锚点或被挪的消息没了就整条拒绝、顺序不动', async () => {
    const { host, adapter, record, send } = setup()
    await send('a')
    await until(() => !!adapter.sessions[0]?.active)
    await send('b')
    await send('c')
    await send('d')
    const order = () => host.open(record.id).queue.map(q => q.id)
    host.moveQueued(record.id, 'd', { before: 'b' })
    expect(order()).toEqual(['a', 'd', 'b', 'c'])
    host.moveQueued(record.id, 'd', { before: null })
    expect(order()).toEqual(['a', 'b', 'c', 'd'])
    // 已经在原位：不动
    host.moveQueued(record.id, 'c', { before: 'd' })
    expect(order()).toEqual(['a', 'b', 'c', 'd'])
    // 队首（正在跑的 a）发完被移走，点击时算的下标就错位了；按 id 的请求要么落对地方，要么被拒
    adapter.sessions[0].finish()
    await until(() => !order().includes('a'))
    const changed = (fn: () => void) => {
      let error: Error | null = null
      try {
        fn()
      } catch (e) {
        error = e as Error
      }
      expect(parseCodedError(error?.message)?.code).toBe('queue.changed')
      expect(order()).toEqual(['b', 'c', 'd'])
    }
    changed(() => host.moveQueued(record.id, 'd', { before: 'a' }))
    changed(() => host.moveQueued(record.id, 'a', { before: 'b' }))
    changed(() => host.moveQueued(record.id, 'zzz', { before: null }))
    changed(() => host.moveQueued(record.id, 'c', { before: 'c' }))
  })

  it('不能排到正在交付的消息前面；旧的数字下标形态照旧可用', async () => {
    const { host, adapter, record, send } = setup()
    await send('a')
    await until(() => !!adapter.sessions[0]?.active)
    await send('b')
    await send('c')
    const order = () => host.open(record.id).queue.map(q => q.id)
    const before = order()
    // a 在跑：排到它前面会插到正在发的消息前面
    expect(() => host.moveQueued(record.id, 'c', { before: 'a' })).toThrow(/PIXELSKY_ERR/)
    expect(order()).toEqual(before)
    // 旧形态：数字下标，夹进范围
    host.moveQueued(record.id, 'c', 1)
    expect(order()).toEqual(['a', 'c', 'b'])
    host.moveQueued(record.id, 'c', 99)
    expect(order()).toEqual(['a', 'b', 'c'])
    // 旧形态对不在队里 / 已在交付的消息仍是原来的中文错误
    expect(() => host.moveQueued(record.id, 'a', 2)).toThrow('只有排队中的消息可以调序')
    expect(() => host.moveQueued(record.id, 'zzz', 0)).toThrow('只有排队中的消息可以调序')
  })

  it('一轮结束时引导还没被采纳（启动中），之后引擎回「已取消」：回到空闲，这条按普通消息接着发', async () => {
    const { host, adapter, record, send } = setup()
    await send('a')
    await until(() => !!adapter.sessions[0]?.active)
    await send('b')
    const session = adapter.sessions[0]
    session.steer = async () => {}
    const snapshot = host.open(record.id)
    session.ctx.emit({ type: 'flags', flags: { ...snapshot.flags, steerAvailable: true } })
    await host.steerQueued(record.id, 'b', snapshot.turnId!)
    session.finish()
    expect(host.open(record.id).state).toBe('starting')
    session.ctx.emit({ type: 'input_ack', id: 'b', state: 'cancelled' })
    await until(() => session.inputs.length === 2)
    expect(session.inputs[1].text).toBe('b')
    expect(host.open(record.id).queue.find(q => q.id === 'b')?.mode).toBe('normal')
  })
  it('同上，引擎回「未确认」：回到空闲，这条留着待核对，队列暂停', async () => {
    const { host, adapter, record, send } = setup()
    await send('a')
    await until(() => !!adapter.sessions[0]?.active)
    await send('b')
    const session = adapter.sessions[0]
    session.steer = async () => {}
    const snapshot = host.open(record.id)
    session.ctx.emit({ type: 'flags', flags: { ...snapshot.flags, steerAvailable: true } })
    await host.steerQueued(record.id, 'b', snapshot.turnId!)
    expect(host.sendStatus(record.id, 'b')?.status).toBe('delivering')
    session.finish()
    session.ctx.emit({ type: 'input_ack', id: 'b', state: 'uncertain' })
    expect(host.sendStatus(record.id, 'b')?.status).toBe('uncertain')
    const after = host.open(record.id)
    expect(after.state).toBe('idle')
    expect(after.queue.find(q => q.id === 'b')?.status).toBe('uncertain')
    expect(after.queuePaused).toBe(true)
  })

  it('锚点已在交付（delivering）也拒绝；排完位置没变不发布队列事件', async () => {
    const { host, adapter, record, send, events } = setup()
    await send('a')
    await until(() => !!adapter.sessions[0]?.active)
    await send('b')
    await send('c')
    await send('d')
    // 引导交付后一直不确认，b 停在 delivering
    const session = adapter.sessions[0]
    session.steer = async () => {}
    const snapshot = host.open(record.id)
    session.ctx.emit({ type: 'flags', flags: { ...snapshot.flags, steerAvailable: true } })
    await host.steerQueued(record.id, 'b', snapshot.turnId!)
    const order = () => host.open(record.id).queue.map(q => q.id)
    expect(host.open(record.id).queue.find(q => q.id === 'b')?.status).toBe('delivering')
    let error: Error | null = null
    try {
      host.moveQueued(record.id, 'd', { before: 'b' })
    } catch (e) {
      error = e as Error
    }
    expect(parseCodedError(error?.message)?.code).toBe('queue.changed')
    expect(order()).toEqual(['a', 'b', 'c', 'd'])
    // 排到交付中那条后面的普通消息前面是可以的
    host.moveQueued(record.id, 'd', { before: 'c' })
    expect(order()).toEqual(['a', 'b', 'd', 'c'])
    // 位置没变：不再发布队列事件
    const queueEvents = () => events.filter(e => e.type === 'queue').length
    const n = queueEvents()
    host.moveQueued(record.id, 'd', { before: 'c' })
    host.moveQueued(record.id, 'c', { before: null })
    host.moveQueued(record.id, 'c', 3)
    expect(queueEvents()).toBe(n)
    expect(order()).toEqual(['a', 'b', 'd', 'c'])
  })

  it('停止暂停队列，插队优先执行选中项并在完成后继续剩余项', async () => {
    const { host, adapter, record, send } = setup()
    await send('a')
    await until(() => !!adapter.sessions[0]?.active)
    await send('b')
    await send('c')
    await host.interrupt(record.id)
    expect(host.open(record.id).queuePaused).toBe(true)
    expect(adapter.sessions[0].inputs).toHaveLength(1)
    await host.runQueuedNow(record.id, 'c')
    expect(adapter.sessions[0].inputs.map(i => i.id)).toEqual(['a', 'c'])
    adapter.sessions[0].finish()
    await until(() => adapter.sessions[0].inputs.length === 3)
    expect(adapter.sessions[0].inputs[2].id).toBe('b')
  })

  it('检测引擎期间停止，不会在检测完成后发送原消息；插队等待派发清理', async () => {
    const { host, adapter, record, send } = setup()
    let ready!: () => void
    adapter.beforeInfo = () =>
      new Promise<void>(r => {
        ready = r
      })
    await send('a')
    await until(() => !!ready)
    // 派发中选别的引擎不再报错：记成下一条消息起用的引擎，改回当前引擎就清掉
    await host.update(record.id, { engine: 'codex' })
    expect(host.open(record.id).record).toMatchObject({ engine: 'claude', nextEngine: 'codex' })
    await host.update(record.id, { engine: 'claude' })
    expect(host.open(record.id).record.nextEngine).toBeNull()
    await send('b')
    await host.interrupt(record.id)
    ready()
    await until(() => host.open(record.id).state === 'idle')
    expect(adapter.sessions).toHaveLength(0)
    expect(host.open(record.id).queue.map(q => q.status)).toEqual(['queued', 'queued'])
    adapter.beforeInfo = null
    await host.runQueuedNow(record.id, 'b')
    expect(adapter.sessions[0].inputs[0].id).toBe('b')
  })

  it('入队模型和强度固定；执行权限跟随收紧后的选择且不改全局默认', async () => {
    const { host, adapter, record, send } = setup()
    await send('a')
    await until(() => !!adapter.sessions[0]?.active)
    await send('b')
    await host.update(record.id, { model: 'beta', effort: 'high', permissionMode: 'plan' })
    adapter.sessions[0].finish()
    await until(() => adapter.sessions[0].inputs.length === 2)
    expect(adapter.sessions[0].inputs[1].settings).toMatchObject({
      model: 'alpha',
      effort: 'low',
      permissionMode: 'plan',
    })
    expect(host.open(record.id).record).toMatchObject({ model: 'beta', effort: 'high' })
    expect(host.defaults()).toMatchObject({ model: 'beta', effort: 'high' })
    expect(host.record(record.id)?.model).toBe('alpha')
  })

  it('恢复时保留排队与交付待核对项并暂停，不自动重发已开始的消息', async () => {
    const { adapter, record, send } = setup()
    await send('a')
    await until(() => !!adapter.sessions[0]?.active)
    await send('b')
    const recoveredAdapter = new ScriptedAdapter()
    const recovered = new EngineHost({
      dataDir: join(root, 'data'),
      adapters: { claude: recoveredAdapter },
      emit: () => {},
    })
    hosts.push(recovered)
    expect(recovered.open(record.id).queue.map(q => [q.id, q.status])).toEqual([
      ['a', 'uncertain'],
      ['b', 'queued'],
    ])
    expect(recovered.open(record.id).queuePaused).toBe(true)
    // 继续队列只派发排队中的消息，待核对项留给用户处理，不会被重发。
    recovered.resumeQueue(record.id)
    await until(() => recoveredAdapter.sessions.length === 1)
    expect(recoveredAdapter.sessions[0].inputs.map(i => i.id)).toEqual(['b'])
    expect(recovered.open(record.id).queue[0]).toMatchObject({ id: 'a', status: 'uncertain' })
  })

  it('上一轮失败后空闲发送直接执行，失败项不堵塞，暂停的旧排队项保持暂停', async () => {
    const { host, adapter, record, send } = setup()
    await send('a')
    await until(() => !!adapter.sessions[0]?.active)
    await send('b')
    adapter.sessions[0].finish('failed')
    await until(() => host.open(record.id).state === 'idle')
    expect(host.open(record.id).queuePaused).toBe(true)
    await send('c')
    await until(() => adapter.sessions[0].inputs.length === 2)
    expect(adapter.sessions[0].inputs.map(i => i.id)).toEqual(['a', 'c'])
    expect(
      host
        .open(record.id)
        .items.filter(i => i.kind === 'user')
        .map(i => i.id),
    ).toEqual(['a', 'c'])
    adapter.sessions[0].finish()
    await until(() => host.open(record.id).state === 'idle')
    // 失败那条在对话里，空闲时直接说了新的就算关掉（标「未送达」）
    expect(host.open(record.id).queue.map(q => [q.id, q.status, !!q.held])).toEqual([['b', 'queued', true]])
    expect(adapter.sessions[0].inputs).toHaveLength(2)
    host.resumeQueue(record.id)
    await until(() => adapter.sessions[0].inputs.length === 3)
    expect(adapter.sessions[0].inputs[2].id).toBe('b')
  })

  it('重启恢复的暂停队列下，空闲发送直接执行；运行中发送仍然排队', async () => {
    const { adapter, record, send } = setup()
    await send('a')
    await until(() => !!adapter.sessions[0]?.active)
    await send('b')
    const recoveredAdapter = new ScriptedAdapter()
    const recovered = new EngineHost({
      dataDir: join(root, 'data'),
      adapters: { claude: recoveredAdapter },
      emit: () => {},
    })
    hosts.push(recovered)
    await recovered.send(record.id, { text: 'c', clientMessageId: 'c' })
    await until(() => recoveredAdapter.sessions[0]?.inputs.length === 1)
    expect(recoveredAdapter.sessions[0].inputs[0].id).toBe('c')
    await recovered.send(record.id, { text: 'd', clientMessageId: 'd' })
    expect(recoveredAdapter.sessions[0].inputs).toHaveLength(1)
    // 直发期间新发的消息照常排在后面执行；重启前暂停的旧项仍保持暂停。
    recoveredAdapter.sessions[0].finish()
    await until(() => recoveredAdapter.sessions[0].inputs.length === 2)
    expect(recoveredAdapter.sessions[0].inputs[1].id).toBe('d')
    recoveredAdapter.sessions[0].finish()
    await until(() => recovered.open(record.id).state === 'idle')
    expect(recovered.open(record.id).queue.map(q => [q.id, q.status, !!q.held])).toEqual([
      ['a', 'uncertain', false],
      ['b', 'queued', true],
    ])
    recovered.resumeQueue(record.id)
    await until(() => recoveredAdapter.sessions[0].inputs.length === 3)
    expect(recoveredAdapter.sessions[0].inputs[2].id).toBe('b')
  })

  it('前置认证失败保留原文并暂停，后面的任务不自动执行', async () => {
    const { host, adapter, record, send } = setup({
      validateInput: async () => {
        throw new Error('账号已切换')
      },
    })
    await send('a')
    await send('b')
    await until(() => host.open(record.id).queuePaused)
    expect(host.open(record.id).queue[0]).toMatchObject({ status: 'failed', error: '账号已切换' })
    expect(adapter.sessions).toHaveLength(0)
    expect(host.cancelQueued(record.id, 'a')).toBe('a')
  })

  it('上一轮迟到的完成事件不会结束新轮或让第三条提前执行', async () => {
    const { host, adapter, record, send } = setup()
    await send('a')
    await until(() => !!adapter.sessions[0]?.active)
    const oldTurn = host.open(record.id).turnId!
    await send('b')
    await send('c')
    adapter.sessions[0].finish()
    await until(() => adapter.sessions[0].inputs.length === 2)
    const currentTurn = host.open(record.id).turnId
    adapter.sessions[0].ctx.emit({ type: 'turn_completed', turnId: oldTurn, outcome: 'completed', error: null })
    expect(host.open(record.id).turnId).toBe(currentTurn)
    expect(adapter.sessions[0].inputs.map(i => i.id)).toEqual(['a', 'b'])
  })

  it('明确重试失败任务生成新消息 UUID，保留失败尝试的历史而不覆盖', async () => {
    const { host, adapter, record, send } = setup()
    await send('a')
    await until(() => !!adapter.sessions[0]?.active)
    adapter.sessions[0].finish('failed')
    await host.runQueuedNow(record.id, 'a')
    expect(adapter.sessions[0].inputs).toHaveLength(2)
    expect(adapter.sessions[0].inputs[1].id).not.toBe('a')
    expect(host.open(record.id).items.filter(i => i.kind === 'user')).toHaveLength(2)
  })

  it('失败后换了模型 / 额度来源再重试：用会话现在的设置，不用入队时存的', async () => {
    const { host, adapter, record, send } = setup()
    await send('a')
    await until(() => !!adapter.sessions[0]?.active)
    expect(adapter.sessions[0].inputs[0].settings).toMatchObject({ model: 'alpha', provider: null })
    adapter.sessions[0].finish('failed')
    await until(() => host.open(record.id).state === 'idle')
    expect(host.open(record.id).queue[0]).toMatchObject({ id: 'a', status: 'failed' })
    // 出错后换渠道：改了会话记录
    await host.update(record.id, { model: 'beta', effort: 'high', provider: { id: 'other-api' } })
    await host.runQueuedNow(record.id, 'a')
    const last = adapter.sessions.at(-1)!.inputs.at(-1)!
    expect(last.settings).toMatchObject({ model: 'beta', effort: 'high', provider: { id: 'other-api' } })
  })

  it('没出过错的排队项「立即执行」：仍用入队时的固定设置', async () => {
    const { host, adapter, record, send } = setup()
    await send('a')
    await until(() => !!adapter.sessions[0]?.active)
    await send('b')
    await host.update(record.id, { model: 'beta' })
    await host.runQueuedNow(record.id, 'b')
    await until(() => adapter.sessions.flatMap(s => s.inputs).some(i => i.id !== 'a'))
    const b = adapter.sessions.flatMap(s => s.inputs).at(-1)!
    expect(b.settings.model).toBe('alpha')
  })

  it('引导仅在能力已验证且设置兼容时消费，已消费项不会再自动执行', async () => {
    const { host, adapter, record, send } = setup()
    await send('a')
    await until(() => !!adapter.sessions[0]?.active)
    await send('b')
    const snapshot = host.open(record.id),
      turnId = snapshot.turnId!
    await expect(host.steerQueued(record.id, 'b', turnId)).rejects.toThrow('验证')
    adapter.sessions[0].ctx.emit({ type: 'flags', flags: { ...snapshot.flags, steerAvailable: true } })
    await host.steerQueued(record.id, 'b', turnId)
    expect(host.open(record.id).items.find(i => i.id === 'b')).toMatchObject({ mode: 'guidance', turnId })
    adapter.sessions[0].finish()
    await new Promise(r => setTimeout(r, 20))
    expect(adapter.sessions[0].inputs.map(i => i.id)).toEqual(['a'])
  })
})

describe('platform settlement lifecycle', () => {
  it('自定义接口的 401 即使没有 Token 通知也能查到，不触发平台结算', async () => {
    const { host, adapter, record, send } = setup()
    await host.update(record.id, { provider: { id: 'custom' } })
    await send('custom-http')
    await until(() => !!adapter.sessions[0]?.active)
    const track = host.platformRequestContext(host.executionRecord(record.id)!)!
    track('req', 'alpha')
    track('req', 'alpha', undefined, 401)
    adapter.sessions[0].finish('failed')
    const page = await host.usageDetails({
      detail: 'requests',
      range: 'today',
      filter: {},
      now: Date.now(),
      offset: 0,
      limit: 10,
    })
    expect(page.records).toMatchObject([{ httpStatus: 401, route: 'api-key', outcome: 'failed', output: 0 }])
    expect(host.open(record.id).items.find(i => i.kind === 'turn_stats')?.usage.settlement).toBeUndefined()
  })

  it('updates one persisted row, binds to the original account and turn, and restores settled history', async () => {
    let queried = ''
    const { host, adapter, record, send } = setup({
      settlementDelays: [5],
      platformCharges: async s => {
        queried = s.account
        return s.requests.map(r => ({
          requestId: r.id,
          model: r.model,
          groupId: r.groupId,
          costUsd: 0.0034,
          billing: 'balance',
          rateMultiplier: 0.2,
          input: 10,
          output: 2,
          cacheRead: 3,
          cacheWrite: 0,
        }))
      },
    })
    await host.update(record.id, { platform: { account: 'alice', groupId: '7' } })
    await send('bill-a')
    await until(() => !!adapter.sessions[0]?.active)
    const session = adapter.sessions[0],
      turnId = session.active!
    host.platformRequestContext(host.executionRecord(record.id)!)!('request-a', 'alpha')
    session.ctx.emit({
      type: 'turn_completed',
      turnId,
      outcome: 'completed',
      error: null,
      usage: { durationMs: 50, models: { alpha: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, costUsd: 99 } } },
    })
    await until(() => host.open(record.id).items.some(i => i.kind === 'turn_stats' && i.usage.settlement?.complete))
    expect(queried).toBe('alice')
    const page = host.usageList({ range: 'today', now: Date.now() + 10, filter: {}, offset: 0, limit: 10 })
    expect(page.total).toBe(1)
    expect(page.records[0]).toMatchObject({
      costUsd: 0.0034,
      costSource: 'platform',
      route: 'pixelsky',
      account: 'alice',
      input: 10,
    })
    session.active = null
    await host.shutdown()
    const resumed = new EngineHost({ dataDir: join(root, 'data'), emit() {} })
    hosts.push(resumed)
    expect(resumed.open(record.id).items.find(i => i.kind === 'turn_stats')).toMatchObject({
      usage: { models: { alpha: { costUsd: 0.0034 } } },
    })
  })
  it('收到 Sub2api 回传的 ID 后补到同一条请求上，按它查实扣（docs/cloud-service.md §4.9）', async () => {
    const upstream = '0b8f6d1e-4c3a-4e7b-9d2f-5a6b7c8d9e0f'
    let asked: string[] = []
    const { host, adapter, record, send } = setup({
      settlementDelays: [5],
      platformCharges: async s => {
        asked = s.requests.map(r => r.chargeId ?? r.id)
        return [
          {
            requestId: upstream,
            model: 'alpha',
            groupId: '7',
            costUsd: 0.0021,
            billing: 'balance',
            rateMultiplier: 1,
            input: 4,
            output: 5,
            cacheRead: 0,
            cacheWrite: 0,
          },
        ]
      },
    })
    await host.update(record.id, { platform: { account: 'alice', groupId: '7' } })
    await send('bill-c')
    await until(() => !!adapter.sessions[0]?.active)
    const session = adapter.sessions[0],
      turnId = session.active!
    const track = host.platformRequestContext(host.executionRecord(record.id)!)!
    track('pixelsky-local', 'alpha')
    // 格式不对的 chargeId 不收
    track('pixelsky-local', 'alpha', 'not-a-uuid')
    track('pixelsky-local', 'alpha', upstream, 200)
    session.ctx.emit({
      type: 'turn_completed',
      turnId,
      outcome: 'completed',
      error: null,
      usage: { durationMs: 50, models: { alpha: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, costUsd: 99 } } },
    })
    await until(() => host.open(record.id).items.some(i => i.kind === 'turn_stats' && i.usage.settlement?.complete))
    expect(asked).toEqual([upstream])
    const page = await host.usageDetails({
      detail: 'requests',
      range: 'today',
      now: Date.now() + 10,
      filter: {},
      offset: 0,
      limit: 10,
    })
    expect(page.records).toMatchObject([{ httpStatus: 200, costUsd: 0.0021 }])
    const stats = host.open(record.id).items.find(i => i.kind === 'turn_stats')
    expect(stats).toMatchObject({
      usage: {
        settlement: { requests: [{ id: 'pixelsky-local', chargeId: upstream }] },
        models: { alpha: { costUsd: 0.0021 } },
      },
    })
  })
  it('一轮之外发的请求（后台子智能体）并进下一轮结算；补报 chargeId 不重复记（docs/ui/usage.md §14）', async () => {
    const asked: string[][] = []
    const { host, adapter, record, send } = setup({
      settlementDelays: [5],
      platformCharges: async s => {
        asked.push(s.requests.map(r => r.id))
        return []
      },
    })
    await host.update(record.id, { platform: { account: 'alice', groupId: '7' } })
    const done = (turnId: string) =>
      adapter.sessions[0].ctx.emit({
        type: 'turn_completed',
        turnId,
        outcome: 'completed',
        error: null,
        usage: { durationMs: 5, models: { alpha: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, costUsd: 1 } } },
      })
    const track = () => host.platformRequestContext(host.executionRecord(record.id)!)!
    await send('late-a')
    await until(() => !!adapter.sessions[0]?.active)
    const first = adapter.sessions[0].active!
    track()('request-in', 'alpha')
    done(first)
    adapter.sessions[0].active = null
    await until(() => host.open(record.id).state === 'idle')
    // 一轮之外：子智能体又发了一个；上一轮那个的响应才回来（远端每次回调都重新取上下文）
    const before = Date.now()
    track()('request-late', 'beta')
    const after = Date.now()
    await new Promise(r => setTimeout(r, 40))
    track()('request-late', 'beta', '0b8f6d1e-4c3a-4e7b-9d2f-5a6b7c8d9e0f')
    track()('request-in', 'alpha', '1b8f6d1e-4c3a-4e7b-9d2f-5a6b7c8d9e0f')
    await send('late-b')
    await until(() => !!adapter.sessions[0]?.active && adapter.sessions[0].active !== first)
    const second = adapter.sessions[0].active!
    track()('request-next', 'alpha')
    done(second)
    await until(() => asked.length === 2)
    expect(asked).toEqual([['request-in'], ['request-late', 'request-next']])
    const stats = host.open(record.id).items.filter(i => i.kind === 'turn_stats')
    expect(stats.at(-1)).toMatchObject({
      usage: {
        settlement: { requests: [{ id: 'request-late', chargeId: '0b8f6d1e-4c3a-4e7b-9d2f-5a6b7c8d9e0f' }, {}] },
      },
    })
    // 按开始时间往前一天查实扣：从晚到的那个请求查起
    const startedAt = (stats.at(-1) as { usage: { settlement: { startedAt: number } } }).usage.settlement.startedAt
    expect(startedAt).toBeGreaterThanOrEqual(before)
    expect(startedAt).toBeLessThanOrEqual(after)
    adapter.sessions[0].active = null
    await until(() => host.open(record.id).state === 'idle')
    // 一轮之外的请求之后换了账号：用新账号查不到，不并进来
    track()('request-alice', 'alpha')
    await host.update(record.id, { platform: { account: 'bob', groupId: '7' } })
    await send('late-c')
    // 换账号会重开引擎会话
    const last = () => adapter.sessions.at(-1)!
    await until(() => !!last().active && last().active !== second)
    track()('request-bob', 'alpha')
    last().ctx.emit({
      type: 'turn_completed',
      turnId: last().active!,
      outcome: 'completed',
      error: null,
      usage: { durationMs: 5, models: { alpha: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, costUsd: 1 } } },
    })
    await until(() => asked.length === 3)
    expect(asked[2]).toEqual(['request-bob'])
    last().active = null
  })
  it('does not resurrect deleted sessions or cleared usage when a delayed query finishes', async () => {
    let finish!: () => void
    const { host, adapter, record, send } = setup({
      settlementDelays: [0],
      platformCharges: async s => {
        await new Promise<void>(r => {
          finish = r
        })
        return s.requests.map(r => ({
          requestId: r.id,
          model: r.model,
          groupId: r.groupId,
          costUsd: 1,
          billing: 'balance',
          rateMultiplier: 1,
          input: 1,
          output: 1,
          cacheRead: 0,
          cacheWrite: 0,
        }))
      },
    })
    await host.update(record.id, { platform: { account: 'alice', groupId: '7' } })
    await send('bill-b')
    await until(() => !!adapter.sessions[0]?.active)
    const session = adapter.sessions[0]
    host.platformRequestContext(host.executionRecord(record.id)!)!('request-b', 'alpha')
    session.ctx.emit({
      type: 'turn_completed',
      turnId: session.active!,
      outcome: 'completed',
      error: null,
      usage: { durationMs: 1, models: { alpha: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, costUsd: 20 } } },
    })
    session.active = null
    await until(() => !!finish)
    host.usageClear()
    await host.deleteSession(record.id)
    finish()
    await new Promise(r => setTimeout(r, 15))
    expect(host.record(record.id)).toBeNull()
    expect(host.usageList({ range: 'today', now: Date.now(), filter: {}, offset: 0, limit: 10 }).total).toBe(0)
  })
})

describe('消息队列：空闲时直接发送不算排队', () => {
  it('空闲发送标记为直接执行；启动期间再发的、运行中发的都是普通排队', async () => {
    const { host, adapter, record, send } = setup()
    let ready!: () => void
    adapter.beforeInfo = () =>
      new Promise<void>(r => {
        ready = r
      })
    await send('a')
    await until(() => host.open(record.id).queue[0]?.status === 'dispatching')
    expect(host.open(record.id).queue[0]).toMatchObject({ id: 'a', direct: true })
    expect(host.sendStatus(record.id, 'a')?.status).toBe('dispatching')
    await send('b')
    expect(host.open(record.id).queue.find(q => q.id === 'b')?.direct).toBeUndefined()
    adapter.beforeInfo = null
    ready()
    await until(() => adapter.sessions[0]?.inputs.length === 1)
    await send('c')
    expect(host.open(record.id).queue.find(q => q.id === 'c')?.direct).toBeUndefined()
    adapter.sessions[0].finish()
    await until(() => adapter.sessions[0].inputs.length === 2)
    adapter.sessions[0].finish()
    await until(() => adapter.sessions[0].inputs.length === 3)
    adapter.sessions[0].finish()
    expect(host.open(record.id).queue).toEqual([])
  })

  it('启动期间按停止：消息没开始执行，回到暂停的队列并清掉直接执行标记', async () => {
    const { host, adapter, record, send } = setup()
    let ready!: () => void
    adapter.beforeInfo = () =>
      new Promise<void>(r => {
        ready = r
      })
    await send('a')
    await until(() => host.open(record.id).queue[0]?.status === 'dispatching')
    const stopped = host.interrupt(record.id)
    ready()
    await stopped
    await until(() => host.open(record.id).queue[0]?.status === 'queued')
    expect(host.open(record.id)).toMatchObject({
      queuePaused: true,
      queue: [{ id: 'a', status: 'queued', direct: false }],
    })
    expect(adapter.sessions).toHaveLength(0)
  })

  it('直接发送失败保留标记供界面显示「发送失败」；立即执行重试时再次标记', async () => {
    let fail = true
    const { host, adapter, record, send } = setup({
      validateInput: async () => {
        if (fail) throw new Error('账号已切换')
      },
    })
    await send('a')
    await until(() => host.open(record.id).queue[0]?.status === 'failed')
    expect(host.open(record.id).queue[0]).toMatchObject({ direct: true, error: '账号已切换' })
    fail = false
    let ready!: () => void
    adapter.beforeInfo = () =>
      new Promise<void>(r => {
        ready = r
      })
    const retry = host.runQueuedNow(record.id, 'a')
    await until(() => host.open(record.id).queue[0]?.status === 'dispatching')
    expect(host.open(record.id).queue[0].direct).toBe(true)
    adapter.beforeInfo = null
    ready()
    await retry
    await until(() => adapter.sessions[0]?.inputs.length === 1)
  })

  it('队列暂停时空闲发送：旧项单独保持暂停，新消息直接执行', async () => {
    const { host, adapter, record, send } = setup()
    await send('a')
    await until(() => adapter.sessions[0]?.inputs.length === 1)
    await send('b')
    await host.interrupt(record.id)
    expect(host.open(record.id)).toMatchObject({ state: 'idle', queuePaused: true })
    await send('c')
    const queue = host.open(record.id).queue
    expect(queue.find(q => q.id === 'b')).toMatchObject({ held: true })
    expect(queue.find(q => q.id === 'c')?.direct).toBe(true)
    await until(() => adapter.sessions[0].inputs.length === 2)
    expect(adapter.sessions[0].inputs[1].id).toBe('c')
  })
})
