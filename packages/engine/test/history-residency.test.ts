import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HostEvent, Item, SessionSnapshot } from '@pixelsky/protocol'
import { EngineHost, type EngineHostOptions } from '../src/host'
import type { HostContext } from '../src/host/context'
import { makeTmp, removeTmp } from './helpers/tmp'

const hosts: EngineHost[] = []
const dirs: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(hosts.splice(0).map(h => h.shutdown()))
  dirs.splice(0).forEach(removeTmp)
})

function setup(options: Partial<EngineHostOptions> = {}) {
  const dataDir = makeTmp('history')
  dirs.push(dataDir)
  const events: HostEvent[] = []
  const refs = new Map<string, number>()
  const host = new EngineHost({
    dataDir,
    adapters: {},
    emit: e => events.push(e),
    historyReferences: id => refs.get(id) ?? 0,
    ...options,
  })
  hosts.push(host)
  const projectId = host.addProject(dataDir).id
  const create = () => host.createSession({ projectId, engine: 'codex' }).id
  const ctx = (host as unknown as { ctx: HostContext }).ctx
  const file = (id: string) => join(dataDir, 'sessions', id, 'items.jsonl')
  return { host, ctx, create, refs, file, events }
}

const command = (id: string, char = '甲'): Item => ({
  kind: 'command',
  id,
  command: 'run',
  status: 'completed',
  description: null,
  output: char.repeat(20_000),
  exitCode: 0,
})

