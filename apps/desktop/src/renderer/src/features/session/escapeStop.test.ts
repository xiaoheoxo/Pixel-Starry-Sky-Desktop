import { describe, expect, it } from 'vitest'
import { enterKind, escapeStops } from './escapeStop'

describe('enterKind', () => {
  const enter = { key: 'Enter', shiftKey: false, ctrlKey: false, metaKey: false, isComposing: false }
  it('运行中 Enter 排队，Ctrl / ⌘+Enter 插队；空闲时都是发送', () => {
    expect(enterKind(enter, true)).toBe('send')
    expect(enterKind({ ...enter, ctrlKey: true }, true)).toBe('jump')
    expect(enterKind({ ...enter, metaKey: true }, true)).toBe('jump')
    expect(enterKind({ ...enter, ctrlKey: true }, false)).toBe('send')
  })
  it('Shift+Enter、输入法选字、别的键不发', () => {
    expect(enterKind({ ...enter, shiftKey: true, ctrlKey: true }, true)).toBeNull()
    expect(enterKind({ ...enter, isComposing: true }, true)).toBeNull()
    expect(enterKind({ ...enter, keyCode: 229 }, true)).toBeNull()
    expect(enterKind({ ...enter, repeat: true }, true)).toBeNull()
    expect(enterKind({ ...enter, key: 'a', ctrlKey: true }, true)).toBeNull()
  })
})

const esc = { key: 'Escape', isComposing: false, defaultPrevented: false }

describe('escapeStops', () => {
  it('回复进行中按 Esc 停止', () => {
    expect(escapeStops(esc, true)).toBe(true)
  })
  it('没有在回复时不停', () => {
    expect(escapeStops(esc, false)).toBe(false)
  })
  it('输入法选字中不停', () => {
    expect(escapeStops({ ...esc, isComposing: true }, true)).toBe(false)
    expect(escapeStops({ ...esc, keyCode: 229 }, true)).toBe(false)
  })
  it('已经被别处处理（例如关闭智能体活动面板）时不停', () => {
    expect(escapeStops({ ...esc, defaultPrevented: true }, true)).toBe(false)
  })
  it('别的键不停', () => {
    expect(escapeStops({ ...esc, key: 'Enter' }, true)).toBe(false)
  })
})
