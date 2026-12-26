// 双击图片放大查看（docs/ui/image-viewer.md；第二版布局见 §10）：盖住整个窗口的深色浮层，滚轮以鼠标为中心缩放、拖动平移、
// 双击在「适应窗口」和上次的缩放之间切换；+ / - / 0 / 1 键，Ctrl+C 复制，Esc 或点空白处关闭，焦点还给打开前的元素。
// 常用操作在底部一颗胶囊里，像素、网格和调用方给的动作（附件的「标注」）收在「⋯」里；同一组里有几张图时可以左右切。
// 缩放、像素显示、网格和代码页的图片预览共用 ./ImageStage
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ChevronLeft, ChevronRight, Copy, Grid3x3, Maximize, Minus, MoreHorizontal, Plus, X } from 'lucide-react'
import { useI18n } from '@/i18n/I18nProvider'
import { tr } from '@/i18n/core'
import { cn } from './cn'
import { useToast } from './ComingSoon'
import { ImageStageView, useImageStage } from './ImageStage'
import { copyImage, imageMenuActions } from './imageActions'
import { ActionMenu, type MenuAction } from './ActionMenu'
import { setImagePrefs, useImagePrefs } from './imagePrefs'
import { EASE_OUT, motionEnabled } from './motion'

export const sizeText = (bytes: number): string =>
  bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.ceil(bytes / 1024))} KB`

/** 「⋯」菜单里调用方给的动作（附件的「标注」） */
export interface ViewerAction {
  label: string
  icon: ReactNode
  onClick: () => void
}

/** 同一组里的几张图：当前是第几张、一共几张、换一张 */
export interface ViewerGallery {
  index: number
  count: number
  onIndex: (index: number) => void
}

/** 胶囊里的按钮 */
const PILL_BUTTON =
  'inline-flex h-8 min-w-8 shrink-0 items-center justify-center gap-1.5 rounded-full px-2.5 text-meta text-(--viewer-fg-muted) hover:bg-(--viewer-hover) hover:text-(--viewer-fg) disabled:opacity-35 disabled:hover:bg-transparent'
/** 圆形浮钮（关闭、左右切图） */
const ROUND_BUTTON =
  'absolute grid place-items-center rounded-full border border-(--viewer-line) bg-(--viewer-panel) text-(--viewer-fg) hover:bg-(--viewer-active)'

export function ImageViewer({
  src,
  name,
  bytes,
  actions,
  gallery,
  onClose,
}: {
  src: string
  name: string
  /** 文件大小；不知道时不写 */
  bytes?: number
  /** 「⋯」菜单里额外的动作 */
  actions?: ViewerAction[]
  /** 同一组里有几张图时传：左右箭头和 ← → 换图，胶囊里写「1 / 3」 */
  gallery?: ViewerGallery
  onClose: () => void
}) {
  useI18n()
  const dialog = useRef<HTMLDivElement>(null)
  const scrim = useRef<HTMLDivElement>(null)
  const close = useRef(onClose)
  close.current = onClose
  /** 当前这张图的缩放快捷键（换图时换一个画布，见 ViewerBody） */
  const stageKeys = useRef<(e: React.KeyboardEvent) => boolean>(() => false)

  // 焦点进浮层，关掉时还回去；Esc 抢在别的快捷键（窗格、输入框）前面。打开时背景淡入（跟着动画开关）
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    dialog.current?.focus()
    if (motionEnabled()) scrim.current?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160, easing: 'ease-out' })
    const escape = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      // 右键菜单有自己的 Esc，先关菜单，保留看图浮层。
      if (e.target instanceof Element && e.target.closest('[data-image-viewer] [data-menu-index]')) return
      e.preventDefault()
      e.stopPropagation()
      close.current()
    }
    window.addEventListener('keydown', escape, true)
    return () => {
      window.removeEventListener('keydown', escape, true)
      if (before?.isConnected) before.focus({ preventScroll: true })
    }
  }, [])

  const go = (dir: 1 | -1): void => {
    if (!gallery) return
    const next = gallery.index + dir
    if (next >= 0 && next < gallery.count) gallery.onIndex(next)
  }

  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (gallery && (e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !e.altKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault()
      e.stopPropagation()
      go(e.key === 'ArrowLeft' ? -1 : 1)
      return
    }
    if (stageKeys.current(e)) {
      e.stopPropagation()
      return
    }
    if (e.key !== 'Tab') return
    // 焦点留在浮层里
    const items = [...dialog.current!.querySelectorAll<HTMLElement>('button:not(:disabled)')]
    if (!items.length) return
    const i = items.indexOf(document.activeElement as HTMLElement)
    e.preventDefault()
    e.stopPropagation()
    items[(i + (e.shiftKey ? -1 : 1) + items.length + (i < 0 && e.shiftKey ? 1 : 0)) % items.length].focus()
  }

  return createPortal(
    <div
      ref={dialog}
      role="dialog"
      aria-modal="true"
      aria-label={`${tr('imageViewer.label')} ${name}`}
      tabIndex={-1}
      data-image-viewer=""
      onKeyDown={onKeyDown}
      className="fixed inset-0 z-[110] text-(--viewer-fg) outline-none"
    >
      <div ref={scrim} className="absolute inset-0 bg-(--viewer-scrim) backdrop-blur-sm" />
      <ViewerBody
        key={src}
        src={src}
        name={name}
        bytes={bytes}
        actions={actions}
        gallery={gallery}
        keys={stageKeys}
        onClose={() => close.current()}
      />
      {gallery && gallery.count > 1 && (
        <>
          <button
            type="button"
            data-image-viewer-prev=""
            disabled={gallery.index <= 0}
            title={tr('imageViewer.prev')}
            aria-label={tr('imageViewer.prev')}
            onClick={() => go(-1)}
            className={cn(ROUND_BUTTON, 'top-1/2 left-6 size-11 -translate-y-1/2 disabled:invisible')}
          >
            <ChevronLeft size={20} />
          </button>
          <button
            type="button"
            data-image-viewer-next=""
            disabled={gallery.index >= gallery.count - 1}
            title={tr('imageViewer.next')}
            aria-label={tr('imageViewer.next')}
            onClick={() => go(1)}
            className={cn(ROUND_BUTTON, 'top-1/2 right-6 size-11 -translate-y-1/2 disabled:invisible')}
          >
            <ChevronRight size={20} />
          </button>
        </>
      )}
      {/* 关闭放在标题栏下面：不压着窗口自己的关闭按钮 */}
      <button
        type="button"
        data-image-viewer-close=""
        title={tr('imageViewer.close')}
        aria-label={tr('imageViewer.close')}
        onClick={() => close.current()}
        className={cn(ROUND_BUTTON, 'top-14 right-6 size-9')}
      >
        <X size={18} />
      </button>
    </div>,
    document.body,
  )
}

/** 一张图：画布和底部胶囊。换图时整个换掉（key 是图的地址），缩放和位置从「适应窗口」重新开始 */
function ViewerBody({
  src,
  name,
  bytes,
  actions,
  gallery,
  keys,
  onClose,
}: {
  src: string
  name: string
  bytes?: number
  actions?: ViewerAction[]
  gallery?: ViewerGallery
  keys: React.MutableRefObject<(e: React.KeyboardEvent) => boolean>
  onClose: () => void
}) {
  useI18n()
  const toast = useToast()
  const prefs = useImagePrefs()
  // 看图浮层里小图不放大：适应窗口最多原始大小（docs/ui/image-viewer.md §10）
  const stage = useImageStage({ inline: false, upscale: false })
  const [menu, setMenu] = useState(false)
  const [context, setContext] = useState<{ x: number; y: number; actions: MenuAction[] } | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const vector = src.startsWith('data:image/svg')
  const { natural } = stage
  const percent = Math.round(stage.view.scale * 100)

  // 图读进来时轻轻放大淡入（跟着动画开关）
  useEffect(() => {
    if (natural && motionEnabled())
      box.current?.querySelector('img')?.animate(
        [
          { opacity: 0, transform: 'scale(0.96)' },
          { opacity: 1, transform: 'none' },
        ],
        {
          duration: 180,
          easing: EASE_OUT,
        },
      )
  }, [natural])

  const copy = (): void => {
    if (!stage.img.current || !natural) return
    void copyImage(stage.img.current, toast)
  }
  keys.current = e => {
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'c') {
      e.preventDefault()
      copy()
      return true
    }
    return stage.onKey(e)
  }

  const hasMenu = !vector || !!actions?.length
  return (
    <>
      {/* 上面让出标题栏，下面让出胶囊 */}
      <div
        ref={box}
        className="absolute inset-x-0 top-11 bottom-20 flex flex-col"
        onContextMenu={e => {
          const { clientX: x, clientY: y } = e
          if (!stage.img.current || !stage.onImage(x, y)) return
          e.preventDefault()
          setContext({ x, y, actions: imageMenuActions(stage.img.current, toast) })
        }}
      >
        <ImageStageView
          stage={stage}
          src={src}
          alt={name}
          vector={vector}
          onClick={e => {
            // 点在图片外面的空白处才关；拖完松手不算
            if (stage.moved.current || stage.onImage(e.clientX, e.clientY)) return
            onClose()
          }}
        />
      </div>
      {context && box.current && (
        <ActionMenu
          {...context}
          portal={box.current}
          label={tr('markdown.image.name')}
          onClose={() => setContext(null)}
        />
      )}
      <div
        data-image-viewer-bar=""
        className="absolute bottom-6 left-1/2 flex h-11 max-w-[calc(100%-32px)] -translate-x-1/2 items-center gap-0.5 rounded-full border border-(--viewer-line) bg-(--viewer-panel) px-1.5 shadow-menu"
      >
        {gallery && gallery.count > 1 && (
          <>
            <span data-image-viewer-position="" className="shrink-0 px-2 text-meta text-(--viewer-fg) tabular-nums">
              {tr('imageViewer.position', { n: gallery.index + 1, total: gallery.count })}
            </span>
            <Divider />
          </>
        )}
        <span className="min-w-0 truncate px-2 text-meta text-(--viewer-fg-muted)" title={name}>
          <span className="font-medium text-(--viewer-fg)">{name}</span>
          {natural && ` · ${natural.width}×${natural.height}`}
          {bytes !== undefined && ` · ${sizeText(bytes)}`}
        </span>
        <Divider />
        <button
          type="button"
          className={PILL_BUTTON}
          title={tr('imageViewer.zoomOut')}
          aria-label={tr('imageViewer.zoomOut')}
          onClick={() => stage.step(-1)}
        >
          <Minus size={15} />
        </button>
        <button
          type="button"
          data-image-viewer-zoom=""
          className={cn(PILL_BUTTON, 'w-14 tabular-nums')}
          title={tr('imageViewer.zoomLevel')}
          onClick={stage.fit}
        >
          {percent}%
        </button>
        <button
          type="button"
          className={PILL_BUTTON}
          title={tr('imageViewer.zoomIn')}
          aria-label={tr('imageViewer.zoomIn')}
          onClick={() => stage.step(1)}
        >
          <Plus size={15} />
        </button>
        <Divider />
        <button
          type="button"
          aria-pressed={stage.fitted}
          className={cn(PILL_BUTTON, stage.fitted && 'bg-(--viewer-active) text-(--viewer-fg)')}
          title={tr('imageViewer.fitTitle')}
          aria-label={tr('imageViewer.fit')}
          onClick={stage.fit}
        >
          <Maximize size={14} />
        </button>
        <button
          type="button"
          className={cn(PILL_BUTTON, 'tabular-nums')}
          title={tr('imageViewer.actualTitle')}
          aria-label={tr('imageViewer.actual')}
          onClick={() => stage.zoomTo(1)}
        >
          1:1
        </button>
        <button
          type="button"
          className={PILL_BUTTON}
          disabled={!natural}
          title={tr('imageViewer.copyTitle')}
          aria-label={tr('imageViewer.copy')}
          onClick={copy}
        >
          <Copy size={14} />
        </button>
        {hasMenu && (
          <div className="relative">
            <button
              type="button"
              aria-haspopup="menu"
              aria-expanded={menu}
              data-image-viewer-more=""
              className={cn(PILL_BUTTON, menu && 'bg-(--viewer-active) text-(--viewer-fg)')}
              title={tr('imageViewer.more')}
              aria-label={tr('imageViewer.more')}
              onClick={() => setMenu(v => !v)}
            >
              <MoreHorizontal size={16} />
            </button>
            {menu && (
              <ViewerMenu
                vector={vector}
                pixelated={prefs.pixelated}
                grid={prefs.grid}
                actions={actions}
                onClose={() => setMenu(false)}
              />
            )}
          </div>
        )}
      </div>
    </>
  )
}

function Divider() {
  return <span aria-hidden className="mx-1 h-[18px] w-px shrink-0 bg-(--viewer-line)" />
}

/** 「⋯」菜单：像素、网格两个开关，加上调用方给的动作；点外面、选了动作就收起 */
function ViewerMenu({
  vector,
  pixelated,
  grid,
  actions,
  onClose,
}: {
  vector: boolean
  pixelated: boolean
  grid: boolean
  actions?: ViewerAction[]
  onClose: () => void
}) {
  useI18n()
  const ref = useRef<HTMLDivElement>(null)
  const done = useRef(onClose)
  done.current = onClose
  useEffect(() => {
    const away = (e: PointerEvent): void => {
      if (!ref.current?.parentElement?.contains(e.target as Node)) done.current()
    }
    document.addEventListener('pointerdown', away, true)
    return () => document.removeEventListener('pointerdown', away, true)
  }, [])
  const item =
    'flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-meta text-(--viewer-fg-muted) hover:bg-(--viewer-hover) hover:text-(--viewer-fg)'
  const check = (on: boolean) => <span className="ml-auto text-(--viewer-check)">{on ? '✓' : ''}</span>
  return (
    <div
      ref={ref}
      role="menu"
      data-image-viewer-menu=""
      className="pop-in absolute right-0 bottom-11 w-52 rounded-xl border border-(--viewer-line) bg-(--viewer-panel) p-1.5 shadow-menu"
    >
      {!vector && (
        <>
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={pixelated}
            data-image-pixelated=""
            title={tr('imageViewer.pixelatedTitle')}
            className={item}
            onClick={() => setImagePrefs({ pixelated: !pixelated })}
          >
            <PixelIcon />
            {tr('imageViewer.pixelated')}
            {check(pixelated)}
          </button>
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={grid}
            data-image-grid=""
            title={tr('imageViewer.gridTitle')}
            className={item}
            onClick={() => setImagePrefs({ grid: !grid })}
          >
            <Grid3x3 size={14} />
            {tr('imageViewer.grid')}
            {check(grid)}
          </button>
        </>
      )}
      {actions?.map(a => (
        <button
          key={a.label}
          type="button"
          role="menuitem"
          className={item}
          onClick={() => {
            done.current()
            a.onClick()
          }}
        >
          {a.icon}
          {a.label}
        </button>
      ))}
    </div>
  )
}

/** 「像素」「网格」两个开关（代码页的图片预览用；看图浮层里收在「⋯」菜单） */
export function PixelToggles({
  tool,
  pixelated,
  grid,
  compact = false,
}: {
  /** 按钮的样式类；打开时再加 bg-hover text-fg */
  tool: string
  pixelated: boolean
  grid: boolean
  /** 只显示图标 */
  compact?: boolean
}) {
  useI18n()
  return (
    <>
      <button
        type="button"
        aria-pressed={pixelated}
        data-image-pixelated=""
        className={cn(tool, pixelated && 'bg-hover text-fg')}
        title={tr('imageViewer.pixelatedTitle')}
        aria-label={tr('imageViewer.pixelated')}
        onClick={() => setImagePrefs({ pixelated: !pixelated })}
      >
        <PixelIcon />
        {!compact && tr('imageViewer.pixelated')}
      </button>
      <button
        type="button"
        aria-pressed={grid}
        data-image-grid=""
        className={cn(tool, grid && 'bg-hover text-fg')}
        title={tr('imageViewer.gridTitle')}
        aria-label={tr('imageViewer.grid')}
        onClick={() => setImagePrefs({ grid: !grid })}
      >
        <Grid3x3 size={14} />
        {!compact && tr('imageViewer.grid')}
      </button>
    </>
  )
}

/** 四个方块：按像素显示 */
export function PixelIcon() {
  return (
    <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} aria-hidden>
      <path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z" />
    </svg>
  )
}

/** 能双击放大的图片：用法和 <img> 一样，多一个 bytes（显示在查看器的标题里） */
export function ZoomableImage({
  src,
  alt,
  bytes,
  className,
  style,
  onLoad,
}: {
  src: string
  alt: string
  bytes?: number
  className?: string
  style?: React.CSSProperties
  onLoad?: React.ReactEventHandler<HTMLImageElement>
}) {
  useI18n()
  const [open, setOpen] = useState(false)
  return (
    <>
      <img
        src={src}
        alt={alt}
        title={tr('imageViewer.hint')}
        style={style}
        onLoad={onLoad}
        data-zoomable-image=""
        data-private-image
        onDoubleClick={() => setOpen(true)}
        className={cn('cursor-zoom-in', className)}
      />
      {open && <ImageViewer src={src} name={alt} bytes={bytes} onClose={() => setOpen(false)} />}
    </>
  )
}
