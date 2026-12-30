import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HostEvent } from '@pixelsky/protocol'

// 快照的引用计数与释放（docs/ui/renderer-memory.md §3.4）
vi.mock('@/data', () => ({ isDemo: false }))
vi.mock('@/data/demo', () => ({ demo: () => ({}) }))
let machine = 'local'
vi.mock('@/features/machines/store', () => ({
  getMachines: () => ({ currentId: machine }),
  machineOf: (id: string) => (id.startsWith('ssh~') ? 'ssh' : 'local'),
}))

const IDS = ['a', 'b', 'c', 'd', 'e']
const summary = (id: string, over: Record<string, unknown> = {}) => ({
  record: { id, title: id, projectId: 'p', updatedAt: 0, archivedAt: undefined },
  state: 'idle',
  ...over,
})
const snapshotOf = (id: string, over: Record<string, unknown> = {}) => ({
  record: { id },
  items: [],
  state: 'idle',
  pending: [],
  ...over,
})

let onEvent: (e: HostEvent) => void = () => {}
let seqOf: Record<string, number> = {}

async function setup(demoBridge = true, overrides: Record<string, unknown> = {}) {
  vi.resetModules()
  vi.stubGlobal('window', {
    pixelsky: demoBridge
      ? {
          engine: {
            onEvent: (cb: (e: HostEvent) => void) => (onEvent = cb),
            openSession: async (id: string) => ({ snapshot: snapshotOf(id), seq: seqOf[id] ?? 0 }),
            projects: async () => [],
            sessions: async () => IDS.map(id => summary(id)),
            defaults: async () => null,
            engines: async () => [],
            config: async () => null,
            ...overrides,
          },
        }
      : undefined,
    dispatchEvent: () => true,
  })
  const store = await import('./store')
  store.startEngineStore()
  await vi.advanceTimersByTimeAsync(0)
  return store
}

const keys = (store: { getEngineState: () => { snapshots: object } }) => Object.keys(store.getEngineState().snapshots)
const ev = (id: string, seq: number, event: unknown): HostEvent =>
  ({ kind: 'session', sessionId: id, seq, event }) as unknown as HostEvent
const listEvent = (sessions: unknown[]): HostEvent => ({ kind: 'sessions', sessions }) as unknown as HostEvent

/** 依次打开再关掉（引用归零）每个会话 */
async function openAndRelease(store: Awaited<ReturnType<typeof setup>>, ids: string[]) {
  for (const id of ids) {
    store.retainSession(id)
    await store.openSession(id)
    store.releaseSession(id)
  }
}

