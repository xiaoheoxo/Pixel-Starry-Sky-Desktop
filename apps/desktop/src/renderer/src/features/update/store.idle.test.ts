// 有任务在跑时「跑完后自动重启」（docs/orca-learn.md 第 2 条做法 A）
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UpdateState } from '../../../../shared/types/update'

const engine = vi.hoisted(() => ({
  sessions: [] as { state: string }[],
  listeners: new Set<() => void>(),
}))
vi.mock('@/features/engine/store', () => ({
  getEngineState: () => ({ sessions: engine.sessions }),
  subscribeEngine: (cb: () => void) => {
    engine.listeners.add(cb)
    return () => engine.listeners.delete(cb)
  },
  useEngineState: () => 0,
}))
// 没有 DOM：读一次提示状态就会开始订阅主进程推送
vi.mock('react', () => ({
  useSyncExternalStore: (subscribe: (l: () => void) => () => void, get: () => unknown) => (subscribe(() => {}), get()),
}))

const ready: UpdateState = { status: 'ready', version: '0.9.30-beta', channel: 'installed', beta: false }
let push: (state: UpdateState) => void = () => {}
const install = vi.fn(async () => undefined)
const bridge = {
  install,
  state: async () => ready,
  onChange: (l: (state: UpdateState) => void) => void (push = l),
}
vi.stubGlobal('window', { pixelsky: { update: bridge } })
const { updateActions, useUpdateState: startStore } = await import('./store')
startStore()
await Promise.resolve()

beforeEach(() => push(ready))
afterEach(() => {
  install.mockClear()
  updateActions.cancelWaitInstall()
})

const change = (states: string[]): void => {
  engine.sessions = states.map(state => ({ state }))
  for (const l of [...engine.listeners]) l()
}

describe('跑完后自动重启', () => {
  it('还有任务在跑时不装，最后一个停下才装一次', () => {
    change(['running', 'waiting'])
    updateActions.installWhenIdle()
    expect(install).not.toHaveBeenCalled()
    change(['running', 'idle'])
    expect(install).not.toHaveBeenCalled()
    change(['idle', 'idle'])
    change(['idle', 'idle'])
    expect(install).toHaveBeenCalledTimes(1)
  })

  it('没有在跑的：马上装', () => {
    change(['idle'])
    updateActions.installWhenIdle()
    expect(install).toHaveBeenCalledTimes(1)
  })

  it('取消、点「稍后」后任务停下也不装', () => {
    change(['running'])
    updateActions.installWhenIdle()
    updateActions.cancelWaitInstall()
    change(['idle'])
    updateActions.installWhenIdle()
    expect(install).toHaveBeenCalledTimes(1)
    install.mockClear()
    change(['running'])
    updateActions.installWhenIdle()
    updateActions.dismissNotice('0.9.25-beta')
    change(['idle'])
    expect(install).not.toHaveBeenCalled()
  })

  it('等的时候又在下载新版本：任务停下先不装，新版本下好再装', () => {
    change(['running'])
    updateActions.installWhenIdle()
    push({ ...ready, status: 'downloading', version: '0.9.31-beta' })
    change(['idle'])
    expect(install).not.toHaveBeenCalled()
    push({ ...ready, version: '0.9.31-beta' })
    expect(install).toHaveBeenCalledTimes(1)
  })
})
