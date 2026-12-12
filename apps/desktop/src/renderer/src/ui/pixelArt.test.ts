import { describe, expect, it } from 'vitest'
import { pixelScale } from './pixelArt'

describe('pixelScale', () => {
  it('小图按整数倍放大到不超过 96', () => {
    expect(pixelScale(32, 32)).toBe(3)
    expect(pixelScale(16, 8)).toBe(6)
    expect(pixelScale(64, 20)).toBe(1)
    expect(pixelScale(32, 32, 104)).toBe(3)
  })
  it('大图、量不出尺寸的不处理', () => {
    expect(pixelScale(65, 10)).toBeNull()
    expect(pixelScale(0, 0)).toBeNull()
    expect(pixelScale(NaN, 4)).toBeNull()
  })
})