describe('engine store 快照释放', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    seqOf = {}
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('引用归零后延后 3 秒清理，只留最近 3 个', async () => {
    const store = await setup()
    await openAndRelease(store, IDS)
    expect(keys(store)).toHaveLength(5)
    vi.advanceTimersByTime(2999)
    expect(keys(store)).toHaveLength(5)
    vi.advanceTimersByTime(1)
    expect(keys(store).sort()).toEqual(['c', 'd', 'e'])
  })

  it('引用回到 1 的不删（StrictMode 的 retain → release → retain）', async () => {
    const store = await setup()
    await openAndRelease(store, IDS)
    store.retainSession('a')
    vi.advanceTimersByTime(3000)
    expect(keys(store).sort()).toEqual(['a', 'c', 'd', 'e'].sort())
  })

  it('运行中和等你处理的不释放也不占名额', async () => {
    const store = await setup()
    store.retainSession('a')
    await store.openSession('a')
    onEvent(ev('a', 1, { type: 'status', state: 'running' }))
    store.releaseSession('a')
    await openAndRelease(store, ['b', 'c', 'd', 'e'])
    vi.advanceTimersByTime(3000)
    expect(keys(store).sort()).toEqual(['a', 'c', 'd', 'e'])
  })

  it('归档且没人用的直接删，不等延时', async () => {
    const store = await setup()
    await openAndRelease(store, ['a', 'b'])
    onEvent(
      listEvent(IDS.map(id => summary(id, id === 'a' ? { record: { ...summary(id).record, archivedAt: 1 } } : {}))),
    )
    expect(keys(store)).toEqual(['b'])
  })

  it('释放后事件不会重建快照，再打开序号衔接', async () => {
    const store = await setup()
    await openAndRelease(store, IDS)
    vi.advanceTimersByTime(3000)
    onEvent(ev('a', 1, { type: 'status', state: 'running' }))
    expect(store.getEngineState().snapshots.a).toBeUndefined()
    seqOf.a = 5
    await store.openSession('a')
    onEvent(ev('a', 5, { type: 'status', state: 'running' }))
    expect(store.getEngineState().snapshots.a.state).toBe('idle')
    onEvent(ev('a', 6, { type: 'status', state: 'running' }))
    expect(store.getEngineState().snapshots.a.state).toBe('running')
  })

  it('没有快照但打开过的会话，跑完照样标有新回复', async () => {
    const store = await setup()
    await openAndRelease(store, IDS)
    vi.advanceTimersByTime(3000)
    onEvent(ev('a', 1, { type: 'turn_completed' }))
    expect(store.getEngineState().unread.a).toBe(true)
  })

  it('标签里报过的会话也标；两者都不是的不标；正在看的不标', async () => {
    const store = await setup()
    store.noteTabSessions(['b'])
    onEvent(ev('b', 1, { type: 'turn_completed' }))
    onEvent(ev('c', 1, { type: 'turn_completed' }))
    expect(store.getEngineState().unread).toEqual({ b: true })
    store.noteTabSessions(['d'])
    store.setViewingSet(['d'])
    onEvent(ev('d', 1, { type: 'turn_completed' }))
    expect(store.getEngineState().unread.d).toBeUndefined()
  })

  it('会话删除时清掉引用和记录', async () => {
    const store = await setup()
    await openAndRelease(store, ['a'])
    onEvent(listEvent(IDS.filter(id => id !== 'a').map(id => summary(id))))
    expect(keys(store)).toEqual([])
    onEvent(ev('a', 1, { type: 'turn_completed' }))
    expect(store.getEngineState().unread.a).toBeUndefined()
  })

  it('会话从列表消失但组件还挂着：引用保留，组件卸载时不进释放队列', async () => {
    const store = await setup()
    store.retainSession('a')
    await store.openSession('a')
    onEvent(listEvent(IDS.filter(id => id !== 'a').map(id => summary(id))))
    // 列表里又出现（例如重连），组件还挂着：重新拉到快照后清理不能把它释放
    onEvent(listEvent(IDS.map(id => summary(id))))
    await store.openSession('a')
    vi.advanceTimersByTime(10_000)
    store.getEngineState()
    expect(keys(store)).toContain('a')
    store.releaseSession('a')
    vi.advanceTimersByTime(3000)
    expect(keys(store)).toContain('a')
  })

  it.each([
    { when: ['b'], after: ['b'], unread: true },
    { when: ['b'], after: ['a', 'b'], unread: false },
    { when: ['a', 'b'], after: ['b'], unread: false },
  ])('快照晚到，完成时可见 $when，之后 $after，未读 $unread', async ({ when, after, unread }) => {
    const store = await setup()
    store.setViewingSet(['a'])
    const opened = store.openSession('a')
    store.setViewingSet(when)
    onEvent(ev('a', 1, { type: 'turn_started', turnId: 't' }))
    onEvent(ev('a', 2, { type: 'turn_completed' }))
    store.setViewingSet(after)
    store.setViewingSet(['b'])
    onEvent(ev('a', 2, { type: 'turn_completed' }))
    await opened
    expect(!!store.getEngineState().unread.a).toBe(unread)
    expect(store.getEngineState().snapshots.a.turnId).toBeNull()
    store.markSessionUnread('a', false)
    onEvent(ev('a', 2, { type: 'turn_completed' }))
    expect(store.getEngineState().unread).toEqual({})
  })

  it('载入期间标记已读或归档，回放时不再标未读', async () => {
    const store = await setup()
    const loading = Promise.all([store.openSession('a'), store.openSession('b')])
    for (const id of ['a', 'b']) onEvent(ev(id, 2, { type: 'turn_completed' }))
    store.markSessionUnread('a', false)
    onEvent(listEvent([summary('a'), summary('b', { record: { ...summary('b').record, archivedAt: 2 } })]))
    await loading
    onEvent(ev('b', 3, { type: 'turn_completed' }))
    expect(store.getEngineState().unread).toEqual({})
  })

  it('删除后重开同名会话，旧载入及旧事件不能写入新快照', async () => {
    const old = Promise.withResolvers<unknown>()
    const openSession = vi
      .fn()
      .mockReturnValueOnce(old.promise)
      .mockResolvedValue({ snapshot: snapshotOf('a'), seq: 0 })
    const store = await setup(true, { openSession })
    const loading = store.openSession('a')
    onEvent(ev('a', 2, { type: 'turn_completed' }))
    onEvent(listEvent([]))
    onEvent(listEvent([summary('a')]))
    const next = store.openSession('a')
    old.resolve({ snapshot: snapshotOf('a', { state: 'failed' }), seq: 1 })
    await Promise.all([loading, next])
    expect(store.getEngineState().snapshots.a.state).toBe('idle')
    expect(store.getEngineState().unread).toEqual({})
  })

  it('所有批次到齐才发布一次快照，期间的重叠和后续事件按原序号回放', async () => {
    const initial = {
      snapshot: snapshotOf('a', { items: [{ id: 'one' }] }),
      seq: 7,
      transfer: { token: 't', total: 3 },
    }
    const second = Promise.withResolvers<unknown>()
    const sessionPage = vi
      .fn()
      .mockReturnValueOnce(second.promise)
      .mockResolvedValueOnce({ seq: 7, offset: 2, items: [{ id: 'three' }] })
    const store = await setup(true, { openSession: async () => initial, sessionPage })
    const loading = store.openSession('a')
    await vi.advanceTimersByTimeAsync(0)
    expect(keys(store)).toEqual([])
    expect(sessionPage.mock.calls).toEqual([[{ token: 't', offset: 1 }], [{ token: 't', offset: 2 }]])
    onEvent(ev('a', 7, { type: 'turn_started', turnId: 'old' }))
    onEvent(ev('a', 8, { type: 'status', state: 'running' }))
    second.resolve({ seq: 7, offset: 1, items: [{ id: 'two' }] })
    await loading
    const snap = store.getEngineState().snapshots.a
    expect(snap.items.map(i => i.id)).toEqual(['one', 'two', 'three'])
    expect(snap.state).toBe('running')
    expect(snap.turnId).toBeUndefined()
    expect(initial.snapshot.items).toHaveLength(1)
  })

  it('续取时删除重开，旧传输释放且不会发布半份或覆盖新快照', async () => {
    const page = Promise.withResolvers<unknown>()
    const sessionPage = vi.fn().mockReturnValueOnce(page.promise).mockResolvedValue(null)
    const openSession = vi
      .fn()
      .mockResolvedValueOnce({
        snapshot: snapshotOf('a', { items: [{ id: 'old' }] }),
        seq: 7,
        transfer: { token: 't', total: 5 },
      })
      .mockResolvedValueOnce({ snapshot: snapshotOf('a'), seq: 0 })
    const store = await setup(true, { openSession, sessionPage })
    const loading = store.openSession('a')
    await vi.advanceTimersByTimeAsync(0)
    onEvent(listEvent([]))
    onEvent(listEvent([summary('a')]))
    await store.openSession('a')
    page.resolve({ seq: 7, offset: 1, items: [{ id: 'stale' }] })
    await loading
    expect(sessionPage).toHaveBeenLastCalledWith({ token: 't', offset: null })
    expect(store.getEngineState().snapshots.a.items).toEqual([])
  })

  it.each([
    { seq: 3, offset: 1, items: [{}] },
    { seq: 2, offset: 2, items: [{}] },
    { seq: 2, offset: 1, items: [] },
    null,
  ])('续取失败、序号或位置或长度不一致时整次失败并释放 %j', async part => {
    const sessionPage = vi.fn().mockResolvedValue(part)
    const openSession = async () => ({
      snapshot: snapshotOf('a', { items: [{}] }),
      seq: 2,
      transfer: { token: 'x', total: 2 },
    })
    const store = await setup(true, { openSession, sessionPage })
    await expect(store.openSession('a')).rejects.toThrow()
    expect(sessionPage).toHaveBeenLastCalledWith({ token: 'x', offset: null })
    expect(keys(store)).toEqual([])
  })

  it('宿主引用覆盖载入、复用与暖快照，只在集合变化时通知', async () => {
    const store = await setup()
    const refs: string[][] = []
    const stop = store.observeRetainedSessions(ids => refs.push(ids.sort()))
    expect(refs).toEqual([[]])
    const open = store.openSession('a')
    expect(refs.at(-1)).toEqual(['a'])
    store.retainSession('a')
    await open
    store.releaseSession('a')
    onEvent(ev('a', 1, { type: 'status', state: 'idle' }))
    expect(refs).toHaveLength(2)
    await openAndRelease(store, ['b', 'c', 'd', 'e'])
    expect(refs.at(-1)).toEqual(IDS)
    vi.advanceTimersByTime(3000)
    expect(refs.at(-1)).toEqual(['c', 'd', 'e'])
    onEvent(listEvent([]))
    expect(refs.at(-1)).toEqual([])
    stop()
    store.retainSession('a')
    expect(refs.at(-1)).toEqual([])
  })
  it('重连时仍有组件等首个快照，用新请求替换在途请求，旧序号不再阻塞新事件', async () => {
    const old = Promise.withResolvers<unknown>()
    const openSession = vi
      .fn()
      .mockReturnValueOnce(old.promise)
      .mockResolvedValue({ snapshot: snapshotOf('a'), seq: 0 })
    const store = await setup(true, { openSession })
    store.retainSession('a')
    const loading = store.openSession('a')
    onEvent(ev('a', 10, { type: 'status', state: 'failed' }))
    store.invalidateRemoteSnapshots('local')
    old.resolve({ snapshot: snapshotOf('a'), seq: 1 })
    await loading
    onEvent(ev('a', 1, { type: 'status', state: 'running' }))
    expect(store.getEngineState().snapshots.a.state).toBe('running')
  })

  it('演示模式（没有 bridge）不释放', async () => {
    const store = await setup(false)
    store.retainSession('a')
    store.releaseSession('a')
    vi.advanceTimersByTime(5000)
    expect(keys(store)).toEqual([])
  })
})

