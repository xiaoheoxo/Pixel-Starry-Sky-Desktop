// 右侧面板的自动宽度（docs/ui/workbench-ux-3.md §2.3）
import { describe, expect, it } from 'vitest'
import { panelMinWidth, preferredPanelWidth } from './panelWidth'

describe('右侧面板宽度', () => {
  const line = panelMinWidth('line', 321)
  const block = panelMinWidth('block', 321)

  it('自动宽度先给对话区留 680px，只有和工具共用一行的布局才需要更大的下限', () => {
    const sizes = [1100, 1280, 1440, 1600, 1920, 2560]
    expect(sizes.map(w => preferredPanelWidth(null, w, 290, line))).toEqual([360, 360, 470, 630, 720, 720])
    expect(sizes.map(w => preferredPanelWidth(null, w, 290, block))).toEqual([500, 500, 500, 630, 720, 720])
  })

  it('侧栏拖宽了，面板相应变窄', () => {
    expect(preferredPanelWidth(null, 1600, 400, block)).toBe(520)
  })

  it('旧的窄面板在独立布局中给自定义工具留位，换回线框仍能用原宽度', () => {
    const extra = panelMinWidth('block', 321 + 32)
    expect(preferredPanelWidth(376, 1600, 290, extra)).toBe(532)
    expect(preferredPanelWidth(376, 1600, 290, line)).toBe(376)
  })
})
