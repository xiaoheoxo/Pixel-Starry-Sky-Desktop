// 代码页里打开的 PDF（docs/orca-learn.md ⑩）：pdf.js 一页一张画布，滚到才画；底栏缩放、页数、发给 AI。
// 用外部程序打开走工具栏原有的「打开方式」按钮
import { useEffect, useRef, useState, type RefObject } from 'react'
import { Minus, Plus, Send } from 'lucide-react'
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist'
import { MAX_FILE_COUNT } from '@pixelsky/protocol'
import { useI18n } from '@/i18n/I18nProvider'
import { tr } from '@/i18n/core'
import { cn, Spinner, useToast } from '@/ui'
import { sizeText } from '@/ui/ImageViewer'
import { loadPdfjs, PDF_OPTIONS, readPdf } from '@/features/session/attachments/extract/pdf'
import { updateFiles } from '@/features/session/attachments/drafts'
import { composerTarget, focusComposer } from '@/features/session/composerTarget'

const STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3]
/** 页和页之间、页和边的空隙（px） */
const GAP = 16

const decode = (base64: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(base64), ch => ch.charCodeAt(0))

export function PdfPreview({ data, name, bytes }: { data: string; name: string; bytes: number }) {
  useI18n()
  const toast = useToast()
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null)
  const [failed, setFailed] = useState(false)
  const [zoom, setZoom] = useState<number | 'fit'>('fit')
  const [width, setWidth] = useState(0)
  const [baseWidth, setBaseWidth] = useState(0)
  const [sending, setSending] = useState(false)
  const scroller = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let task: { destroy(): Promise<void> } | null = null
    let gone = false
    setDoc(null)
    setFailed(false)
    void loadPdfjs()
      .then(lib => {
        if (gone) return
        const t = lib.getDocument({ data: decode(data), ...PDF_OPTIONS })
        task = t
        return t.promise.then(async d => {
          const first = await d.getPage(1)
          if (gone) return
          setBaseWidth(first.getViewport({ scale: 1 }).width)
          setDoc(d)
        })
      })
      .catch(() => !gone && setFailed(true))
    return () => {
      gone = true
      void task?.destroy()
    }
  }, [data])

  useEffect(() => {
    const el = scroller.current
    if (!el) return
    const observer = new ResizeObserver(() => setWidth(el.clientWidth))
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const fitScale = width && baseWidth ? Math.max(0.25, (width - GAP * 2) / baseWidth) : 1
  const scale = zoom === 'fit' ? fitScale : zoom
  const step = (dir: 1 | -1) => {
    const next = dir > 0 ? STEPS.find(s => s > scale + 0.001) : [...STEPS].reverse().find(s => s < scale - 0.001)
    if (next) setZoom(next)
  }
  const send = async () => {
    const target = composerTarget()
    if (!target) return toast(tr('editor.quote.noSession'))
    setSending(true)
    try {
      const file = await readPdf(new File([decode(data)], name, { type: 'application/pdf' }))
      let full = false
      await updateFiles(target.key, list => {
        full = list.length >= MAX_FILE_COUNT
        return full ? list : [...list, file]
      })
      if (full) return toast(tr('composer.file.tooMany'))
      focusComposer(target.key)
      toast(tr('pdfView.sent', { name }))
    } catch (e) {
      toast((e as Error).message)
    } finally {
      setSending(false)
    }
  }
  const tool =
    'inline-flex h-6 min-w-6 shrink-0 items-center justify-center gap-1 rounded-md px-1.5 text-label text-fg-secondary hover:bg-hover hover:text-fg disabled:opacity-40'

  return (
    <div data-pdf-preview="" className="flex min-h-0 flex-1 flex-col">
      <div ref={scroller} className="min-h-0 flex-1 overflow-auto bg-subtle">
        {failed ? (
          <p className="p-6 text-center text-ui text-fg-muted">{tr('pdfView.failed')}</p>
        ) : !doc ? (
          <div className="flex h-full items-center justify-center gap-2 text-meta text-fg-muted">
            <Spinner size={14} />
            {tr('pdfView.loading')}
          </div>
        ) : (
          <div className="flex w-max min-w-full flex-col items-center" style={{ gap: GAP, padding: GAP }}>
            {Array.from({ length: doc.numPages }, (_, i) => (
              <PdfPage key={i} doc={doc} number={i + 1} scale={scale} root={scroller} />
            ))}
          </div>
        )}
      </div>
      <footer className="flex min-h-8 shrink-0 items-center gap-1 overflow-hidden border-t border-line-layout px-3 py-1 text-label whitespace-nowrap text-fg-muted">
        <span className="mr-2">
          {doc ? tr('pdfView.pages', { count: doc.numPages }) : 'PDF'} · {sizeText(bytes)}
        </span>
        <span className="flex-1" />
        <button type="button" className={tool} aria-label={tr('imageViewer.zoomOut')} onClick={() => step(-1)}>
          <Minus size={13} />
        </button>
        <span className="w-11 text-center tabular-nums text-fg">{Math.round(scale * 100)}%</span>
        <button type="button" className={tool} aria-label={tr('imageViewer.zoomIn')} onClick={() => step(1)}>
          <Plus size={13} />
        </button>
        <button
          type="button"
          aria-pressed={zoom === 'fit'}
          className={cn(tool, zoom === 'fit' && 'bg-hover text-fg')}
          onClick={() => setZoom('fit')}
        >
          {tr('pdfView.fitWidth')}
        </button>
        <span className="mx-1 h-4 border-l border-line" />
        <button type="button" className={tool} disabled={!doc || sending} onClick={() => void send()}>
          {sending ? <Spinner size={12} /> : <Send size={13} />}
          {tr('pdfView.send')}
        </button>
      </footer>
    </div>
  )
}

/** 一页：先按尺寸占位，滚进可见范围才画；缩放后重画 */
function PdfPage({
  doc,
  number,
  scale,
  root,
}: {
  doc: PDFDocumentProxy
  number: number
  scale: number
  root: RefObject<HTMLDivElement | null>
}) {
  const [page, setPage] = useState<PDFPageProxy | null>(null)
  const [visible, setVisible] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    let gone = false
    void doc.getPage(number).then(p => !gone && setPage(p))
    return () => {
      gone = true
    }
  }, [doc, number])

  useEffect(() => {
    const el = box.current
    if (!el) return
    const observer = new IntersectionObserver(([entry]) => setVisible(!!entry?.isIntersecting), {
      root: root.current,
      rootMargin: '600px 0px',
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [root])

  const viewport = page?.getViewport({ scale })
  useEffect(() => {
    const el = canvas.current
    if (!el) return
    // 滚远了放掉位图：几百页的 PDF 每页留一张高清画布会占满内存
    if (!visible) el.width = el.height = 0
    if (!page || !visible) return
    const ratio = window.devicePixelRatio || 1
    const vp = page.getViewport({ scale: scale * ratio })
    el.width = Math.floor(vp.width)
    el.height = Math.floor(vp.height)
    const task = page.render({ canvas: el, viewport: vp })
    task.promise.catch(() => {})
    return () => task.cancel()
  }, [page, visible, scale])

  // 没取到页之前按 A4 竖版占位；纸面两套主题都是白纸（和 HTML 预览一样）
  const w = viewport?.width ?? 595 * scale,
    h = viewport?.height ?? 842 * scale
  return (
    <div ref={box} data-pdf-page={number} className="shrink-0 bg-white shadow-md" style={{ width: w, height: h }}>
      <canvas ref={canvas} aria-label={tr('pdfView.page', { n: number })} style={{ width: w, height: h }} />
    </div>
  )
}
