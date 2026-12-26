import { pixelScale } from '@/ui/pixelArt'
import { useContext, useEffect, useRef, useState, type MouseEvent } from 'react'
import { Pencil, X } from 'lucide-react'
import { ImageAnnotator } from './ImageAnnotator'
import type { ImageAttachment } from '@pixelsky/protocol'
import { useI18n } from '@/i18n/I18nProvider'
import { tr } from '@/i18n/core'
import { imageBlob, imageSize } from './images'
import { fullImage, ImageSessionContext } from './imageSource'
import { cn, useToast } from '@/ui'
import { ImageViewer, type ViewerAction } from '@/ui/ImageViewer'
import { ActionMenu, type MenuAction } from '@/ui/ActionMenu'
import { imageMenuActions } from '@/ui/imageActions'
import { updateImages } from './drafts'
import { attachmentProblem } from '@/features/panel/browserTools'
import { composerTarget, focusComposer } from '@/features/session/composerTarget'

/** 把标注后的图放进当前会话的输入框（docs/orca-learn.md 第 4 条）；放不进时抛出原因 */
async function addToComposer(image: ImageAttachment): Promise<void> {
  const t = composerTarget()
  if (!t) throw new Error(tr('editor.quote.noSession'))
  // 新 id：同一张图标两次就是两张附件
  const next = { ...image, id: crypto.randomUUID() }
  let problem: ReturnType<typeof attachmentProblem> = null
  await updateImages(t.key, current => {
    problem = attachmentProblem(current, next)
    return problem ? current : [...current, next]
  })
  if (problem) throw new Error(tr(problem))
  focusComposer(t.key)
}

/**
 * 对话里的图（不是输入框附件）：看图时「⋯」里有「标注」，标完放进当前会话的输入框，对话里的原图不动。
 * 只在会话里（有 ImageSessionContext）给；频道消息里的图没有对应的输入框
 */
// 状态放在不随看图关掉而卸载的地方（几张一起看时是外面那一组，不是 GalleryViewer）
function useAnnotateToComposer() {
  const sessionId = useContext(ImageSessionContext)
  const toast = useToast()
  const [image, setImage] = useState<ImageAttachment | null>(null)
  const actions = (
    source: ImageAttachment,
    itemId: string | undefined,
    close: () => void,
  ): ViewerAction[] | undefined =>
    sessionId === null
      ? undefined
      : [
          {
            label: tr('annotate.open'),
            icon: <Pencil size={14} />,
            onClick: () => {
              close()
              void fullImage(source, sessionId, itemId).then(full => full && setImage(full))
            },
          },
        ]
  const annotator = image && (
    <ImageAnnotator
      image={image}
      onClose={() => setImage(null)}
      onDone={next => {
        setImage(null)
        addToComposer(next).then(
          () => toast(tr('annotate.added')),
          (err: unknown) => toast(err instanceof Error ? err.message : String(err)),
        )
      }}
    />
  )
  return { actions, annotator }
}

