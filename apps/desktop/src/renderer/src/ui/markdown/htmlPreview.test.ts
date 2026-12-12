import { describe, expect, it } from 'vitest'
import { HTML_PREVIEW_CSP, htmlPreviewDoc, localImageSources } from './htmlPreview'

describe('```html 预览文档', () => {
  const code = `<div><img alt="a.png" src="assets/a.png"><img src='C:/x/b.png' width=32>
<img src=c.png><img src="https://example.com/d.png"><img src="data:image/png;base64,AA"><img src="assets/a.png"></div>`

  it('只收本地图片，去重', () => {
    expect(localImageSources(code)).toEqual(['assets/a.png', 'C:/x/b.png', 'c.png'])
  })

  it('最前面是 doctype 和不联网的 CSP，链接开新窗口', () => {
    const doc = htmlPreviewDoc('<p>hi</p>', new Map())
    expect(doc.startsWith('<!doctype html>')).toBe(true)
    expect(doc).toContain(`content="${HTML_PREVIEW_CSP}"`)
    expect(HTML_PREVIEW_CSP).toContain("default-src 'none'")
    expect(HTML_PREVIEW_CSP).not.toMatch(/script-src|http/)
    expect(doc).toContain('<base target="_blank">')
    expect(doc.endsWith('<p>hi</p>')).toBe(true)
  })

  it('读到的本地图片换成 data URL，alt 和别的地址不动', () => {
    const doc = htmlPreviewDoc(
      code,
      new Map([
        ['assets/a.png', 'data:image/png;base64,QQ'],
        ['c.png', 'data:image/png;base64,Qw'],
      ]),
    )
    expect(doc).toContain('<img alt="a.png" src="data:image/png;base64,QQ">')
    expect(doc).toContain('<img src=data:image/png;base64,Qw>')
    expect(doc).toContain(`<img src='C:/x/b.png' width=32>`)
    expect(doc).toContain('src="https://example.com/d.png"')
    expect(doc.match(/base64,QQ/g)).toHaveLength(2)
  })

  it('去掉 meta refresh，链接原样（页内锚点由 HtmlBlock 接住）', () => {
    const doc = htmlPreviewDoc(
      `<META http-equiv="Refresh" content="0;url=https://x.test"><meta http-equiv=refresh content=1>
<a href="#fish">鱼</a><a class="n" href='#'>顶</a><a href="https://x.test">外</a><a target="_top" href="#a">a</a>`,
      new Map(),
    )
    expect(doc).not.toMatch(/refresh/i)
    expect(doc).toContain('<a href="#fish">')
    expect(doc).toContain('<a href="https://x.test">')
    expect(doc).toContain('<a target="_top" href="#a">')
  })
})
