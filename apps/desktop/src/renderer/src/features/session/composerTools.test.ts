import { describe, expect, it } from 'vitest'
import { COMPOSER_TOOLS, composerRows, parseComposerTools, placeComposerTool } from './composerTools'

describe('输入框上方按钮的先后和显示', () => {
  it('读保存的值：不认识的丢掉、缺的补在后面；子智能体不进 hidden', () => {
    expect(parseComposerTools(null)).toEqual({ order: [...COMPOSER_TOOLS], hidden: [] })
    expect(parseComposerTools({ order: ['side', 'nope', 'side'], hidden: ['usage', 'subagent', 1] })).toEqual({
      order: ['side', 'subagent', 'usage', 'checkpoint', 'viewMode'],
      hidden: ['usage'],
    })
  })

  it('分两排：子智能体看开关，其余看 hidden', () => {
    const prefs = parseComposerTools({ hidden: ['checkpoint'] })
    expect(composerRows(prefs, false)).toEqual({
      shown: ['usage', 'viewMode', 'side'],
      hidden: ['subagent', 'checkpoint'],
    })
  })

  it('移动：排内调顺序、藏起来、从藏起来的放回指定位置', () => {
    let prefs = parseComposerTools(null)
    prefs = placeComposerTool(prefs, true, 'side', 'shown', 0)
    expect(composerRows(prefs, true).shown).toEqual(['side', 'subagent', 'usage', 'checkpoint', 'viewMode'])
    prefs = placeComposerTool(prefs, true, 'usage', 'hidden', 0)
    expect(composerRows(prefs, true)).toEqual({
      shown: ['side', 'subagent', 'checkpoint', 'viewMode'],
      hidden: ['usage'],
    })
    prefs = placeComposerTool(prefs, true, 'usage', 'shown', 1)
    expect(composerRows(prefs, true).shown).toEqual(['side', 'usage', 'subagent', 'checkpoint', 'viewMode'])
    // 子智能体藏起来由开关管，hidden 里不记
    expect(placeComposerTool(prefs, true, 'subagent', 'hidden', 0).hidden).toEqual([])
  })
})
