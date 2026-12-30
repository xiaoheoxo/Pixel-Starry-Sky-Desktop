import { expect, it, vi } from 'vitest'
import { watchTabProject } from './tabProjects'

it('跨项目同名时同时显示项目，关闭最后一个冲突标签后恢复简短标题', () => {
  const first = vi.fn(),
    second = vi.fn(),
    other = vi.fn(),
    unrelated = vi.fn()
  const closeFirst = watchTabProject('登录', 'A', first)
  const closeSecond = watchTabProject('登录', 'A', second)
  const closeUnrelated = watchTabProject('发布', 'B', unrelated)
  expect(first).toHaveBeenLastCalledWith(false)
  const closeOther = watchTabProject('登录', 'B', other)
  for (const notify of [first, second, other]) expect(notify).toHaveBeenLastCalledWith(true)
  expect(unrelated).toHaveBeenLastCalledWith(false)
  closeOther()
  expect(first).toHaveBeenLastCalledWith(false)
  expect(second).toHaveBeenLastCalledWith(false)
  closeFirst()
  closeSecond()
  closeUnrelated()
})