describe('宿主历史预算', () => {
  it('同一冷会话只读一次，恢复正文、上下文、序号和索引，冷时修改的记录取最新', async () => {
    const { host, ctx, create, file, events } = setup()
    const id = create()
    const image: Item = {
      kind: 'user',
      id: 'user',
      text: '图片',
      createdAt: 1,
      attachments: [
        { id: 'i', name: 'i.png', mediaType: 'image/png', bytes: 3, width: 1, height: 1, dataBase64: 'ABCD' },
      ],
    }
    host.putItem(id, image)
    host.putItem(id, command('cmd'))
    ctx.m.events.apply(id, {
      type: 'usage',
      usage: {
        inputTokens: 7,
        outputTokens: 9,
        cacheReadTokens: 1,
        cacheWriteTokens: 0,
        contextTokens: 20,
        contextWindow: 100,
        costUsd: null,
      },
    })
    await host.interrupt(id)
    ctx.m.events.apply(id, { type: 'suggestion', text: '建议' })
    const before = host.openSession(id)
    const source = readFileSync(file(id))
    expect(host.historyStats()).toMatchObject({ runtimes: 1, items: 2, lines: 2, cutItems: 2 })
    expect(host.trimHistory(true)).toBe(1)
    expect(host.loaded(id)).toBeNull()
    expect(host.historyStats()).toMatchObject({ cold: 1, runtimes: 0, lines: 0, items: 0 })
    expect(host.item(id, 'cmd')).toEqual(command('cmd'))
    expect(host.body(id, before.snapshot.items[1])).toEqual(command('cmd'))
    host.renameSession(id, '新标题')
    const load = vi.spyOn(ctx.store, 'loadItemsAsync')
    await Promise.all([host.prepare(id), host.prepare(id)])
    expect(load).toHaveBeenCalledTimes(1)
    const opened = host.openSession(id)
    expect(opened.seq).toBe(before.seq)
    expect(opened.snapshot).toEqual({ ...before.snapshot, record: opened.snapshot.record })
    expect(opened.snapshot.record.title).toBe('新标题')
    expect(host.item(id, 'user')).toEqual(image)
    expect(host.item(id, 'cmd')).toEqual(command('cmd'))
    expect(readFileSync(file(id))).toEqual(source)
    host.addNotice(id, 'info', '重开后')
    expect(events.filter(e => e.kind === 'session').at(-1)).toMatchObject({ seq: before.seq + 1 })
    expect(host.historyStats()).toMatchObject({ reopens: 1, cold: 0, lines: 3 })
    host.trimHistory(true)
    await host.deleteSession(id)
    expect(host.historyStats().cold).toBe(0)
    await expect(host.prepare(id)).rejects.toThrow('会话不存在')
  })

  it('回退期间不回收原索引，撤销后可回收、重开仍能还原完整条目', async () => {
    const { host, create } = setup()
    const id = create()
    host.putItem(id, { kind: 'user', id: 'u', text: '测试', createdAt: 1 })
    host.putItem(id, command('a'))
    const before = host.open(id).items
    await host.rewind(id, 'u')
    expect(host.historyStats()).toMatchObject({ undo: 1, undoLines: 2 })
    expect(host.trimHistory(true)).toBe(0)
    await host.undoRewind(id)
    expect(host.trimHistory(true)).toBe(1)
    await host.prepare(id)
    expect(host.open(id).items).toEqual(before)
    expect(host.item(id, 'a')).toEqual(command('a'))
  })

  it('文件行发生位移时按 id 重建索引，缺少原文明确返回失败，不能把预览写回磁盘', () => {
    const { host, create, ctx, file } = setup()
    const id = create()
    host.putItem(id, command('a'))
    const preview = host.open(id).items[0]
    const changed = JSON.stringify(command('b', '乙')) + '\n' + JSON.stringify(command('a')) + '\n'
    writeFileSync(file(id), changed)
    expect(host.item(id, 'a')).toEqual(command('a'))
    expect(ctx.store.historyIndex(id).lines).toBe(2)
    writeFileSync(file(id), '')
    expect(host.item(id, 'a')).toBeNull()
    expect(() => ctx.store.appendItem(id, preview)).toThrow('条目内容读不回来')
    expect(readFileSync(file(id), 'utf8')).toBe('')
  })

  it('读者重叠和未完成的结算不会被压力回收，计费完成后可回收', async () => {
    const { host, ctx, create } = setup()
    const id = create()
    host.putItem(id, command('a'))
    let finish!: () => void
    const held = ctx.m.history.hold(
      id,
      () =>
        new Promise<void>(r => {
          finish = r
        }),
    )
    await ctx.m.history.hold(id, async () => {})
    expect(host.trimHistory(true)).toBe(0)
    finish()
    await held
    const stats = (complete: boolean): Item => ({
      kind: 'turn_stats',
      id: 'stat',
      turnId: 't',
      outcome: 'completed',
      usage: { models: {}, durationMs: 12, settlement: { account: 'a', requests: [], startedAt: 1, complete } },
    })
    host.putItem(id, stats(false))
    expect(host.trimHistory(true)).toBe(0)
    host.putItem(id, stats(true))
    expect(host.trimHistory(true)).toBe(1)
    expect(host.open(id).items.at(-1)).toEqual(stats(true))
  })

  it('同尺寸替换在重建提交前识别，历史和索引重读同一版本', async () => {
    const { host, ctx, create, file } = setup()
    const id = create()
    ctx.store.appendItem(id, command('a'))
    const read = ctx.store.loadItemsAsync.bind(ctx.store)
    vi.spyOn(ctx.store, 'loadItemsAsync').mockImplementationOnce(async (...args) => {
      const result = await read(...args)
      writeFileSync(file(id) + '.next', JSON.stringify(command('b', '乙')) + '\n')
      renameSync(file(id) + '.next', file(id))
      return result
    })
    await host.prepare(id)
    expect(host.open(id).items[0].id).toBe('b')
    expect(host.item(id, 'b')).toEqual(command('b', '乙'))
  })

  it('按最短驻留和高低水位回收，归档优先，最近重开的留下，压力下也不放读者持有的历史', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000)
    const { host, refs, create } = setup({ historyBudget: { highBytes: 31_000, lowBytes: 21_000, minIdleMs: 500 } })
    const ids = Array.from({ length: 5 }, () => create())
    for (const [i, id] of ids.entries()) {
      now.mockReturnValue(1_000 + i)
      host.putItem(id, command('c'))
    }
    await host.archiveSession(ids[4], true)
    refs.set(ids[1], 2)
    expect(host.trimHistory()).toBe(0)
    now.mockReturnValue(2_000)
    host.openSession(ids[0])
    expect(host.trimHistory()).toBe(0)
    now.mockReturnValue(3_000)
    expect(host.trimHistory()).toBe(2)
    expect(ids.map(id => !!host.loaded(id))).toEqual([true, true, false, true, false])
    expect(host.historyStats().releasableBytes).toBeLessThanOrEqual(21_000)
    host.releaseIdleProcesses('memory')
    expect(host.historyStats()).toMatchObject({ runtimes: 1, referenced: 1 })
    refs.set(ids[1], 1)
    expect(host.trimHistory(true)).toBe(0)
    refs.delete(ids[1])
    expect(host.trimHistory(true)).toBe(1)
  })

  it.each([
    undefined,
    () => undefined,
    () => {
      throw new Error('未知')
    },
  ])('引用未知时保守保留', historyReferences => {
    const { host, create } = setup({ historyReferences })
    host.putItem(create(), command('a'))
    expect(host.trimHistory(true)).toBe(0)
    expect(host.historyStats()).toMatchObject({ unknown: 1, protected: 1 })
  })

  it('关闭回收时仍统计候选，压力入口也保留', () => {
    const { host, create } = setup({ historyBudget: false })
    host.putItem(create(), command('a'))
    expect(host.trimHistory(true)).toBe(0)
    expect(host.historyStats().items).toBe(1)
  })

  it('运行、任务、审批、队列、子代理、终端、切源、停止、重连、未写盘条目逐项保护', async () => {
    const { host, ctx, create } = setup()
    const id = create()
    host.putItem(id, command('a'))
    const rt = ctx.runtimes.get(id)!
    for (const patch of [
      { state: 'running' },
      { background: 1 },
      { tasks: [{}] },
      { pending: [{}] },
      { queue: [{}] },
      { subagents: [{ status: 'running' }] },
      { turnId: 't' },
      { goal: { status: 'active' } },
    ]) {
      const original = rt.snapshot
      rt.snapshot = { ...original, ...patch } as SessionSnapshot
      expect(host.trimHistory(true)).toBe(0)
      rt.snapshot = original
    }
    for (const patch of [
      { tuiLive: true },
      { tuiRestore: true },
      { sourceSwitching: true },
      { stopping: true },
      { pumping: true },
      { inspectingContext: true },
      { reconnectTimer: {} },
    ]) {
      const original = { ...rt }
      Object.assign(rt, patch)
      expect(host.trimHistory(true)).toBe(0)
      for (const key of Object.keys(patch)) Reflect.deleteProperty(rt, key)
      Object.assign(rt, original)
    }
    ctx.changingSessions.add(id)
    expect(host.trimHistory(true)).toBe(0)
    ctx.changingSessions.delete(id)
    host.putItem(id, { kind: 'assistant', id: 'b', text: '', status: 'running' })
    ctx.m.events.apply(id, { type: 'item_delta', itemId: 'b', field: 'text', delta: '输出' })
    expect(host.trimHistory(true)).toBe(0)
    host.putItem(id, { kind: 'assistant', id: 'b', text: '输出', status: 'completed' })
    expect(host.trimHistory(true)).toBe(1)
  })
})