function ImageTile({
  image,
  itemId,
  onRemove,
  onReplace,
  compact = false,
  caption = true,
  thumb = false,
  large = false,
  chip = false,
  more = 0,
  onOpen,
}: {
  image: ImageAttachment
  /** 对话里的图：所在条目（图片不带数据时按需取原图，imageSource.ts） */
  itemId?: string
  /** 小缩略图、不显示文件名（消息队列里用；文件名在悬停提示里） */
  compact?: boolean
  /** 图下面写文件名；关掉时只有缩略图（文件名在悬停提示和 alt 里） */
  caption?: boolean
  /** 对话里「模型看过的图」那一行下面的横条缩略图（132×84，不写文件名） */
  thumb?: boolean
  /**
   * 生成的图（Codex 生图）：按原比例显示大图，最宽 360、最高 320，不写文件名。
   * 两个上限都放在图上（外框跟着图的实际大小走）：放在外框上时竖图被高度压窄，外框还是 360 宽，右边空一块
   */
  large?: boolean
  /** 输入框方案 D（docs/ui/composer-align.md）：22 高的小标签，前面一个 16px 小缩略图，悬停在上面看大一点的图 */
  chip?: boolean
  /** 没显示出来的张数：盖在这张上写「+N」 */
  more?: number
  /** 点开时交给外面（同一组几张图一起看，能左右切）；不传时自己打开看图 */
  onOpen?: () => void
  onRemove?: (id: string) => void
  /** 标注后替换这张图（docs/ui/rewind-fork-sidechat.md §6） */
  onReplace?: (id: string, next: ImageAttachment) => void
}) {
  useI18n()
  const [url, setUrl] = useState(''),
    [missing, setMissing] = useState(false),
    [open, setOpen] = useState(false),
    [annotating, setAnnotating] = useState(false),
    // 引擎给的图常不带尺寸（Read 的结果宽高是 0）：读进来时量一次，小图像素化
    [measured, setMeasured] = useState<{ width: number; height: number } | null>(null)
  const pixel = pixelScale(measured?.width ?? image.width, measured?.height ?? image.height) !== null
  const trigger = useRef<HTMLButtonElement>(null)
  const toast = useToast()
  const [menu, setMenu] = useState<{ x: number; y: number; actions: MenuAction[] } | null>(null)
  const sessionId = useContext(ImageSessionContext)
  const toComposer = useAnnotateToComposer()
  // 横条缩略图常驻在对话里（行不卸载，只是 content-visibility 不画）：快到屏幕上才取原图，离开就放掉，
  // 否则长会话一打开就把所有看过的图都从主进程取一遍（docs/perf-audit-2026-10-18.md B1）
  const [near, setNear] = useState(!thumb)
  useEffect(() => {
    const el = trigger.current
    if (!thumb || !el) return
    const io = new IntersectionObserver(([e]) => setNear(!!e?.isIntersecting), { rootMargin: '600px 0px' })
    io.observe(el)
    return () => io.disconnect()
  }, [thumb])
  useEffect(() => {
    if (!near) return
    let url = '',
      gone = false
    setMissing(false)
    void fullImage(image, sessionId, itemId).then(full => {
      if (gone) return
      // 读不到（文件删了、在远程机器上）、数据坏了：缩略图位置写文件名，不空着
      const blob = full && imageBlob(full)
      if (!blob) return setMissing(true)
      url = URL.createObjectURL(blob)
      setUrl(url)
    })
    return () => {
      gone = true
      if (url) URL.revokeObjectURL(url)
      setUrl('')
    }
  }, [near, image.id, image.dataBase64, image.mediaType, sessionId, itemId])
  const description = `${image.name} · ${image.width}×${image.height} · ${imageSize(image.bytes)}`
  const preview = onOpen ?? (() => setOpen(true))
  // 对话流的原生监听先于 React 处理，会把图片和消息操作合在一起。其余位置只操作这张附件。
  const onContextMenu = (event: MouseEvent<HTMLDivElement>): void => {
    if (event.defaultPrevented) return
    const img = trigger.current?.querySelector('img')
    const actions = img ? imageMenuActions(img, toast, preview, image.name) : []
    if (onReplace)
      actions.push({ label: tr('annotate.open'), icon: Pencil, disabled: !url, run: () => setAnnotating(true) })
    if (onRemove)
      actions.push({
        label: tr('composer.attachment.remove'),
        icon: X,
        separator: true,
        danger: true,
        run: () => onRemove(image.id),
      })
    if (!actions.length) return
    event.preventDefault()
    setMenu({ x: event.clientX, y: event.clientY, actions })
  }
  const viewer = (
    <>
      {menu && <ActionMenu {...menu} label={tr('markdown.image.name')} onClose={() => setMenu(null)} />}
      {open && url && (
        <ImageViewer
          src={url}
          name={image.name}
          bytes={image.bytes}
          onClose={() => setOpen(false)}
          actions={
            onReplace
              ? [
                  {
                    label: tr('annotate.open'),
                    icon: <Pencil size={14} />,
                    onClick: () => {
                      setOpen(false)
                      setAnnotating(true)
                    },
                  } satisfies ViewerAction,
                ]
              : toComposer.actions(image, itemId, () => setOpen(false))
          }
        />
      )}
      {toComposer.annotator}
      {annotating && onReplace && (
        <ImageAnnotator
          image={image}
          onClose={() => setAnnotating(false)}
          onDone={next => {
            setAnnotating(false)
            onReplace(image.id, next)
          }}
        />
      )}
    </>
  )
  if (chip)
    return (
      <>
        <div
          data-image-attachment={image.id}
          data-image-chip
          onContextMenu={onContextMenu}
          className="group relative inline-flex h-[22px] max-w-56 min-w-0 items-center gap-1 rounded-[4px] border border-line-composer pr-0.5 pl-[3px] text-meta text-fg-secondary"
        >
          <button
            ref={trigger}
            type="button"
            className="inline-flex min-w-0 items-center gap-1 hover:text-fg"
            aria-label={`${tr('composer.attachment.preview')} ${image.name}`}
            title={description}
            onClick={preview}
          >
            <span className="size-4 shrink-0 overflow-hidden rounded-[2px] bg-subtle">
              {url && <img data-private-image src={url} alt="" className="size-full object-cover" />}
            </span>
            <span className="min-w-0 truncate">{image.name || tr('markdown.image.name')}</span>
          </button>
          {onReplace && (
            <button
              type="button"
              aria-label={`${tr('annotate.open')} ${image.name}`}
              title={tr('annotate.open')}
              onClick={() => setAnnotating(true)}
              className="hidden size-4 shrink-0 items-center justify-center rounded-[3px] text-fg-muted group-hover:inline-flex focus-visible:inline-flex hover:bg-hover hover:text-fg"
            >
              <Pencil size={10} />
            </button>
          )}
          {onRemove && (
            <button
              type="button"
              aria-label={`${tr('composer.attachment.remove')} ${image.name}`}
              title={tr('composer.attachment.remove')}
              onClick={() => onRemove(image.id)}
              className="inline-flex size-4 shrink-0 items-center justify-center rounded-[3px] text-fg-muted hover:bg-hover hover:text-fg"
            >
              <X size={11} />
            </button>
          )}
          {/* 悬停看大一点的图：浮在标签上面，不接点击 */}
          {url && (
            <span className="pointer-events-none absolute bottom-full left-0 z-30 mb-1.5 hidden overflow-hidden rounded-md border border-line-card bg-popover shadow-popover group-hover:block">
              <img data-private-image src={url} alt="" className="block max-h-40 max-w-60 object-contain" />
            </span>
          )}
        </div>
        {viewer}
      </>
    )
  return (
    <>
      <div
        data-image-attachment={image.id}
        onContextMenu={onContextMenu}
        className={cn(
          'group relative overflow-hidden border border-line-card bg-subtle',
          compact
            ? 'size-10 rounded-md'
            : thumb
              ? 'h-[84px] w-[132px] rounded-lg'
              : large
                ? cn('rounded-lg', !url && 'h-48 w-72 max-w-full')
                : 'h-24 w-24 rounded-lg',
        )}
      >
        <button
          ref={trigger}
          type="button"
          className="block size-full"
          aria-label={`${tr('composer.attachment.preview')} ${image.name}`}
          title={description}
          onClick={preview}
        >
          {url && (
            <img
              data-private-image
              src={url}
              alt={image.name}
              onLoad={e => setMeasured({ width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight })}
              className={
                large
                  ? 'block h-auto max-h-80 w-auto max-w-[min(360px,100%)]'
                  : // 像素材质、图标这类小图：整张放进框里、像素不糊（docs/ui/chat-images.md §2）
                    pixel
                    ? 'size-full object-contain p-1 [image-rendering:pixelated]'
                    : 'size-full object-cover'
              }
            />
          )}
          {missing && !url && (
            <span className="block truncate px-1.5 text-label text-fg-faint" title={image.name}>
              {image.name || tr('markdown.image.name')}
            </span>
          )}
          {more > 0 && (
            <span className="absolute inset-0 grid place-items-center bg-(--scrim) text-meta font-semibold text-white">
              +{more}
            </span>
          )}
        </button>
        {onReplace && (
          <button
            type="button"
            aria-label={`${tr('annotate.open')} ${image.name}`}
            title={tr('annotate.open')}
            onClick={() => setAnnotating(true)}
            className="absolute top-1 left-1 inline-flex size-5 items-center justify-center rounded-full border border-line-card bg-popover text-fg opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:bg-hover"
          >
            <Pencil size={11} />
          </button>
        )}
        {onRemove && (
          <button
            type="button"
            aria-label={`${tr('composer.attachment.remove')} ${image.name}`}
            title={tr('composer.attachment.remove')}
            onClick={() => onRemove(image.id)}
            className="absolute top-1 right-1 inline-flex size-5 items-center justify-center rounded-full border border-line-card bg-popover text-fg hover:bg-hover"
          >
            <X size={12} />
          </button>
        )}
        {!compact && !thumb && !large && caption && (
          <span className="pointer-events-none absolute right-0 bottom-0 left-0 truncate border-t border-line-card bg-popover px-1 py-0.5 text-label text-fg-secondary">
            {image.name}
          </span>
        )}
      </div>
      {viewer}
    </>
  )
}
export function ImageAttachments({
  images,
  itemId,
  onRemove,
  onReplace,
  compact,
  caption,
  large,
  chip,
}: {
  images: ImageAttachment[]
  /** 输入框方案 D：画成 22 高的小标签（见 ImageTile 的 chip） */
  chip?: boolean
  /** 生成的图：大图（见 ImageTile） */
  large?: boolean
  /** 对话里的图所在条目：图片不带数据时按需取原图 */
  itemId?: string
  compact?: boolean
  /** 图下面写文件名（默认写）；频道消息里只放缩略图 */
  caption?: boolean
  onRemove?: (id: string) => void
  onReplace?: (id: string, next: ImageAttachment) => void
}) {
  const [at, setAt] = useState<number | null>(null)
  const toComposer = useAnnotateToComposer()
  const together = images.length > 1 && !onReplace
  return (
    <div
      data-image-attachments
      className={cn('flex min-w-0 flex-wrap', chip ? 'gap-1' : 'gap-2', !large && !chip && 'max-h-56 overflow-y-auto')}
    >
      {images.map((image, i) => (
        <ImageTile
          key={image.id}
          image={image}
          itemId={itemId}
          onRemove={onRemove}
          onReplace={onReplace}
          compact={compact}
          caption={caption}
          large={large}
          chip={chip}
          onOpen={together ? () => setAt(i) : undefined}
        />
      ))}
      {together && at !== null && (
        <GalleryViewer
          entries={images.map(image => ({ image, itemId }))}
          at={Math.min(at, images.length - 1)}
          onIndex={setAt}
          onClose={() => setAt(null)}
          annotate={toComposer.actions}
        />
      )}
      {toComposer.annotator}
    </div>
  )
}

