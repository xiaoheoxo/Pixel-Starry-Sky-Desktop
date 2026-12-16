import { describe, expect, it } from 'vitest'
import { chatFileTarget, parseChatFileOpen, systemOpenKind } from './systemOpen'

describe('systemOpenKind', () => {
  it('认白名单里的视频、文档、压缩包、图片，大小写都行', () => {
    expect(systemOpenKind('out/合集.MP4')).toBe('media')
    expect(systemOpenKind('C:\\work\\Feixue_Rime.zip')).toBe('archive')
    expect(systemOpenKind('docs/手册.pdf')).toBe('document')
    expect(systemOpenKind('a/b.png')).toBe('image')
  })

  it('能直接运行的、代码、没扩展名的不放行', () => {
    for (const path of [
      'setup.exe',
      'run.bat',
      'x.cmd',
      'a.ps1',
      'm.js',
      'mix.py',
      'b.vbs',
      'c.msi',
      'd.lnk',
      'e.html',
      'Makefile',
      '.zip',
      'evil.mp4.exe',
    ])
      expect(systemOpenKind(path)).toBeNull()
  })
})

describe('chatFileTarget', () => {
  it('按类型：媒体、文档、压缩包交给电脑，图片和代码在侧栏', () => {
    expect(chatFileTarget('type', '合集.mp4', false)).toBe('default')
    expect(chatFileTarget('type', 'a.zip', false)).toBe('default')
    expect(chatFileTarget('type', 'a.png', false)).toBe('panel')
    expect(chatFileTarget('type', 'mix.py', false)).toBe('panel')
  })

  it('电脑上的程序：白名单交给系统，代码用外部编辑器', () => {
    expect(chatFileTarget('system', 'a.png', false)).toBe('default')
    expect(chatFileTarget('system', 'mix.py', false)).toBe('editor')
    expect(chatFileTarget('system', 'setup.exe', false)).toBe('editor')
  })

  it('侧栏打开、远端机器上的文件：都在侧栏', () => {
    expect(chatFileTarget('panel', '合集.mp4', false)).toBe('panel')
    expect(chatFileTarget('system', '合集.mp4', true)).toBe('panel')
    expect(chatFileTarget('type', '合集.mp4', true)).toBe('panel')
  })

  it('设置读不懂时按类型', () => {
    expect(parseChatFileOpen('panel')).toBe('panel')
    expect(parseChatFileOpen(null)).toBe('type')
    expect(parseChatFileOpen('x')).toBe('type')
  })
})
