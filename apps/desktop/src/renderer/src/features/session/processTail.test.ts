import { describe, expect, it } from 'vitest'
import type { Item } from '@pixelsky/protocol'
import { processTail } from './viewModeModel'

const step = (id: string, status = 'completed'): Item =>
  ({ id, kind: 'command', status, command: id, output: '', exitCode: status === 'failed' ? 1 : 0 }) as unknown as Item

describe('「执行」收着时露出来的条目', () => {
  const [a, b, c, d] = [step('a'), step('b'), step('c'), step('d', 'running')]
  const ids = (items: Item[]) => items.map(i => i.id)

  it('运行中露出最近 2 条；结束后不露', () => {
    expect(ids(processTail([a, b, c, d], [a, b, c, d], true, null))).toEqual(['c', 'd'])
    expect(ids(processTail([a, b, c], [a, b, c], false, null))).toEqual([])
  })

  it('状态行正在写的那一步不再露一遍，往前补一条做完的', () => {
    expect(ids(processTail([a, b, c, d], [a, b, c, d], true, d))).toEqual(['b', 'c'])
    expect(ids(processTail([d], [d], true, d))).toEqual([])
  })

  it('失败的不在这里露（在「需要你看」里），也不占最近 2 条的位置', () => {
    const bad = step('x', 'failed')
    expect(ids(processTail([a, b, bad, d], [a, b, bad, d], true, d))).toEqual(['a', 'b'])
    expect(ids(processTail([bad, a], [bad, a], false, null))).toEqual([])
  })
})
