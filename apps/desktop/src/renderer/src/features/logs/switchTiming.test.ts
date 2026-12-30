import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createSwitchTiming, switchStart } from './switchTiming'

describe('switchStart', () => {
  it('1 秒内的点击、按键算起点', () => {
    expect(switchStart(5_000, 4_200)).toBe(4_200)
    expect(switchStart(5_000, 4_000)).toBe(4_000)
  })

  it('太久以前的输入、从没输入过：不量', () => {
    expect(switchStart(5_000, 3_999)).toBeNull()
    expect(switchStart(5_000, -Infinity)).toBeNull()
  })
})

describe('切换操作', () => {
  const write = vi.fn()
  beforeEach(() => {
    write.mockClear()
    vi.useFakeTimers()
    vi.stubGlobal('document', { hidden: false })
    vi.stubGlobal('requestAnimationFrame', (fn: () => void) => setTimeout(fn, 16))
    vi.stubGlobal('cancelAnimationFrame', clearTimeout)
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('对话模式提交晚于一秒仍计入，等快照、可交互和帧后分别记，保留慢告警', () => {
    const m = createSwitchTiming({ write }, true)
    const id = '/secret/session@example.org'
    m.start(id, 'chat', false, performance.now())
    vi.advanceTimersByTime(1200)
    m.commit(id, 'chat', true, undefined)
    vi.advanceTimersByTime(99)
    m.commit(id, 'chat', false, 12)
    vi.advanceTimersByTime(20)
    m.flush()
    expect(write).toHaveBeenCalledWith(
      'warn',
      '切换会话慢',
      expect.objectContaining({ cold: true, commitMs: 1200, loadMs: 99, items: 12 }),
    )
    expect(write.mock.lastCall?.[2]).toMatchObject({
      started: 1,
      success: 1,
      missing: 0,
      size: 1,
      inFlight: 0,
      samples: [{ mode: 'chat', path: 'load', readyMs: 1299, frameMs: expect.any(Number) }],
    })
    expect(JSON.stringify(write.mock.calls)).not.toContain(id)
  })
  it('代码模式和对话快速连切，过期失败、帧与重复提交均不能重复结算', () => {
    const m = createSwitchTiming({ write }, true)
    m.start('a', 'chat', true, performance.now())
    m.commit('a', 'chat', false, 2)
    m.start('b', 'code', true, performance.now())
    m.fail('a')
    m.commit('b', 'code', true, 1)
    m.commit('b', 'code', true, 1)
    vi.advanceTimersByTime(20)
    m.flush()
    expect(write).toHaveBeenCalledTimes(1)
    expect(write.mock.lastCall?.[2]).toMatchObject({
      started: 2,
      success: 1,
      cancelled: 1,
      inFlight: 0,
      samples: [
        { path: 'mounted', outcome: 'cancelled' },
        { mode: 'code', path: 'remount', outcome: 'success' },
      ],
    })
  })
  it('切走、隐藏、加载失败、超时以及还在等快照的操作都能对账', () => {
    const m = createSwitchTiming({ write }, true)
    m.start('a', 'code', false, performance.now())
    m.leave('a', 'code')
    m.start('b', 'chat', false, performance.now())
    m.fail('b')
    m.start('c', 'chat', true, performance.now())
    m.commit('c', 'chat', false, 1)
    vi.stubGlobal('document', { hidden: true })
    vi.advanceTimersByTime(20)
    vi.stubGlobal('document', { hidden: false })
    m.start('d', 'code', false, performance.now())
    m.commit('d', 'code', true, undefined)
    vi.advanceTimersByTime(10_000)
    expect(write.mock.lastCall?.[2]).toMatchObject({
      started: 4,
      success: 0,
      cancelled: 2,
      failed: 1,
      timeout: 0,
      inFlight: 1,
    })
    expect(write.mock.lastCall?.[2].samples[2]).toMatchObject({ visible: false, outcome: 'cancelled' })
    vi.advanceTimersByTime(5000)
    m.commit('d', 'code', true, 5)
    m.flush()
    expect(write.mock.lastCall?.[2]).toMatchObject({
      started: 4,
      cancelled: 2,
      failed: 1,
      timeout: 1,
      inFlight: 0,
      missing: 3,
      size: 1,
    })
  })
  it('明细满了只丢最早的样本，保留计数，关闭统计仍有原告警', () => {
    const m = createSwitchTiming({ write }, true)
    for (let i = 0; i < 40; i++) m.start('a', 'chat', true, performance.now())
    m.cancel()
    m.flush()
    expect(write.mock.lastCall?.[2]).toMatchObject({ started: 40, cancelled: 40, size: 32, dropped: 8 })
    write.mockClear()
    const off = createSwitchTiming({ write }, false)
    off.start('a', 'chat', true, performance.now())
    vi.advanceTimersByTime(120)
    off.commit('a', 'chat', false, 1)
    vi.advanceTimersByTime(10000)
    off.flush()
    expect(write).toHaveBeenCalledTimes(1)
    expect(write.mock.lastCall?.[0]).toBe('warn')
  })
})
