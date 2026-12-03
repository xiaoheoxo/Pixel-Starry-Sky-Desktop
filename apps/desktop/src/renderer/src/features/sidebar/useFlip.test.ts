import { describe, expect, it } from 'vitest'
import { removalOnly } from './useFlip'

describe('removalOnly', () => {
  it('is true when rows only disappear and the rest keep their order', () => {
    expect(removalOnly('a|b|c', 'a|c')).toBe(true)
    expect(removalOnly('a|b|c', 'b')).toBe(true)
    expect(removalOnly('a', '')).toBe(true)
  })

  it('is false when rows move, appear or nothing changes', () => {
    expect(removalOnly('a|b|c', 'c|a')).toBe(false)
    expect(removalOnly('a|b', 'b|a')).toBe(false)
    expect(removalOnly('a|b', 'a|b|c')).toBe(false)
    expect(removalOnly('a|b|c', 'a|d')).toBe(false)
    expect(removalOnly('a|b', 'a|b')).toBe(false)
  })
})
