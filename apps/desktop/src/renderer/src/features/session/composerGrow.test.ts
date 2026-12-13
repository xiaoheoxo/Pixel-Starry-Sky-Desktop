import { describe, expect, it } from 'vitest'
import { composerCollapsed } from './composerGrow'

const base = {
  minimal: false,
  focused: false,
  text: '',
  composerHeight: null,
  autoHeight: true,
  dragging: false,
  reading: false,
}

describe('输入框什么时候收成一行', () => {
  it('没点进去、没有字时收着', () => {
    expect(composerCollapsed(base)).toBe(true)
    expect(composerCollapsed({ ...base, text: '  \n ' })).toBe(true)
  })

  it('点进去、有字、拖过高度、拖文件、读附件、极简模式、关了自动高度都不收', () => {
    expect(composerCollapsed({ ...base, focused: true })).toBe(false)
    expect(composerCollapsed({ ...base, text: '改一下' })).toBe(false)
    expect(composerCollapsed({ ...base, composerHeight: 200 })).toBe(false)
    expect(composerCollapsed({ ...base, dragging: true })).toBe(false)
    expect(composerCollapsed({ ...base, reading: true })).toBe(false)
    expect(composerCollapsed({ ...base, minimal: true })).toBe(false)
    expect(composerCollapsed({ ...base, autoHeight: false })).toBe(false)
  })
})
