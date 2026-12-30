import { afterEach, expect, it, vi } from 'vitest'
import { CAPTURE_MS, idleCapture, REPORT_MS } from '../../shared/performance'
import { ipcTiming, setIpcTiming, timedRemote } from '../ipc/timing'
import { PerformanceCapture } from './performanceCapture'

afterEach(() => {
  setIpcTiming()
  vi.useRealTimers()
})

it('默认无定时器，开关在窗口间广播，到期收尾，重新开启不接收旧调用', async () => {
  vi.useFakeTimers()
  const change = vi.fn(),
    write = vi.fn()
  const capture = new PerformanceCapture(change, write)
  expect(capture.state()).toEqual(idleCapture)
  expect(vi.getTimerCount()).toBe(0)
  const active = capture.state(true)
  expect(active.until).toBe(Date.now() + CAPTURE_MS)
  const first = ipcTiming()!
  let resolve!: (value: number) => void
  const ssh = timedRemote(
    'ssh-a',
    () =>
      new Promise<number>(done => {
        resolve = done
      }),
  )
  vi.advanceTimersByTime(REPORT_MS)
  expect(capture.state(true)).toEqual(active)
  expect(change).toHaveBeenCalledTimes(1)
  const firstReport = write.mock.calls.at(-1)?.[0]
  expect(firstReport.reason).toBe('periodic')
  // 心跳和报告在同一时刻到期，最后一次心跳可能排在报告之后。
  expect([1499, 1500]).toContain(firstReport.lagMs.count)
  vi.advanceTimersByTime(CAPTURE_MS - REPORT_MS)
  expect(write.mock.calls.at(-1)?.[0]).toMatchObject({ reason: 'expired' })
  expect(vi.getTimerCount()).toBe(0)
  expect(ipcTiming()).toBeUndefined()
  expect(capture.state(true).revision).toBeGreaterThan(active.revision)
  resolve(7)
  await expect(ssh).resolves.toBe(7)
  await expect(
    timedRemote('wsl-a', async () => {
      throw new Error('gone')
    }),
  ).rejects.toThrow('gone')
  expect(first.summary().sshMs.count).toBe(1)
  expect(ipcTiming()?.summary()).toMatchObject({ sshMs: { count: 0 }, wslMs: { count: 1 } })
  capture.state(false)
  expect(vi.getTimerCount()).toBe(0)
})

it('睡眠时不记心跳和等待，恢复后不延长原截止时间，退出无残留', () => {
  vi.useFakeTimers()
  const write = vi.fn()
  const capture = new PerformanceCapture(() => {}, write)
  const active = capture.state(true)
  vi.advanceTimersByTime(100)
  capture.pause(true)
  expect(ipcTiming()).toBeUndefined()
  expect(write.mock.calls.at(-1)?.[0]).toMatchObject({ reason: 'suspend', lagMs: { count: 5 } })
  vi.advanceTimersByTime(REPORT_MS)
  expect(write).toHaveBeenCalledTimes(2)
  capture.pause(false)
  expect(capture.state().until).toBe(active.until)
  vi.advanceTimersByTime(80)
  capture.stop('shutdown')
  expect(write.mock.calls.at(-1)?.[0]).toMatchObject({ reason: 'shutdown', lagMs: { count: 4 } })
  expect(vi.getTimerCount()).toBe(0)
})

it('睡眠期间超过截止时间，或记录端异常，不能重新激活采集', () => {
  vi.useFakeTimers()
  const capture = new PerformanceCapture(
    () => {},
    () => {
      throw new Error('disk')
    },
  )
  capture.state(true)
  capture.pause(true)
  vi.setSystemTime(Date.now() + CAPTURE_MS + 1)
  capture.pause(false)
  expect(capture.state().until).toBe(0)
  expect(vi.getTimerCount()).toBe(0)
})
