// 回复里的 ```html 代码块（docs/ui/chat-images.md §3，样稿 chat-images-mockup.html）：默认在沙盒里画成预览，
// 和 ```svg 同一套工具（预览 / 源码、展开、复制）；回复还在输出时先显示源码
import { memo, useCallback, useContext, useEffect, useRef, useState } from 'react'
import { useI18n } from '@/i18n/I18nProvider'
import { tr } from '@/i18n/core'
import { CodeBlock } from '@/ui/code/CodeBlock'
import { DiagramTools, StreamingContext } from './MermaidBlock'
import { MarkdownImageContext, type MarkdownImageReader } from './MarkdownImage'
import { htmlPreviewDoc, localImageSources } from './htmlPreview'
import { linkPathText } from './pathLinks'

/** 预览默认最高、展开后最高（超出在框里滚） */
const PREVIEW_MAX = 320
const EXPANDED_MAX = 1200
/** 框里的页面被导航走（链接、meta refresh）后最多载回几次 */
const MAX_RELOADS = 3

async function readImages(code: string, read: MarkdownImageReader | null): Promise<Map<string, string>> {
  const images = new Map<string, string>()
  if (!read) return images
  await Promise.all(
    localImageSources(code).map(async src => {
      const path = linkPathText(src, false)
      const image = path ? await read(path).catch(() => null) : null
      if (image) images.set(src, image.src)
    }),
  )
  return images
}

/**
 * 沙盒预览：不给 allow-scripts（脚本、表单、弹窗、跳出顶层都不行）；allow-same-origin 只为量内容高度、
 * 看出页面被导航走了。底色白：页面没设背景时和浏览器里一样
 */
function HtmlFrame({ doc, expanded }: { doc: string; expanded: boolean }) {
  const frame = useRef<HTMLIFrameElement>(null)
  const [height, setHeight] = useState(120)
  const [reloads, setReloads] = useState(0)
  const measure = useCallback(() => {
    const el = frame.current
    const page = el?.contentDocument
    if (!el || !page || page.URL !== 'about:srcdoc') return false
    const h = Math.ceil(page.documentElement.getBoundingClientRect().height)
    if (h > 0) setHeight(h)
    return true
  }, [])
  useEffect(() => {
    const el = frame.current
    if (!el) return
    const observer = new ResizeObserver(() => measure())
    observer.observe(el)
    return () => observer.disconnect()
    // 载回后是新的 iframe，重新挂上
  }, [measure, reloads])
  const onLoad = () => {
    if (!measure() && reloads < MAX_RELOADS) setReloads(n => n + 1)
  }
  return (
    <div data-html-preview="">
      <iframe
        key={reloads}
        ref={frame}
        title={tr('html.previewTitle')}
        sandbox="allow-same-origin"
        referrerPolicy="no-referrer"
        srcDoc={doc}
        onLoad={onLoad}
        style={{ height: Math.min(height, expanded ? EXPANDED_MAX : PREVIEW_MAX) }}
        className="block w-full border-0 bg-white"
      />
      <div className="border-t border-line-subtle px-3 py-1 text-label text-fg-faint">{tr('html.sandboxNote')}</div>
    </div>
  )
}

export const HtmlBlock = memo(function HtmlBlock({ code }: { code: string }) {
  useI18n()
  const streaming = useContext(StreamingContext)
  const read = useContext(MarkdownImageContext)
  const [showSource, setShowSource] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [built, setBuilt] = useState<{ code: string; read: MarkdownImageReader | null; doc: string } | null>(null)
  useEffect(() => {
    if (streaming) return
    let active = true
    void readImages(code, read).then(images => {
      if (active) setBuilt({ code, read, doc: htmlPreviewDoc(code, images) })
    })
    return () => {
      active = false
    }
  }, [code, read, streaming])

  if (streaming) return <CodeBlock code={code} lang="html" />
  const doc = built?.code === code && built.read === read ? built.doc : null
  const preview = !!doc && !showSource
  const tools = (
    <DiagramTools
      enabled={!!doc}
      diagram={preview}
      onSource={setShowSource}
      onZoom={() => setExpanded(v => !v)}
      viewLabel={tr('html.preview')}
      zoomLabel={tr(expanded ? 'html.collapse' : 'html.expand')}
      zoomPressed={expanded}
    />
  )
  return (
    <CodeBlock
      code={code}
      lang="html"
      tools={tools}
      view={preview ? <HtmlFrame doc={doc} expanded={expanded} /> : undefined}
    />
  )
})
