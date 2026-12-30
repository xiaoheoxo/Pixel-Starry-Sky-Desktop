import { EventEmitter } from 'node:events'
import type { IpcMainInvokeEvent } from 'electron'
import type { OpenedSession } from '@pixelsky/protocol'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SessionPages } from './sessionPages'

const windowEvent = () => {
  const frame = {}
  const sender = Object.assign(new EventEmitter(), { mainFrame: frame, isDestroyed: () => false })
  return { sender, senderFrame: frame } as unknown as IpcMainInvokeEvent
}
const opened = (length = 8193) =>
  ({
    snapshot: { items: Array.from({ length }, (_, i) => ({ id: String(i) })), turnId: 'live' },
    seq: 12,
  }) as OpenedSession

beforeEach(() => {
  vi.stubEnv('PIXELSKY_SESSION_PAGES', '1')
  vi.useFakeTimers()
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

it('固定事件序号和读到的条目，按页续取至尾项，完成即释放', async () => {
  const pages = new SessionPages(),
    e = windowEvent(),
    full = opened()
  const first = await pages.open(e, Promise.resolve(full))
  expect(first.snapshot.items).toEqual(full.snapshot.items.slice(0, 4096))
  expect(first.snapshot.turnId).toBe('live')
  const { token, total } = first.transfer!
  expect(total).toBe(8193)
  const earlier = full.snapshot.items
  full.snapshot = { ...full.snapshot, items: [] }
  full.seq++
  expect(pages.read(windowEvent(), { token, offset: 4096 })).toBeNull()
  expect(pages.read({ ...e, senderFrame: null }, { token, offset: null })).toBeNull()
  expect(pages.read(e, { token, offset: 4096 })).toEqual({ offset: 4096, seq: 12, items: earlier.slice(4096, 8192) })
  expect(pages.read(e, { token, offset: 8192 })).toEqual({ offset: 8192, seq: 12, items: earlier.slice(8192) })
  expect(pages.read(e, { token, offset: 8192 })).toBeNull()
  expect(vi.getTimerCount()).toBe(0)
})

it.each(['did-navigate', 'render-process-gone', 'destroyed'])(
  '%s 释放原窗口，旧的在途载入不能重新登记',
  async event => {
    const pages = new SessionPages(),
      e = windowEvent()
    const first = await pages.open(e, Promise.resolve(opened()))
    const loading = pages.open(e, Promise.resolve(opened()))
    e.sender.emit(event)
    await expect(loading).rejects.toThrow()
    expect(pages.read(e, { token: first.transfer!.token, offset: 4096 })).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
  },
)

it('超时按最后一次有效读取计，取消、乱序立即释放', async () => {
  const pages = new SessionPages(),
    e = windowEvent()
  for (const offset of [null, 4097, '4096']) {
    const { transfer } = await pages.open(e, Promise.resolve(opened()))
    expect(pages.read(e, { token: transfer!.token, offset })).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
  }
  const { transfer } = await pages.open(e, Promise.resolve(opened()))
  vi.advanceTimersByTime(29_000)
  expect(pages.read(e, { token: transfer!.token, offset: 4096 })).not.toBeNull()
  vi.advanceTimersByTime(29_000)
  expect(vi.getTimerCount()).toBe(1)
  vi.advanceTimersByTime(1_000)
  expect(vi.getTimerCount()).toBe(0)
  expect(pages.read(e, { token: transfer!.token, offset: 8192 })).toBeNull()
})

it('小历史、并发满及关闭分批时原样交付，窗口间不挤占额度', async () => {
  const pages = new SessionPages(),
    e = windowEvent(),
    full = opened(4097),
    small = opened(4096)
  expect(await pages.open(e, Promise.resolve(small))).toBe(small)
  for (let i = 0; i < 4; i++) expect((await pages.open(e, Promise.resolve(full))).transfer).toBeDefined()
  expect(await pages.open(e, Promise.resolve(full))).toBe(full)
  expect((await pages.open(windowEvent(), Promise.resolve(full))).transfer).toBeDefined()
  vi.stubEnv('PIXELSKY_SESSION_PAGES', '0')
  expect(await pages.open(windowEvent(), Promise.resolve(full))).toBe(full)
  vi.advanceTimersByTime(30_000)
  expect(vi.getTimerCount()).toBe(0)
})
