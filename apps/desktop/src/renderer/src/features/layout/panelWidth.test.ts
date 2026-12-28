// 右侧面板的自动宽度（docs/ui/workbench-ux-3.md §2.3）
import { describe, expect, it } from 'vitest'
import { narrowPanelTabs, panelWidthLimits, preferredPanelWidth } from './panelWidth'

describe('右侧面板宽度', () => {
  const line = panelWidthLimits('line', 321)
  const block = panelWidthLimits('block', 321)

  it('自动宽度先给对话区留 680px，只有和工具共用一行的布局才需要更大的下限', () => {
    const sizes = [1100, 1280, 1440, 1600, 1920, 2560]
    expect(sizes.map(w => preferredPanelWidth(null, w, 290, line))).toEqual([360, 360, 470, 630, 720, 720])
    expect(sizes.map(w => preferredPanelWidth(null, w, 290, block))).toEqual([500, 500, 500, 630, 720, 720])
  })

  it('侧栏拖宽了，面板相应变窄', () => {
    expect(preferredPanelWidth(null, 1600, 400, block)).toBe(520)
  })

  it('独立布局的默认宽度不限制手动拖窄，旧的窄面板仍能恢复', () => {
    expect(preferredPanelWidth(null, 1262, 290, block)).toBe(500)
    expect(preferredPanelWidth(376, 1262, 290, block)).toBe(376)
    expect(preferredPanelWidth(320, 1262, 290, block)).toBe(360)
    expect(preferredPanelWidth(376, 1600, 290, line)).toBe(376)
  })

  it('自定义顶栏变宽时只为菜单保留必要空间，自动宽度仍放得下整组按钮', () => {
    const extra = panelWidthLimits('block', 321 + 32)
    expect(preferredPanelWidth(376, 1262, 290, extra)).toBe(389)
    expect(preferredPanelWidth(null, 1262, 290, extra)).toBe(532)
  })

  it('标签区逐步收起按钮，空启动页只要能放下两个按钮就不收起', () => {
    expect([171, 170, 131, 130, 99, 98, 31].map(w => narrowPanelTabs(w, true))).toEqual([
      null,
      'picker-add',
      'picker-add',
      'picker-only',
      'picker-only',
      'menu',
      'menu',
    ])
    expect(narrowPanelTabs(80, false)).toBeNull()
    expect(narrowPanelTabs(79, false)).toBe('menu')
  })
})
