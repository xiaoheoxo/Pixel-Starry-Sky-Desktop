import { expect, it, vi } from 'vitest'
import { watchClock } from './stepClock'

it('同频共用一次唤醒，隐藏暂停、再显示立即更新、全部卸载后无定时器', () => {
  vi.useFakeTimers()
  try {
    vi.setSystemTime(100)
    const a = vi.fn(),
      b = vi.fn()
    const stopA = watchClock(1000, a),
      stopB = watchClock(1000, b)
    expect(vi.getTimerCount()).toBe(1)
    stopA()
    vi.advanceTimersByTime(2500)
    expect(a).toHaveBeenCalledTimes(1)
    expect(b).toHaveBeenLastCalledWith(2100)
    const resume = watchClock(1000, a)
    expect(a).toHaveBeenLastCalledWith(2600)
    stopB()
    resume()
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})
