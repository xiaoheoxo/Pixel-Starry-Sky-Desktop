import { expect, it, vi } from 'vitest'
import { TurnWaiters } from '../src/turn-waiters'

it('各自超时；收尾唤醒其余等待者，下轮不沿用旧的完成信号', async () => {
  vi.useFakeTimers()
  try {
    const turns = new TurnWaiters()
    const expired = turns.wait(10),
      first = turns.wait(20),
      second = turns.wait(30)
    vi.advanceTimersByTime(10)
    expect(await expired).toBe(false)
    turns.finish()
    expect(await Promise.all([first, second])).toEqual([true, true])
    expect(vi.getTimerCount()).toBe(0)
    turns.finish()
    const next = turns.wait(50)
    vi.advanceTimersByTime(50)
    expect(await next).toBe(false)
  } finally {
    vi.useRealTimers()
  }
})
