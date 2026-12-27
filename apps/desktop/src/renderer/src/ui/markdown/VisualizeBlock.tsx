import { memo, useContext, useEffect, useRef, useState } from 'react'
import { citationName, type CodexVisualization } from '@pixelsky/protocol'
import { tr } from '@/i18n/core'
import { useI18n } from '@/i18n/I18nProvider'
import { usePrivacy } from '@/ui/privacy/store'
import { VISUAL_FRAME } from '../../../../shared/visualize'
import { citationHref, MarkdownLink, PathLinksContext } from './pathLinks'

const theme = () => (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light')

/** 一条回复里每个图表都有自己的端口。只接收高度和失败通知，不为片段提供应用操作。 */
function VisualFrame({ html, title, wide, path }: CodexVisualization & { html: string }) {
  const port = useRef<MessagePort | null>(null)
  const [height, setHeight] = useState<number | null>(null)
  const [failed, setFailed] = useState(false)
  const [unavailable, setUnavailable] = useState(false)
  useEffect(() => {
    const observer = new MutationObserver(() => port.current?.postMessage(theme()))
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => {
      observer.disconnect()
      port.current?.close()
    }
  }, [])
  useEffect(() => {
    if (height) return
    const timeout = setTimeout(() => setUnavailable(true), 15_000)
    return () => clearTimeout(timeout)
  }, [height])
  const connect = (frame: HTMLIFrameElement) => {
    // 只给第一次加载的宿主页发送内容。框内导航即使被 CSP 拒绝也可能再次触发 load。
    if (port.current) {
      port.current.close()
      setUnavailable(true)
      return
    }
    const { port1, port2 } = new MessageChannel()
    port.current = port1
    port1.onmessage = ({ data }) => {
      if (data === 'error') setFailed(true)
      if (typeof data === 'number' && Number.isFinite(data) && data >= 0) setHeight(Math.min(1600, Math.ceil(data)))
    }
    frame.contentWindow?.postMessage({ html, theme: theme(), lang: document.documentElement.lang }, '*', [port2])
  }
  if (unavailable) return <VisualLink path={path} />
  return (
    <div
      className="my-3 w-full overflow-hidden rounded-2xl border border-line-card bg-surface p-4"
      style={{ maxWidth: wide ? 1024 : 736 }}
    >
      <iframe
        title={title || tr('visual.interactive')}
        src={VISUAL_FRAME}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        className="block w-full border-0"
        style={{ height: height || 160 }}
        onLoad={event => connect(event.currentTarget)}
      />
      {failed && (
        <div className="mt-2 text-meta text-fg-muted">
          {tr('visual.incomplete')} · <VisualLink path={path} />
        </div>
      )}
    </div>
  )
}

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