/**
 * 同一组几张图一起看（docs/ui/image-viewer.md §10）：左右切图，每次按需取当前这张的原图。
 * 新的一张读出来之前先留着上一张，读出来再换（不闪空白）；换掉、关掉时放掉对象地址
 */
function GalleryViewer({
  entries,
  at,
  onIndex,
  onClose,
  annotate,
}: {
  entries: { image: ImageAttachment; itemId?: string }[]
  at: number
  onIndex: (index: number) => void
  onClose: () => void
  annotate: ReturnType<typeof useAnnotateToComposer>['actions']
}) {
  const sessionId = useContext(ImageSessionContext)
  const [shown, setShown] = useState<{ id: string; url: string } | null>(null)
  const current = useRef('')
  const entry = entries[at]!
  useEffect(() => {
    let gone = false
    void fullImage(entry.image, sessionId, entry.itemId).then(full => {
      if (gone) return
      const blob = full && imageBlob(full)
      const url = blob ? URL.createObjectURL(blob) : ''
      if (current.current) URL.revokeObjectURL(current.current)
      current.current = url
      setShown({ id: entry.image.id, url })
    })
    return () => {
      gone = true
    }
  }, [entry.image, entry.itemId, sessionId])
  useEffect(() => () => void (current.current && URL.revokeObjectURL(current.current)), [])
  if (!shown) return null
  return (
    <ImageViewer
      src={shown.url}
      name={entry.image.name}
      bytes={entry.image.bytes}
      gallery={{ index: at, count: entries.length, onIndex }}
      actions={annotate(entry.image, entry.itemId, onClose)}
      onClose={onClose}
    />
  )
}

