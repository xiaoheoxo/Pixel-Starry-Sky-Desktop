import { memo, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { citationName, type CodexVisualization, type InlineVisualization } from '@pixelsky/protocol'
import { tr } from '@/i18n/core'
import { useI18n } from '@/i18n/I18nProvider'
import { usePrivacy } from '@/ui/privacy/store'
import { CodeBlock } from '@/ui/code/CodeBlock'
import { INLINE_VISUAL_FRAME, VISUAL_FRAME } from '../../../../shared/visualize'
import { citationHref, MarkdownLink, PathLinksContext } from './pathLinks'

const theme = () => (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light')

/** 一条回复里每个图表都有自己的端口。只接收高度和失败通知，不为片段提供应用操作。 */
function VisualFrame({ html, title, wide, path }: { html: string; title?: string; wide: boolean; path?: string }) {
  const frame = useRef<HTMLIFrameElement>(null)
  const connection = useRef<{ target: Window; port: MessagePort } | null>(null)
  const [height, setHeight] = useState<number | null>(null)
  const [failed, setFailed] = useState(false)
  const [unavailable, setUnavailable] = useState(false)
  useEffect(() => {
    if (unavailable) return
    const observer = new MutationObserver(() => connection.current?.port.postMessage(theme()))
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => {
      observer.disconnect()
      connection.current?.port.close()
      connection.current = null
    }
  }, [unavailable])
  useEffect(() => {
    const el = frame.current
    if (!el || height !== null || unavailable) return
    // 长对话的屏外行会跳过排版，沙盒此时只能量到 0。只在图表可见时等首个有效高度。
    let visible = false
    let timeout: number | undefined
    const update = () => {
      window.clearTimeout(timeout)
      if (visible && !document.hidden) timeout = window.setTimeout(() => setUnavailable(true), 15_000)
    }
    const observer = new IntersectionObserver(entries => {
      visible = entries[entries.length - 1].isIntersecting
      update()
    })
    observer.observe(el)
    document.addEventListener('visibilitychange', update)
    return () => {
      observer.disconnect()
      document.removeEventListener('visibilitychange', update)
      window.clearTimeout(timeout)
    }
  }, [height, unavailable])
  const connect = (el: HTMLIFrameElement) => {
    const target = el.contentWindow
    const previous = connection.current
    previous?.port.close()
    setHeight(null)
    setFailed(false)
    // 搬动标签页会重建子窗口。每个窗口只发一次，框内导航触发的再次 load 不得收到片段。
    if (!target || previous?.target === target) {
      setUnavailable(true)
      return
    }
    const { port1, port2 } = new MessageChannel()
    connection.current = { target, port: port1 }
    port1.onmessage = ({ data }) => {
      if (connection.current?.port !== port1) return
      if (data === 'error') setFailed(true)
      if (typeof data === 'number' && Number.isFinite(data) && data > 0) setHeight(Math.min(1600, Math.ceil(data)))
    }
    target.postMessage({ html, theme: theme(), lang: document.documentElement.lang }, '*', [port2])
  }
  const fallback: ReactNode = path ? (
    <VisualLink path={path} />
  ) : (
    <details className="mt-2">
      <summary className="cursor-pointer">{tr('visual.source')}</summary>
      <CodeBlock code={html} lang="html" />
    </details>
  )
  if (unavailable)
    return (
      <div className="my-3 text-meta text-fg-muted">
        {tr('visual.incomplete')}{' '}
        <button type="button" className="text-accent-fg hover:underline" onClick={() => setUnavailable(false)}>
          {tr('visual.retry')}
        </button>{' '}
        {fallback}
      </div>
    )
  return (
    <div
      className="my-3 w-full overflow-hidden rounded-2xl border border-line-card bg-surface p-4"
      style={{ maxWidth: wide ? 1024 : 736 }}
    >
      <iframe
        ref={frame}
        title={title || tr('visual.interactive')}
        src={path ? VISUAL_FRAME : INLINE_VISUAL_FRAME}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        className="block w-full border-0"
        style={{ height: height || 160 }}
        onLoad={event => connect(event.currentTarget)}
      />
      {failed && (
        <div className="mt-2 text-meta text-fg-muted">
          {tr('visual.incomplete')} {fallback}
        </div>
      )}
    </div>
  )
}

/** 内联组件没有文件权限。围栏闭合后才挂载，不随其余文字的追加重置控件。 */
export const InlineVisual = memo(function InlineVisual({ html, wide }: Pick<InlineVisualization, 'html' | 'wide'>) {
  useI18n()
  const hidden = usePrivacy().on
  if (hidden || html === null)
    return (
      <div role="status" className="my-3 rounded-2xl border border-line-card bg-surface p-4 text-meta text-fg-muted">
        {tr(hidden ? 'visual.hidden' : 'visual.preparing')}
      </div>
    )
  return <VisualFrame key={html} html={html} wide={wide} />
})

function VisualLink({ path }: { path: string }) {
  return <MarkdownLink href={citationHref(path)}>{citationName(path)}</MarkdownLink>
}

export const VisualizeBlock = memo(function VisualizeBlock(props: CodexVisualization) {
  useI18n()
  const { path } = props
  const read = useContext(PathLinksContext)?.readVisualization
  // 直播遮挡器无法处理跨来源、动态生成的内容。
  const hidden = usePrivacy().on
  const [result, setResult] = useState<{ path: string; read: typeof read; html: string | null } | null>(null)
  useEffect(() => {
    if (!read || hidden) return
    let active = true
    void read(path)
      .catch(() => null)
      .then(html => {
        if (active) setResult({ path, read, html })
      })
    return () => {
      active = false
    }
  }, [path, read, hidden])
  if (!read || hidden) return <VisualLink path={path} />
  if (!result || result.path !== path || result.read !== read)
    return <div role="status" aria-label={tr('visual.interactive')} className="my-3 h-40 rounded-2xl bg-subtle" />
  if (!result.html) return <VisualLink path={path} />
  return <VisualFrame key={path} {...props} html={result.html} />
})
