import { describe, expect, it } from 'vitest'
import { panelOpenFor, withOpen } from './panelOpen'

describe('右侧面板按对话记开合', () => {
  it('各对话互不影响；再记一次挪到最后', () => {
    let map = withOpen({}, 'a', true)
    map = withOpen(map, 'b', false)
    map = withOpen(map, 'a', false)
    expect(map).toEqual({ b: false, a: false })
    expect(Object.keys(map)).toEqual(['b', 'a'])
  })

  it('一个窗格按对话各自的；并排几个窗格时只看最近一次，记成「开」的对话不把面板带出来', () => {
    const map = { a: true, b: false }
    expect(panelOpenFor(map, 'a', false, false)).toBe(true)
    expect(panelOpenFor(map, 'b', true, false)).toBe(false)
    expect(panelOpenFor(map, 'c', true, false)).toBe(true)
    expect(panelOpenFor(map, 'a', false, true)).toBe(false)
    expect(panelOpenFor(map, 'b', true, true)).toBe(true)
  })

  it('超过 200 个丢最早的', () => {
    let map = {}
    for (let i = 0; i < 201; i++) map = withOpen(map, `s${i}`, true)
    expect(Object.keys(map)).toHaveLength(200)
    expect(map).not.toHaveProperty('s0')
    expect(map).toHaveProperty('s200', true)
  })
})
