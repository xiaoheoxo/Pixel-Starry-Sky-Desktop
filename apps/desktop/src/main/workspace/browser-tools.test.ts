import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  ZOOM_SITES_MAX,
  isZoomMove,
  nextZoom,
  opensInside,
  pageDirIn,
  projectPathOf,
  rememberZoom,
  reloadsFor,
  reloadsPage,
  zoomSiteOf,
} from './browser-tools'

describe('缩放档位', () => {
  it('按档位放大、缩小、还原', () => {
    expect(nextZoom(1, 'in')).toBe(1.1)
    expect(nextZoom(1, 'out')).toBe(0.9)
    expect(nextZoom(1.5, 'reset')).toBe(1)
  })
  it('到头了停在最大 / 最小', () => {
    expect(nextZoom(5, 'in')).toBe(5)
    expect(nextZoom(0.25, 'out')).toBe(0.25)
  })
  it('不在档位上（别处改过）时就近往上 / 往下', () => {
    expect(nextZoom(1.05, 'in')).toBe(1.1)
    expect(nextZoom(1.05, 'out')).toBe(1)
    // 浮点误差不算不在档位上
    expect(nextZoom(1.1000001, 'in')).toBe(1.25)
  })
  it('只认三种动作', () => {
    expect(isZoomMove('in')).toBe(true)
    expect(isZoomMove('bigger')).toBe(false)
    expect(isZoomMove(undefined)).toBe(false)
  })
})

describe('按网站记住缩放', () => {
  it('网站是主机名（不分端口），项目里的本地文件算一个，别的不记', () => {
    expect(zoomSiteOf('http://localhost:5173/a')).toBe('localhost')
    expect(zoomSiteOf('https://example.com:8443/')).toBe('example.com')
    // 本地文件以前没有主机名，缩放生效但界面显示 100%、记不住
    expect(zoomSiteOf('file:///D:/proj/index.html')).toBe('file:')
    expect(zoomSiteOf('about:blank')).toBeNull()
    expect(zoomSiteOf('not a url')).toBeNull()
  })
  it('100% 不记，改回 100% 时删掉', () => {
    expect(rememberZoom(undefined, 'a.com', 1)).toEqual({})
    expect(rememberZoom({ 'a.com': 1.25 }, 'a.com', 1)).toEqual({})
    expect(rememberZoom({ 'a.com': 1.25 }, 'b.com', 0.9)).toEqual({ 'a.com': 1.25, 'b.com': 0.9 })
  })
  it('超过上限丢最早改的', () => {
    let map: Record<string, number> = {}
    for (let i = 0; i <= ZOOM_SITES_MAX; i++) map = rememberZoom(map, `s${i}`, 1.25)
    expect(Object.keys(map)).toHaveLength(ZOOM_SITES_MAX)
    expect(map.s0).toBeUndefined()
    // 再改一次 s1：挪到最新，下次丢的是 s2
    map = rememberZoom(map, 's1', 1.5)
    map = rememberZoom(map, 'new', 1.5)
    expect(map.s1).toBe(1.5)
    expect(map.s2).toBeUndefined()
  })
})

describe('新窗口链接在哪开（docs/ui/browser-v2.md §3.3）', () => {
  it('本机地址、和打开它的网页同一个主机：内置浏览器；外部网站、别的协议：不', () => {
    expect(opensInside('http://localhost:3000/x', 'https://example.com/')).toBe(true)
    expect(opensInside('http://127.0.0.1:8080/', 'http://localhost:5173/')).toBe(true)
    expect(opensInside('http://[::1]:8080/', 'http://localhost:5173/')).toBe(true)
    expect(opensInside('https://app.example.com/b', 'https://app.example.com/a')).toBe(true)
    expect(opensInside('https://github.com/', 'http://localhost:5173/')).toBe(false)
    expect(opensInside('https://other.example.com/', 'https://app.example.com/')).toBe(false)
    expect(opensInside('mailto:a@b.c', 'http://localhost:5173/')).toBe(false)
    expect(opensInside('not a url', 'http://localhost:5173/')).toBe(false)
  })
})

describe('本地文件自动刷新看哪些文件', () => {
  it('网页相关文件刷新；node_modules、.git、日志不刷新', () => {
    expect(reloadsPage('index.html')).toBe(true)
    expect(reloadsPage('src/app.MJS')).toBe(true)
    expect(reloadsPage('assets/logo.svg')).toBe(true)
    expect(reloadsPage('node_modules/x/index.js')).toBe(false)
    expect(reloadsPage('.git/index')).toBe(false)
    expect(reloadsPage('logs/server.log')).toBe(false)
    expect(reloadsPage('data.sqlite')).toBe(false)
  })
})

describe('本地文件自动刷新只看网页所在目录', () => {
  const root = process.platform === 'win32' ? 'D:\\proj' : '/proj'
  const url = (rel: string): string => pathToFileURL(join(root, rel)).href

  it('网页相对项目的目录；在根上是空串，不在项目里、不是本地文件是 null', () => {
    expect(pageDirIn(root, url('docs/ui/a.html'))).toBe('docs/ui')
    expect(pageDirIn(root, url('index.html'))).toBe('')
    expect(pageDirIn(root, pathToFileURL(join(root, '..', 'other', 'a.html')).href)).toBeNull()
    expect(pageDirIn(root, 'http://localhost:5173/')).toBeNull()
    expect(pageDirIn(root, url('..assets/a.html'))).toBe('..assets')
  })

  it('网页读过的文件换成项目里的路径：去掉 ? 和 #，项目外、不是本地文件的不要', () => {
    expect(projectPathOf(root, url('src/game.js') + '?v=2#x')).toBe('src/game.js')
    expect(projectPathOf(root, url('index.html'))).toBe('index.html')
    expect(projectPathOf(root, pathToFileURL(join(root, '..', 'x.js')).href)).toBeNull()
    expect(projectPathOf(root, 'http://localhost/a.js')).toBeNull()
  })

  it('只有网页目录（含子目录）里的网页相关文件才刷新（原来项目里任何 .json 变了都刷新）', () => {
    expect(reloadsFor('docs/ui/a.html', 'docs/ui')).toBe(true)
    expect(reloadsFor('docs/ui/img/x.png', 'docs/ui')).toBe(true)
    expect(reloadsFor('scratch/tmp-1/devices.json', 'docs/ui')).toBe(false)
    expect(reloadsFor('docs/ui-old/a.css', 'docs/ui')).toBe(false)
    expect(reloadsFor('docs/ui/notes.log', 'docs/ui')).toBe(false)
    // 网页在项目根上：整个项目都算
    expect(reloadsFor('src/app.js', '')).toBe(true)
  })
})
