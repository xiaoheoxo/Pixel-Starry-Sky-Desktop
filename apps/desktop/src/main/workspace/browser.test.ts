import { pathToFileURL } from 'node:url'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ BrowserWindow: {}, WebContentsView: class {}, dialog: {}, session: {}, shell: {} }))
vi.mock('../ipc/guard', () => ({ handle: vi.fn() }))

const { browserUrl, externalUrl, pageUrl, viewRect } = await import('./browser')

describe('能交给系统浏览器的地址', () => {
  it('http / https 和本机的 HTML 文件', () => {
    expect(externalUrl('https://example.com/a?b=1')).toBe('https://example.com/a?b=1')
    expect(externalUrl('http://127.0.0.1:5173/')).toBe('http://127.0.0.1:5173/')
    expect(externalUrl('file:///C:/proj/docs/mock.html')).toBe('file:///C:/proj/docs/mock.html')
    expect(externalUrl('file:///home/me/proj/index.htm#top')).toBe('file:///home/me/proj/index.htm#top')
  })

  it('带主机名的 file: 地址（网络共享）不放行', () => {
    expect(() => externalUrl('file://evil.example/share/x.html')).toThrow()
    expect(() => externalUrl('file://10.0.0.5/c$/x.html')).toThrow()
    expect(() => externalUrl('file:////evil.example/share/x.html')).toThrow()
    expect(() => externalUrl('file:\\\\evil.example\\share\\x.html')).toThrow()
  })

  it('别的本地文件、别的协议不放行', () => {
    expect(() => externalUrl('file:///C:/Windows/System32/calc.exe')).toThrow()
    expect(() => externalUrl('ms-msdt:/id')).toThrow()
    expect(() => externalUrl('javascript:alert(1)')).toThrow()
  })
})

describe('网页标签能打开的地址', () => {
  const root = join(process.cwd(), 'fixture-project')
  const inside = pathToFileURL(join(root, 'docs', 'mock.html')).href

  it('http / https 照旧，补全协议', () => {
    expect(pageUrl('example.com', root)).toBe('https://example.com/')
    expect(pageUrl('localhost:5173', null)).toBe('http://localhost:5173/')
  })

  it('本机项目目录里的 HTML 可以用 file:// 打开', () => {
    expect(pageUrl(inside, root)).toBe(inside)
    expect(pageUrl(inside + '#part', root)).toBe(inside + '#part')
  })

  it('项目外面的文件、远程机器（没有根目录）、根目录本身都不放行', () => {
    expect(() => pageUrl(pathToFileURL(join(root, '..', 'secret.html')).href, root)).toThrow()
    expect(() => pageUrl(inside, null)).toThrow()
    expect(() => pageUrl(pathToFileURL(root).href, root)).toThrow()
  })

  it('只输端口号：本机这个端口', () => {
    expect(browserUrl('5173')).toBe('http://localhost:5173/')
    expect(browserUrl(':8080')).toBe('http://localhost:8080/')
    expect(browserUrl('5173/settings?tab=1')).toBe('http://localhost:5173/settings?tab=1')
    expect(() => browserUrl('99999')).toThrow()
  })

  it('其余协议照旧拒绝', () => {
    for (const url of ['javascript:alert(1)', 'data:text/html,hi', 'ftp://example.com'])
      expect(() => pageUrl(url, root)).toThrow()
  })
})

describe('网页视图的区域', () => {
  const size = [1600, 1000]
  it('按缩放换成窗口像素', () => {
    expect(viewRect({ x: 800, y: 100, width: 400, height: 600 }, 1, size)).toEqual({
      x: 800,
      y: 100,
      width: 400,
      height: 600,
    })
    expect(viewRect({ x: 400, y: 60, width: 200.4, height: 300 }, 1.5, size)).toEqual({
      x: 600,
      y: 90,
      width: 301,
      height: 450,
    })
  })
  it('顶边被标题栏推下去多少，高度就少多少，底边不动', () => {
    expect(viewRect({ x: 800, y: 30, width: 400, height: 600 }, 1, size)).toEqual({
      x: 800,
      y: 40,
      width: 400,
      height: 590,
    })
  })
  it('超出窗口的部分截掉', () => {
    expect(viewRect({ x: 1400, y: 900, width: 400, height: 300 }, 1, size)).toEqual({
      x: 1400,
      y: 900,
      width: 200,
      height: 100,
    })
    expect(viewRect({ x: -10, y: 100, width: 100, height: 100 }, 1, size)).toEqual({
      x: 0,
      y: 100,
      width: 90,
      height: 100,
    })
  })
})
