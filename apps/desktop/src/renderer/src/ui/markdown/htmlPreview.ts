// 回复里 ```html 代码块的预览文档（docs/ui/chat-images.md §3）：放进不带 allow-scripts 的 sandbox iframe。
// 最前面加 CSP 不联网（外链图片、样式表、字体都不加载），链接默认开新窗口（没有弹窗权限，点了不动）；
// <img src> 里的项目文件先经会话读成 data URL 替换进去；去掉 meta refresh（会把框里导航到别的页面）。
// 页内锚点（href="#…"）由 HtmlBlock 在外面接住滚过去（srcdoc 的 # 按应用自己的地址算，点了会整页跳走）
import { linkPathText } from './pathLinks'

export const HTML_PREVIEW_CSP =
  "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; media-src data:"

/** 一个代码块里最多换这么多张本地图片 */
export const HTML_PREVIEW_MAX_IMAGES = 50

const HEAD = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${HTML_PREVIEW_CSP}"><base target="_blank">`

/** <img … src="…">：src 的值在匹配的最后（引号里，或不带引号到空白 / > 为止） */
const IMG_SRC = /<img\b[^>]*?\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi

/** <meta http-equiv="refresh" …>：自己跳到别的地址 */
const META_REFRESH = /<meta\b[^>]*\shttp-equiv\s*=\s*["']?refresh\b[^>]*>/gi

/** 代码里 <img> 引用的本地文件（去重；http、data: 等不算） */
export function localImageSources(code: string): string[] {
  const found = new Set<string>()
  for (const m of code.matchAll(IMG_SRC)) {
    const src = (m[1] ?? m[2] ?? m[3] ?? '').trim()
    if (src && linkPathText(src, false)) found.add(src)
    if (found.size >= HTML_PREVIEW_MAX_IMAGES) break
  }
  return [...found]
}

/** 拼出给 iframe srcdoc 的文档：images 是「src 原文 → data URL」 */
export function htmlPreviewDoc(code: string, images: ReadonlyMap<string, string>): string {
  const safe = code.replace(META_REFRESH, '')
  const body = images.size
    ? safe.replace(IMG_SRC, (match, d?: string, s?: string, u?: string) => {
        const src = (d ?? s ?? u ?? '').trim()
        const url = images.get(src)
        if (!url) return match
        const at = match.lastIndexOf(src)
        return match.slice(0, at) + url + match.slice(at + src.length)
      })
    : safe
  return HEAD + body
}
