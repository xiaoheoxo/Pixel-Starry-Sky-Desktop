import type { Terminal } from '@xterm/xterm'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { DEFAULT_PRIVACY, isHidden, levelHide, privateRanges } from '../../../../shared/privacy'
import { tuiFrame, tuiPrivacyMode } from './tuiPrivacy'

const on = { ...DEFAULT_PRIVACY, on: true }
let Xterm: typeof Terminal
let term: Terminal
beforeAll(async () => {
  const g = globalThis as Record<string, unknown>
  g.self ??= globalThis
  g.window ??= globalThis
  Xterm = (await import('@xterm/xterm')).Terminal
})
afterEach(() => term?.dispose())

function open(cols = 80, rows = 10) {
  term = new Xterm({ cols, rows, allowProposedApi: true })
}
const write = (value: string) => new Promise<void>(resolve => term.write(value, resolve))
// 无 DOM 的 xterm 没有 viewport 组件，用实际缓冲区配不同的可见起点。
const frame = (viewportY = term.buffer.active.viewportY) =>
  tuiFrame(
    {
      viewportY,
      getLine: row => term.buffer.active.getLine(row),
    },
    term.rows,
    text => privateRanges(on, text),
  )
function shown(viewportY?: number) {
  const result = frame(viewportY)
  if (typeof result === 'string') throw new Error(result)
  return {
    count: result.count,
    text: result.rows
      .map(({ text, ranges, file }) => {
        if (file) return file === 'start' ? '[hidden]' : ''
        for (const { start, end, to } of ranges.reverse()) text = text.slice(0, start) + to + text.slice(end)
        return text
      })
      .join('')
      .trimEnd(),
  }
}

describe('直播时的会话终端', () => {
  it('仅标准档的本机会话打码，普通终端的放行不改变会话保护', () => {
    const allow = { ...on, allow: { ...on.allow, terminal: true } }
    expect(tuiPrivacyMode(DEFAULT_PRIVACY, false)).toBe('open')
    expect(tuiPrivacyMode(on, false)).toBe('masked')
    expect(tuiPrivacyMode(on, true)).toBe('covered')
    expect(isHidden(allow, 'terminal')).toBe(false)
    expect(tuiPrivacyMode(allow, false)).toBe('masked')
    expect(tuiPrivacyMode({ ...allow, hide: levelHide('strict') }, false)).toBe('covered')
    expect(tuiPrivacyMode({ ...on, hide: { ...on.hide, host: false } }, false)).toBe('covered')
    expect(tuiPrivacyMode({ ...on, hide: { ...on.hide, terminal: false } }, false)).toBe('open')
  })
  it('保留命令和结果，目录、地址、账号和密钥按值打码，缓冲区未被修改', async () => {
    open()
    await write(
      '● Bash(pnpm run check:staging)\r\nC:\\Users\\demo\\PixelSky\r\nHOST 192.0.2.42:443\r\nACCOUNT demo@example.com\r\nAPI_KEY   DEMO_ONLY\r\n200 OK',
    )
    expect(shown()).toEqual({
      count: 4,
      text: '● Bash(pnpm run check:staging)~\\PixelSkyHOST ••••:443ACCOUNT ••••API_KEY   ••••200 OK',
    })
    expect(term.buffer.active.getLine(4)?.translateToString(true)).toContain('DEMO_ONLY')
  })
  it('ANSI 换色、分批写入、光标回写与调整列宽', async () => {
    open(16)
    await write('密钥 API_KEY=\x1b[31ma')
    expect(shown().text).toBe('密钥 API_KEY=••••')
    await write('bcd\x1b[0mefghij1234567')
    expect(shown()).toEqual({ count: 1, text: '密钥 API_KEY=••••' })
    term.resize(10, 10)
    expect(shown().text).not.toContain('efghij')
    await write('\x1b[2J\x1b[Hsk-ab')
    expect(shown().text).toBe('••••')
    await write('\r\x1b[2KReady')
    expect(shown()).toEqual({ count: 0, text: 'Ready' })
  })
  it('屏幕只剩软折行的后半段时仍能认到开头，滚回上面仍保护最后一行', async () => {
    open(12, 3)
    await write('API_KEY=abcdefghijklmnopqrstuvwxyz0123456\r\nok\r\nend')
    expect(shown()).toEqual({ count: 1, text: '••••okend' })
    expect(shown(0)).toEqual({ count: 1, text: 'API_KEY=••••' })
  })
  it('读取敏感文件后隐藏整段未知字段，开头滚出视口时也不露出，下一条工具恢复', async () => {
    open(68, 4)
    await write(
      '● Read(config/.env.local)\r\n  ⎿  INTERNAL=arbitrary\r\n  MULTI=opaque\r\n  other private data\r\n● Bash(pnpm test)\r\nPASS',
    )
    expect(shown()).toEqual({ count: 1, text: '[hidden]● Bash(pnpm test)PASS' })
    expect(shown(0)).toEqual({ count: 1, text: '● Read(config/.env.local)[hidden]' })
  })
  it('登录提示和二维码图形直接遮挡，清屏后恢复', async () => {
    open()
    await write('Scan the QR code to sign in')
    expect(frame()).toBe('code')
    await write('\x1b[2J\x1b[H▄▄  █▀▄█ ▀█▄▀██')
    expect(frame()).toBe('code')
    await write('\x1b[2J\x1b[H● Done')
    expect(shown()).toEqual({ count: 0, text: '● Done' })
  })
  it('历史截断了逻辑行的开头时不显示余下片段', async () => {
    open(12, 2)
    term.options.scrollback = 0
    await write('API_KEY=abcdefghijklmnopqrstuvwxyz123456789')
    expect(frame()).toBe('unsafe')
  })
  it('纯色进度条保留，ANSI 交替底色画的二维码遮住', async () => {
    open()
    await write('context ███████████ 65%')
    expect(shown().text).toContain('65%')
    await write('\r\n' + '\x1b[47m  \x1b[40m  '.repeat(8))
    expect(frame()).toBe('code')
  })
  it('邮箱未写完、短命令行参数和配对码也要打码', async () => {
    open()
    await write('login --token xy\r\n配对码：123456\r\ndemo@ex')
    expect(shown()).toEqual({ count: 3, text: 'login --token ••••配对码：••••••••' })
  })
})
