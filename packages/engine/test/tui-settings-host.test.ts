// 终端模式里改的模型、强度不等切回，概况跟着变（docs/ui/tui-toggle.md §13.1）
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { EngineInfo, SessionRecord, TuiMark } from '@pixelsky/protocol'
import type { EngineAdapter, EngineSession, TuiLaunch } from '../src/adapter'
import { EngineHost } from '../src/host'
import type { NativeRead, NativeSessionList, NewerTurns, SettingsChange } from '../src/native/types'
import { ENGINES } from '../src/registry'

let root: string
let hosts: EngineHost[]
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'pixelsky-tui-settings-'))
  hosts = []
})
afterEach(async () => {
  await Promise.all(hosts.map(h => h.shutdown()))
  rmSync(root, { recursive: true, force: true })
})

/** 终端里改的设置按 changed 给 */
class FakeTui implements EngineAdapter {
  readonly engine = 'pixel' as const
  changed: SettingsChange | undefined | null = undefined
  asked: { model: string | null; effort: string | null }[] = []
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
    return { items: [], turns: 0, shown: 0, gap: 0, leafUuid: null, at: null } as unknown as NewerTurns
  }
  async tuiSettings(
    _cwd: string,
    _id: string,
    _afters: readonly string[],
    launched: { model: string | null; effort: string | null },
  ): Promise<SettingsChange | undefined | null> {
    this.asked.push(launched)
    return this.changed
  }
  tuiLaunch(r: SessionRecord): TuiLaunch {
    return { command: 'node', args: [], env: {}, cwd: r.cwd, engineSessionId: 's.jsonl' }
  }
}

describe('终端模式里改的模型、强度', () => {
  it('切回之前就跟着变；改回来跟着回去；读不到不动；切回后不再看', async () => {
    const fake = new FakeTui()
    const host = new EngineHost({ dataDir: join(root, 'data'), adapters: { pixel: fake }, emit: () => {} })
    hosts.push(host)
    const rec = host.createSession({ projectId: host.addProject(root).id, engine: 'pixel', model: null, effort: null })
    await host.update(rec.id, { model: 'alpha' })
    await host.prepareTui(rec.id)
    const tick = () =>
      (host as unknown as { m: { native: { tuiSettingsTick(id: string): Promise<void> } } }).m.native.tuiSettingsTick(
        rec.id,
      )
    const now = () => host.record(rec.id)!

    fake.changed = { model: 'beta', effort: 'high' }
    await tick()
    expect([now().model, now().effort]).toEqual(['beta', 'high'])
    expect(fake.asked[0]).toEqual({ model: 'alpha', effort: null })
    // 读不到（记录不在、对不上）：不动
    fake.changed = null
    await tick()
    expect([now().model, now().effort]).toEqual(['beta', 'high'])
    // 终端里改回切过去时的：跟着回去（强度原来是跟随默认）
    fake.changed = undefined
    await tick()
    expect([now().model, now().effort]).toEqual(['alpha', null])

    host.clearTui(rec.id)
    fake.changed = { model: 'gamma' }
    const asked = fake.asked.length
    await tick()
    expect(fake.asked.length).toBe(asked)
    expect(now().model).toBe('alpha')
  })
})
