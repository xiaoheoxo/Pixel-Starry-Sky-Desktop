import { expect, it, vi, afterEach } from 'vitest'
import { idleCapture, type CaptureState } from '../../../../shared/performance'
import { InteractionTiming, ProbeTiming } from './interactionTiming'
import { installPerformanceCapture } from './performanceCapture'

it('分别统计输入与组字，隐藏和恢复间隔不算掉帧，待处理事件有上限', () => {
  const subject = new InteractionTiming()
  subject.frame(3)
  subject.event(7, true)
  subject.event(8, false)
  subject.frame(19)
  subject.event(20, true)
  subject.resetFrame()
  subject.frame(10000)
  for (let n = 0; n < 300; n++) subject.event(10001, false)
  for (const duration of [20, 50, 80, 100, 200, 210]) subject.longTask(duration)
  expect(subject.summary()).toMatchObject({
    received: 303,
    skipped: 45,
    pending: 256,
    frameMs: { count: 1, max: 16 },
    inputToFrameMs: { count: 1, max: 11 },
    compositionToFrameMs: { count: 1, max: 12 },
    over50: 5,
    over100: 3,
    over200: 2,
  })
  subject.frame(10020)
  expect(subject.summary().inputToFrameMs.count).toBe(257)
})

it('主进程和界面的时钟原点不同，探针两段均在往返时长以内', () => {
  const samples = new ProbeTiming()
  samples.add(101, 70001, 103)
  samples.add(201, 70104, 209)
  samples.add(100, NaN, 101)
  expect(samples.summary()).toMatchObject({
    probeFailures: 1,
    calibrationRttMs: 2,
    probeMs: { max: 8 },
    queueEstimateMs: { max: 4 },
    deliveryEstimateMs: { max: 4 },
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('未开启时不逐帧采样，迟到的查询、隐藏、停用、卸载均不会漏停', async () => {
  vi.useFakeTimers()
  const doc = Object.assign(new EventTarget(), { hidden: false })
  vi.stubGlobal('document', doc)
  vi.stubGlobal('window', Object.assign(new EventTarget(), { setTimeout, clearTimeout, setInterval, clearInterval }))
  vi.stubGlobal('PerformanceObserver', undefined)
  const request = vi.fn(() => 1),
    cancel = vi.fn(),
    off = vi.fn(),
    write = vi.fn()
  vi.stubGlobal('requestAnimationFrame', request)
  vi.stubGlobal('cancelAnimationFrame', cancel)
  let resolve!: (state: CaptureState) => void
  const query = new Promise<CaptureState>(done => {
    resolve = done
  })
  let update!: (state: CaptureState) => void
  const remove = installPerformanceCapture({
    profile: () => query,
    onProfile: fn => {
      update = fn
      return off
    },
    probe: async () => 0,
    write,
    roundTrips: () => undefined,
  })
  expect(request).not.toHaveBeenCalled()
  const state = { revision: 2, until: Date.now() + 5000, paused: false }
  update(state)
  expect(request).toHaveBeenCalledTimes(1)
  doc.hidden = true
  doc.dispatchEvent(new Event('visibilitychange'))
  expect(cancel).toHaveBeenCalled()
  doc.hidden = false
  doc.dispatchEvent(new Event('visibilitychange'))
  expect(request).toHaveBeenCalledTimes(2)
  update({ ...idleCapture, revision: 3 })
  resolve(state)
  await query
  expect(request).toHaveBeenCalledTimes(2)
  expect(write).toHaveBeenCalledTimes(1)
  expect(vi.getTimerCount()).toBe(0)
  update({ ...state, revision: 4 })
  vi.advanceTimersByTime(5000)
  expect(write).toHaveBeenCalledTimes(2)
  remove()
  expect(off).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})
