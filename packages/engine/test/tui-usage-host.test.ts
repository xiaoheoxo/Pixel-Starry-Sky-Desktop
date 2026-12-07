// 终端模式里聊的用量记进本机用量（docs/ui/tui-toggle.md §14）
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { EngineInfo, Item, ModelTurnUsage, PlatformCharge, SessionRecord, TuiMark } from '@pixelsky/protocol'
import type { EngineAdapter, EngineSession, TuiLaunch } from '../src/adapter'
import { EngineHost, type EngineHostOptions } from '../src/host'
import type { NativeRead, NativeSessionList, NewerTurns } from '../src/native/types'
import { ENGINES } from '../src/registry'

let root: string
let hosts: EngineHost[]
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'pixelsky-tui-usage-'))
  hosts = []
})
afterEach(async () => {
  await Promise.all(hosts.map(h => h.shutdown()))
  rmSync(root, { recursive: true, force: true })
})

const until = async (fn: () => boolean) => {
  for (let i = 0; i < 200; i++) {
    if (fn()) return
    await new Promise(r => setTimeout(r, 5))
  }
  throw new Error('timeout')
}

/** 终端里聊了一轮；用量按 tuiUsage 给（不走平台时宿主读它） */
class FakeTui implements EngineAdapter {
  readonly engine = 'pixel' as const
  usage: Record<string, ModelTurnUsage> = {}
  usageSince: number[] = []
  async info(): Promise<EngineInfo> {
    return { ...ENGINES.pixel, status: 'ready', version: '0', path: null, message: null }
  }
  createSession(): EngineSession {
    throw new Error('不用界面进程')
  }
  async nativeSessions(): Promise<NativeSessionList> {
    return { sessions: [] } as unknown as NativeSessionList
  }
  async readNativeSession(): Promise<NativeRead | null> {
    return null
  }
  async tuiMark(): Promise<TuiMark | null> {
    return { leaf: '', size: 0 }
  }
  async newerSinceMark(): Promise<NewerTurns | null> {
    const items: Item[] = [
      { kind: 'user', id: 'u-tui', text: '终端里问的' } as Item,
      { kind: 'assistant', id: 'a-tui', text: '答', status: 'completed' } as Item,
    ]
    return { items, turns: 1, shown: 1, gap: 0, leafUuid: null, at: null } as NewerTurns
  }
  tuiLaunch(r: SessionRecord): TuiLaunch {
    return { command: 'node', args: [], env: {}, cwd: r.cwd, engineSessionId: 's.jsonl' }
  }
  tuiUsage(_r: SessionRecord, since: number): Record<string, ModelTurnUsage> {
    this.usageSince.push(since)
    return this.usage
  }
}

function setup(opts: Partial<EngineHostOptions> = {}) {
  const fake = new FakeTui()
  const host = new EngineHost({ dataDir: join(root, 'data'), adapters: { pixel: fake }, emit: () => {}, ...opts })
  hosts.push(host)
  const project = host.addProject(root)
  const rec = host.createSession({ projectId: project.id, engine: 'pixel', model: null, effort: null })
  return { fake, host, rec }
}
const stats = (host: EngineHost, id: string) => host.open(id).items.filter(i => i.kind === 'turn_stats')

describe('终端模式的用量', () => {
  it('平台线路：终端里经网关的请求在切回时记一行，按实扣结算，排在补上的轮次后面', async () => {
    const { host, rec } = setup({
      settlementDelays: [5],
      platformCharges: async s =>
        s.requests.map(
          r =>
            ({
              requestId: r.id,
              model: r.model,
              groupId: r.groupId,
              costUsd: 0.01,
              billing: 'balance',
              rateMultiplier: 1,
              input: 100,
              output: 20,
              cacheRead: 0,
              cacheWrite: 0,
            }) as PlatformCharge,
        ),
    })
    await host.update(rec.id, { platform: { account: 'alice', groupId: '7' } })
    await host.prepareTui(rec.id)
    host.platformRequestContext(host.record(rec.id)!)!('req-1', 'alpha')
    expect(await host.syncFromTui(rec.id)).toEqual({ added: 1, mismatched: false })
    host.clearTui(rec.id)
    expect(
      host
        .open(rec.id)
        .items.map(i => i.kind)
        .slice(-3),
    ).toEqual(['user', 'assistant', 'turn_stats'])
    await until(() => stats(host, rec.id).some(i => i.kind === 'turn_stats' && i.usage.settlement?.complete))
    expect(stats(host, rec.id)[0]).toMatchObject({
      usage: { models: { alpha: { input: 100, output: 20, costUsd: 0.01, costSource: 'platform' } } },
    })
    const page = host.usageList({ range: 'today', now: Date.now() + 10, filter: {}, offset: 0, limit: 10 })
    expect(page.records[0]).toMatchObject({ route: 'pixelsky', costUsd: 0.01 })
  })

  it('平台线路终端里没发请求：不记', async () => {
    const { host, rec } = setup()
    await host.update(rec.id, { platform: { account: 'alice', groupId: '7' } })
    await host.prepareTui(rec.id)
    await host.syncFromTui(rec.id)
    host.clearTui(rec.id)
    expect(stats(host, rec.id)).toEqual([])
  })

  it('不走平台：按引擎记录给的用量记一行，用的是切过去的时间；切回后再补（终端外接着聊的）不重复记', async () => {
    const { fake, host, rec } = setup()
    fake.usage = { alpha: { input: 5, output: 1, cacheRead: 0, cacheWrite: 0, costUsd: null, requests: 1 } }
    await host.prepareTui(rec.id)
    const since = host.record(rec.id)!.tui!.since
    await host.syncFromTui(rec.id)
    host.clearTui(rec.id)
    expect(fake.usageSince).toEqual([since])
    expect(stats(host, rec.id)).toHaveLength(1)
    expect(stats(host, rec.id)[0]).toMatchObject({ usage: { models: { alpha: { input: 5, output: 1 } } } })
    await host.syncFromTui(rec.id)
    expect(fake.usageSince).toHaveLength(1)
  })

  it('终端里聊完没切回就退出：没结算的请求存下来，下次打开（当作已切回）时记上', async () => {
    const charges = {
      settlementDelays: [5],
      platformCharges: async (s: { requests: { id: string; model: string; groupId: string }[] }) =>
        s.requests.map(
          r =>
            ({
              requestId: r.id,
              model: r.model,
              groupId: r.groupId,
              costUsd: 0.02,
              billing: 'balance',
              rateMultiplier: 1,
              input: 1,
              output: 1,
              cacheRead: 0,
              cacheWrite: 0,
            }) as PlatformCharge,
        ),
    }
    const { host, rec } = setup(charges)
    await host.update(rec.id, { platform: { account: 'alice', groupId: '7' } })
    await host.prepareTui(rec.id)
    host.platformRequestContext(host.record(rec.id)!)!('req-late', 'alpha')
    await host.shutdown()

    const again = new EngineHost({
      dataDir: join(root, 'data'),
      adapters: { pixel: new FakeTui() },
      emit: () => {},
      ...charges,
    })
    hosts.push(again)
    // 界面打开会话走 openSession：重启前还标着终端模式的当作已切回、补轮次
    again.openSession(rec.id)
    await until(() => stats(again, rec.id).some(i => i.kind === 'turn_stats' && i.usage.settlement?.complete))
    expect(stats(again, rec.id)[0]).toMatchObject({ usage: { models: { alpha: { costUsd: 0.02 } } } })
  })
})
