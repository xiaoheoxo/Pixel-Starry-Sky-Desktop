import { expect, it, vi } from 'vitest'
import type { DesktopLink } from '@/connection'
import { retainSession } from './sessionWatch'

it('同机同会话两个读者，按连接归还，换连接或断线时不取消新订阅', () => {
  const link = () => ({ state: 'ready', call: vi.fn(async () => null) }) as unknown as DesktopLink
  const old = link(),
    current = link()
  const outer = retainSession(old, 's'),
    inner = retainSession(old, 's'),
    next = retainSession(current, 's')
  inner()
  expect(old.call).not.toHaveBeenCalled()
  outer()
  expect(old.call).toHaveBeenCalledExactlyOnceWith('unwatch', 's')
  expect(current.call).not.toHaveBeenCalled()
  next()
  expect(current.call).toHaveBeenCalledExactlyOnceWith('unwatch', 's')
  const off = retainSession(current, 's')
  current.state = 'offline'
  off()
  expect(current.call).toHaveBeenCalledTimes(1)
})