/** 模型看过的图：一排横条缩略图，最多 3 张，多的在最后一张上写「+N」，点了放大（docs/ui/image-view-thumbnail-mockup.html）。
 *  图可能来自不同条目（「执行」收起时汇总里面几行看过的图），所以每张带自己的条目 id */
export function ImageThumbs({
  entries,
  max = 3,
}: {
  entries: { image: ImageAttachment; itemId: string }[]
  max?: number
}) {
  const shown = entries.slice(0, max)
  const [at, setAt] = useState<number | null>(null)
  const toComposer = useAnnotateToComposer()
  // 几张一起看：没显示出来的（「+N」）也能左右切到
  const together = entries.length > 1
  return (
    <div data-image-thumbs className="flex min-w-0 flex-wrap gap-1.5">
      {shown.map((e, i) => (
        <ImageTile
          key={e.image.id}
          image={e.image}
          itemId={e.itemId}
          thumb
          more={i === shown.length - 1 ? entries.length - shown.length : 0}
          onOpen={together ? () => setAt(i) : undefined}
        />
      ))}
      {together && at !== null && (
        <GalleryViewer
          entries={entries}
          at={Math.min(at, entries.length - 1)}
          onIndex={setAt}
          onClose={() => setAt(null)}
          annotate={toComposer.actions}
        />
      )}
      {toComposer.annotator}
    </div>
  )
}