describe('startEngineStore 启动顺序', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('先订阅事件，再向主进程报到，最后才拉列表', async () => {
    vi.resetModules()
    const calls: string[] = []
    const call = (name: string, value: unknown) => async () => (calls.push(name), value)
    vi.stubGlobal('window', {
      pixelsky: {
        app: { ready: call('ready', undefined) },
        engine: {
          onEvent: () => void calls.push('subscribe'),
          projects: call('projects', []),
          sessions: call('sessions', []),
          defaults: call('defaults', null),
          engines: call('engines', []),
          config: call('config', null),
        },
      },
      dispatchEvent: () => true,
    })
    const store = await import('./store')
    store.startEngineStore()
    await vi.advanceTimersByTimeAsync(0)
    expect(calls.slice(0, 3)).toEqual(['subscribe', 'ready', 'projects'])
  })

  it.each(['projects', 'sessions'])('首次加载只推送 %s，不覆盖新值也不漏掉另一份列表', async kind => {
    const late = Promise.withResolvers<unknown>()
    const store = await setup(true, { projects: async () => [{ id: 'p' }], defaults: () => late.promise })
    if (kind === 'sessions') onEvent(listEvent([summary('a')]))
    else onEvent({ kind: 'projects', projects: [{ id: 'new' }] } as HostEvent)
    late.resolve(null)
    await vi.advanceTimersByTimeAsync(0)
    const state = store.getEngineState()
    expect(state.ready).toBe(true)
    expect(state.projects.map(p => p.id)).toEqual([kind === 'projects' ? 'new' : 'p'])
    expect(state.sessions.map(s => s.record.id)).toEqual(kind === 'sessions' ? ['a'] : IDS)
  })
  it('首次列表返回前已打开会话且收到删除，迟到的旧快照不能留下', async () => {
    const delayed = Promise.withResolvers<unknown>()
    const store = await setup(true, { defaults: () => delayed.promise })
    const old = store.openSession('a')
    onEvent(ev('a', 1, { type: 'turn_completed' }))
    onEvent(listEvent([]))
    await old
    delayed.resolve(null)
    await vi.advanceTimersByTimeAsync(0)
    const state = store.getEngineState()
    expect(state.sessions).toEqual([])
    expect(state.snapshots).toEqual({})
    expect(state.unread).toEqual({})
  })
  it('首次加载还没结束就切机器，旧配置和列表回不来', async () => {
    const late = Promise.withResolvers<unknown>()
    const store = await setup(true, {
      projects: async () => [{ id: machine === 'local' ? 'p' : 'ssh~p' }],
      sessions: async () => [summary(machine === 'local' ? 'a' : 'ssh~a')],
      defaults: () => (machine === 'local' ? late.promise : Promise.resolve({ engine: 'codex' })),
      engines: async () => [{ id: machine }],
    })
    machine = 'ssh'
    try {
      await store.refreshMachineEngine(machine)
      late.resolve({ engine: 'claude' })
      await vi.advanceTimersByTimeAsync(0)
      const state = store.getEngineState()
      expect(state.ready).toBe(true)
      expect(state.defaults).toMatchObject({ engine: 'codex' })
      expect(state.currentProjectId).toBe('ssh~p')
      expect(state.sessions.map(s => s.record.id)).toEqual(['ssh~a'])
    } finally {
      machine = 'local'
    }
  })
  it('没有 bridge（演示模式）只报到，不拉列表', async () => {
    vi.resetModules()
    const ready = vi.fn(async () => undefined)
    vi.stubGlobal('window', { pixelsky: { app: { ready } }, dispatchEvent: () => true })
    const store = await import('./store')
    store.startEngineStore()
    await vi.advanceTimersByTimeAsync(0)
    expect(ready).toHaveBeenCalledTimes(1)
  })
})
