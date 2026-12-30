import { describe, expect, it } from 'vitest'
import { placeHeatmapTip } from './UsageHeatmap'

const cell = (left: number, top: number) => ({ left, top, right: left + 13, bottom: top + 13 })
const size = { width: 172, height: 146 }
const viewport = { width: 600, height: 480 }

describe('每日用量悬浮窗', () => {
  it('首行详情可以越过卡片上沿，靠近窗口顶部时翻到日期格下方', () => {
    const above = placeHeatmapTip(cell(290, 308), size, viewport)
    expect(above).toMatchObject({ side: 'top', top: 156 })
    expect(placeHeatmapTip(cell(290, 72), size, viewport)).toMatchObject({ side: 'bottom', top: 91 })
  })

  it('首尾两列留出边距，能放进设置弹窗时优先在弹窗内显示', () => {
    expect(placeHeatmapTip(cell(0, 450), size, viewport).left).toBe(8)
    expect(placeHeatmapTip(cell(587, 450), size, viewport).left + size.width).toBe(592)
    const dialog = { left: 80, right: 520, top: 120, bottom: 460 }
    expect(placeHeatmapTip(cell(82, 200), size, viewport, dialog)).toMatchObject({ side: 'bottom', left: 88 })
  })

  it('上下面积都不足时整块显示在侧面，极窄窗口也不会越过左右边界', () => {
    const small = { width: 600, height: 240 }
    const p = placeHeatmapTip(cell(450, 110), size, small)
    expect(p).toMatchObject({ side: 'left', left: 272, top: 86 })
    const narrow = placeHeatmapTip(cell(144, 110), size, { width: 300, height: 240 })
    expect(narrow.left).toBeGreaterThanOrEqual(8)
    expect(narrow.left + size.width).toBeLessThanOrEqual(292)
  })
})
