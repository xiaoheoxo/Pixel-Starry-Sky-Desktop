import { describe, expect, it } from 'vitest'
import { CURSOR_CHOICES, DEFAULT_CURSOR, cursorOptions } from './prefs'

describe('终端光标样式', () => {
  it('默认 2px 竖线，失焦变空心框', () => {
    expect(DEFAULT_CURSOR).toBe('bar')
    expect(cursorOptions('bar')).toEqual({ cursorStyle: 'bar', cursorWidth: 2, cursorInactiveStyle: 'outline' })
  })
  it('每个选项都对应 xterm 的设置', () => {
    expect(cursorOptions('thin')).toMatchObject({ cursorStyle: 'bar', cursorWidth: 1, cursorInactiveStyle: 'bar' })
    expect(cursorOptions('block')).toMatchObject({ cursorStyle: 'block', cursorInactiveStyle: 'outline' })
    expect(cursorOptions('underline')).toMatchObject({ cursorStyle: 'underline', cursorInactiveStyle: 'underline' })
    expect(CURSOR_CHOICES).toHaveLength(4)
  })
})
