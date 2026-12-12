import { createContext, useContext, useEffect, useState } from 'react'
import { tr } from '@/i18n/core'
import { ZoomableImage } from '@/ui/ImageViewer'
import { CHECKER_STYLE } from '@/ui/ImageStage'
import { pixelScale } from '@/ui/pixelArt'
import { linkPathText } from './pathLinks'
import { cn } from '@/ui/cn'
import { SVG_BACKDROP } from './svg'

export interface MarkdownImageSource {
  src: string
  bytes: number
}
export type MarkdownImageReader = (path: string) => Promise<MarkdownImageSource | null>

// 独立于路径链接上下文：流式正文暂时关闭路径链接时，图片仍按当前会话读取。
export const MarkdownImageContext = createContext<MarkdownImageReader | null>(null)

/** 在图廊里（一段只有几张图，Markdown.tsx 的 p）：每张画成带名字、尺寸的磁贴 */
export const MarkdownGalleryContext = createContext(false)

/** 图廊磁贴里放图的方框（棋盘格）和图最大边长（docs/ui/chat-images.md §2） */
const TILE_BOX = 96

/**
 * 读到的图：量出原始尺寸后，小图（最长边 ≤ 64）按整数倍放大、像素化、垫棋盘格；在图廊里套成磁贴。
 * 量出尺寸之前按原来的样子显示
 */
function ChatImage({ src, alt, bytes }: { src: string; alt: string; bytes?: number }) {
  const tile = useContext(MarkdownGalleryContext)
  const [size, setSize] = useState<{ src: string; width: number; height: number } | null>(null)
  const natural = size?.src === src ? size : null
  const svg = src.startsWith('data:image/svg+xml')
  // SVG 是矢量图，放大也不糊；小图标夹在字里时也不该一下变大，按原来的样子显示
  const scale = natural && !svg ? pixelScale(natural.width, natural.height, TILE_BOX) : null
  const image = (
    <ZoomableImage
      src={src}
      alt={alt}
      bytes={bytes}
      onLoad={e => setSize({ src, width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight })}
      style={
        natural && scale
          ? {
              width: natural.width * scale,
              height: natural.height * scale,
              imageRendering: 'pixelated',
              ...(tile ? {} : CHECKER_STYLE),
            }
          : undefined
      }
      className={cn(
        tile
          ? 'block max-h-24 max-w-24 object-contain'
          : 'inline-block max-h-96 max-w-full object-contain align-middle',
        !tile && 'rounded-md',
        // 透明底的 SVG 垫棋盘格：深色主题里黑线条也看得见
        !tile && svg && SVG_BACKDROP.check,
      )}
    />
  )
  if (!tile) return image
  return (
    <figure
      data-markdown-tile=""
      className="m-0 flex w-[118px] flex-col items-center gap-0.5 rounded-lg border border-line-card bg-surface px-1.5 pt-1.5 pb-1"
    >
      <span className="grid size-[104px] place-items-center overflow-hidden rounded-md" style={CHECKER_STYLE}>
        {image}
      </span>
      <figcaption className="mt-0.5 max-w-full truncate text-meta text-fg-secondary" title={alt}>
        {alt}
      </figcaption>
      <small className="text-label text-fg-faint tabular-nums">
        {natural ? `${natural.width} × ${natural.height}` : ' '}
      </small>
    </figure>
  )
}

/** 读不到、地址被过滤掉（data:、javascript: 等）的图：写一行「图片不可用」，alt 不丢 */
function UnavailableImage({ alt, title }: { alt: string; title?: string }) {
  return (
    <span data-markdown-image="unavailable" className="text-meta text-fg-muted" title={title}>
      {tr('markdown.image.unavailable', { p0: alt })}
    </span>
  )
}

function WorkspaceImage({ path, alt, reader }: { path: string; alt: string; reader: MarkdownImageReader | null }) {
  const [loaded, setLoaded] = useState<{
    reader: MarkdownImageReader
    path: string
    image: MarkdownImageSource | null
  } | null>(null)
  useEffect(() => {
    if (!reader) return
    let active = true
    void reader(path)
      .catch(() => null)
      .then(image => {
        if (active) setLoaded({ reader, path, image })
      })
    return () => {
      active = false
    }
  }, [reader, path])

  const current = loaded?.reader === reader && loaded?.path === path ? loaded : null
  if (!reader || (current && !current.image)) return <UnavailableImage alt={alt} title={path} />
  if (!current?.image)
    return (
      <span data-markdown-image="loading" className="text-meta text-fg-muted" title={path}>
        {tr('markdown.image.loading')}
      </span>
    )
  return <ChatImage src={current.image.src} alt={alt} bytes={current.image.bytes} />
}

/** 本地图片经会话文件接口读取为 data URL；不把机器上的原始路径交给浏览器。 */
export function MarkdownImage({ src, alt, title }: { src?: string; alt?: string; title?: string }) {
  const reader = useContext(MarkdownImageContext)
  const path = linkPathText(src, false)
  const name = alt || title || path?.split(/[\\/]/).pop() || tr('markdown.image.name')
  if (path) return <WorkspaceImage path={path} alt={name} reader={reader} />
  return src ? <ChatImage src={src} alt={name} /> : <UnavailableImage alt={name} title={title} />
}
