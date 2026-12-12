import { describe, expect, it } from 'vitest'
import { fontSize, lineWidth, mosaicBlock, pixelate, tooSmall } from './annotate'

describe('截图标注', () => {
  it('线宽随图片大小和粗细档位变化，至少 2px', () => {
    expect(lineWidth(400, 300, 'small')).toBe(2)
    expect(lineWidth(400, 300, 'large')).toBe(6)
    expect(lineWidth(2560, 1440, 'medium')).toBe(Math.round(1440 / 320) * 2)
    expect(fontSize(400, 300, 'small')).toBe(20)
  })

  it('误点出来的极小框和箭头不算，文字不受影响', () => {
    expect(tooSmall({ kind: 'box', x1: 1, y1: 1, x2: 2, y2: 3, color: 'red', size: 'small' })).toBe(true)
    expect(tooSmall({ kind: 'arrow', x1: 0, y1: 0, x2: 30, y2: 0, color: 'red', size: 'small' })).toBe(false)
    expect(tooSmall({ kind: 'text', x: 0, y: 0, text: 'a', color: 'red', size: 'small' })).toBe(false)
  })

  it('马赛克：块内换成平均色，原像素不留；块大小跟粗细，最小 8px', () => {
    // 3×2 的图，块边长 2：左边 2×2 一块，右边 1×2 一块
    const px = (v: number): number[] => [v, v, v, 255]
    const data = new Uint8ClampedArray([...px(0), ...px(100), ...px(60), ...px(200), ...px(100), ...px(160)])
    pixelate(data, 3, 2, 2)
    expect([...data.slice(0, 4)]).toEqual([100, 100, 100, 255])
    expect([...data.slice(4, 8)]).toEqual([100, 100, 100, 255])
    expect([...data.slice(12, 16)]).toEqual([100, 100, 100, 255])
    expect([...data.slice(8, 12)]).toEqual([110, 110, 110, 255])
    expect([...data.slice(20, 24)]).toEqual([110, 110, 110, 255])
    expect(mosaicBlock(400, 300, 'small')).toBe(8)
    expect(mosaicBlock(2560, 1440, 'large')).toBe(Math.round(1440 / 320) * 3 * 4)
  })
})
