import { describe, expect, it } from 'vitest'
import { fromTextInput, typedSearchChar } from './treeSearchKeys'

const key = (
  k: string,
  mods: Partial<{ ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean; isComposing: boolean }> = {},
) => ({
  key: k,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  ...mods,
})

describe('文件树打字就搜', () => {
  it('字母、数字、标点、中文当作搜索的第一个字', () => {
    expect(typedSearchChar(key('c'))).toBe('c')
    expect(typedSearchChar(key('C', { shiftKey: true }))).toBe('C')
    expect(typedSearchChar(key('.'))).toBe('.')
    expect(typedSearchChar(key('文'))).toBe('文')
  })

  it('空格、回车、方向键、快捷键、组字中不接管', () => {
    for (const k of [' ', 'Enter', 'ArrowDown', 'Escape', 'F2', 'Delete']) expect(typedSearchChar(key(k))).toBeNull()
    expect(typedSearchChar(key('c', { ctrlKey: true }))).toBeNull()
    expect(typedSearchChar(key('c', { metaKey: true }))).toBeNull()
    expect(typedSearchChar(key('c', { altKey: true }))).toBeNull()
    expect(typedSearchChar(key('c', { isComposing: true }))).toBeNull()
  })

  it('输入框里的按键不接管', () => {
    expect(fromTextInput({ tagName: 'INPUT' } as unknown as EventTarget)).toBe(true)
    expect(fromTextInput({ tagName: 'TEXTAREA' } as unknown as EventTarget)).toBe(true)
    expect(fromTextInput({ tagName: 'DIV', isContentEditable: true } as unknown as EventTarget)).toBe(true)
    expect(fromTextInput({ tagName: 'BUTTON', isContentEditable: false } as unknown as EventTarget)).toBe(false)
    expect(fromTextInput(null)).toBe(false)
  })
})
