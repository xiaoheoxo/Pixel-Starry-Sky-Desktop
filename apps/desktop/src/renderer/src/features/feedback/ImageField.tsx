// 反馈里的截图：粘贴、拖入或选择文件，最多 FEEDBACK_LIMITS.images 张；点图片可标注（复用输入框的图片附件组件）。
// 其余文件（docs/ui/feedback-files.md）：拖入、粘贴、点「添加文件」，最多 FEEDBACK_LIMITS.files 个，读好内容按原样发送
import { useEffect, useRef, useState, type DragEvent } from 'react'
import { ImagePlus, Paperclip, X } from 'lucide-react'
import type { ImageAttachment } from '@pixelsky/protocol'
import { useI18n } from '@/i18n/I18nProvider'
import { tr } from '@/i18n/core'
import { cn } from '@/ui'
import { ImageAttachments } from '@/features/session/attachments/ImageAttachments'
import { isImageFile } from '@/features/session/attachments/files'
import { readImage } from '@/features/session/attachments/images'
import {
  FEEDBACK_LIMITS,
  blockedFeedbackFile,
  type FeedbackFileInput,
  type FeedbackImageInput,
} from '../../../../shared/types/feedback'
import { loadDraftFiles, loadDraftImages, saveDraftFiles, saveDraftImages, type DraftFile } from './draft'
import { errorText, sizeText } from './logic'

const MB = 1024 * 1024
let fileSeq = 0

/** 加文件前的检查：可执行文件、超过个数、超过大小；existing 是已有的（含正在读的）。没问题返回 null */
export function fileProblem(list: readonly { name: string; size: number }[], existing: number): string | null {
  const blocked = list.find(file => blockedFeedbackFile(file.name))
  if (blocked) return tr('feedback.limit.fileBlocked', { p0: blocked.name })
  if (existing + list.length > FEEDBACK_LIMITS.files) return tr('feedback.limit.files', { p0: FEEDBACK_LIMITS.files })
  const big = list.find(file => file.size > FEEDBACK_LIMITS.fileBytes)
  return big ? tr('feedback.limit.fileSize', { p0: big.name, p1: FEEDBACK_LIMITS.fileBytes / MB }) : null
}

/** 读成 base64（不带 data: 前缀）；文件夹、读不了的报错 */
function readFile(file: File): Promise<DraftFile> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const url = String(reader.result)
      resolve({
        id: `fbf-${Date.now()}-${fileSeq++}`,
        name: file.name || 'file',
        size: file.size,
        data: url.slice(url.indexOf(',') + 1),
      })
    }
    reader.onerror = () => reject(new Error(tr('feedback.attach.readFailed', { p0: file.name })))
    reader.readAsDataURL(file)
  })
}

export interface FeedbackImages {
  images: ImageAttachment[]
  files: DraftFile[]
  error: string | null
  dragging: boolean
  add: (files: File[]) => void
  addFiles: (files: File[]) => void
  remove: (id: string) => void
  removeFile: (id: string) => void
  replace: (id: string, next: ImageAttachment) => void
  clear: () => void
  /** 表单根元素的 onPaste：剪贴板里有图片就收进来 */
  onPaste: (event: React.ClipboardEvent) => void
  /** 表单根元素接收拖放，截图区域负责显示拖入状态，避免嵌套处理重复添加 */
  onDragEnter: (event: DragEvent) => void
  onDragOver: (event: DragEvent) => void
  onDragLeave: (event: DragEvent) => void
  onDrop: (event: DragEvent) => void
}

// 支持的图片，加上 MIME 是 image/* 但格式不支持的（如 SVG）：后者交给 readImage 报「图片类型不对」，不悄悄忽略
const acceptable = (file: File): boolean => isImageFile(file) || file.type.startsWith('image/')

/**
 * draftEmail：新反馈表单传账号，图片跟草稿一起留在内存里，关掉再打开还在；回复框不传。
 * locked：提交中，粘贴、拖入、选择的图片都不收
 */
export function useFeedbackImages(draftEmail?: string, locked = false): FeedbackImages {
  const [images, setImages] = useState<ImageAttachment[]>(() => (draftEmail ? loadDraftImages(draftEmail) : []))
  useEffect(() => {
    if (draftEmail) saveDraftImages(draftEmail, images)
  }, [draftEmail, images])
  const [files, setFiles] = useState<DraftFile[]>(() => (draftEmail ? loadDraftFiles(draftEmail) : []))
  useEffect(() => {
    if (draftEmail) saveDraftFiles(draftEmail, files)
  }, [draftEmail, files])
  const [error, setError] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)
  const dragDepth = useRef(0)
  const count = useRef(0)
  const pending = useRef(0)
  count.current = images.length
  const add = (files: File[]): void => {
    const list = files.filter(acceptable)
    if (locked || !list.length) return
    if (count.current + pending.current + list.length > FEEDBACK_LIMITS.images) {
      setError(tr('feedback.limit.images', { p0: FEEDBACK_LIMITS.images }))
      return
    }
    setError(null)
    pending.current += list.length
    Promise.all(list.map(readImage)).then(
      loaded => {
        pending.current -= list.length
        count.current += loaded.length
        setImages(current => [...current, ...loaded])
      },
      (e: unknown) => {
        pending.current -= list.length
        setError(errorText(e))
      },
    )
  }
  const fileCount = useRef(0)
  const filesPending = useRef(0)
  fileCount.current = files.length
  const addFiles = (list: File[]): void => {
    if (locked || !list.length) return
    const problem = fileProblem(list, fileCount.current + filesPending.current)
    if (problem) return setError(problem)
    setError(null)
    filesPending.current += list.length
    Promise.all(list.map(readFile)).then(
      loaded => {
        filesPending.current -= list.length
        fileCount.current += loaded.length
        setFiles(current => [...current, ...loaded])
      },
      (e: unknown) => {
        filesPending.current -= list.length
        setError(errorText(e))
      },
    )
  }
  /** 粘贴、拖进来的：图片按截图收，其余按文件收 */
  const addAny = (list: File[]): void => {
    add(list.filter(acceptable))
    addFiles(list.filter(file => !acceptable(file)))
  }
  return {
    images,
    files,
    error,
    dragging,
    add,
    addFiles,
    removeFile: id => setFiles(current => current.filter(f => f.id !== id)),
    remove: id => setImages(current => current.filter(i => i.id !== id)),
    replace: (id, next) => setImages(current => current.map(i => (i.id === id ? next : i))),
    clear: () => {
      setImages([])
      setFiles([])
      setError(null)
    },
    onPaste: event => {
      const pasted = [...event.clipboardData.files]
      if (!pasted.length) return
      event.preventDefault()
      addAny(pasted)
    },
    onDragEnter: event => {
      if (!event.dataTransfer.types.includes('Files')) return
      event.preventDefault()
      dragDepth.current++
      setDragging(true)
    },
    onDragOver: event => {
      if (!event.dataTransfer.types.includes('Files')) return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'copy'
    },
    onDragLeave: () => {
      dragDepth.current = Math.max(0, dragDepth.current - 1)
      if (!dragDepth.current) setDragging(false)
    },
    onDrop: event => {
      if (!event.dataTransfer.types.includes('Files')) return
      event.preventDefault()
      event.stopPropagation()
      dragDepth.current = 0
      setDragging(false)
      addAny([...event.dataTransfer.files])
    },
  }
}

export const toImageInputs = (images: ImageAttachment[]): FeedbackImageInput[] =>
  images.map(i => ({ name: i.name, mediaType: i.mediaType, data: i.dataBase64 }))

export const toFileInputs = (files: DraftFile[]): FeedbackFileInput[] =>
  files.map(f => ({ name: f.name, data: f.data }))

export function ImageField({ state, hint = true }: { state: FeedbackImages; hint?: boolean }) {
  useI18n()
  const input = useRef<HTMLInputElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const full = state.images.length >= FEEDBACK_LIMITS.images
  return (
    <div
      data-feedback-images
      className={cn('rounded-md', state.dragging && 'bg-accent-soft outline-2 outline-dashed outline-accent')}
    >
      {hint && (
        <p className="mb-2 text-meta text-fg-muted">
          <span className="font-medium text-fg">{tr('feedback.attach.images')}</span>{' '}
          {tr('feedback.attach.imagesHint', { p0: FEEDBACK_LIMITS.images })}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {state.images.length > 0 && (
          <ImageAttachments images={state.images} onRemove={state.remove} onReplace={state.replace} />
        )}
        {!full && (
          <button
            type="button"
            aria-label={tr('feedback.attach.addImage')}
            title={tr('feedback.attach.addImage')}
            onClick={() => input.current?.click()}
            className="press flex size-10 items-center justify-center rounded-md border border-dashed border-line-strong text-fg-muted hover:bg-hover hover:text-fg"
          >
            <ImagePlus size={16} strokeWidth={1.5} />
          </button>
        )}
        <input
          ref={input}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          multiple
          hidden
          onChange={e => {
            state.add([...(e.target.files ?? [])])
            e.target.value = ''
          }}
        />
      </div>
      <div data-feedback-files className="mt-3">
        {hint && (
          <p className="mb-2 text-meta text-fg-muted">
            <span className="font-medium text-fg">{tr('feedback.attach.files')}</span>{' '}
            {tr('feedback.attach.filesHint', { p0: FEEDBACK_LIMITS.files, p1: FEEDBACK_LIMITS.fileBytes / MB })}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          {state.files.map(f => (
            <span
              key={f.id}
              data-feedback-file
              className="inline-flex h-8 max-w-full min-w-0 items-center gap-1.5 rounded-md border border-line bg-surface pr-1 pl-2 text-meta text-fg-secondary"
            >
              <Paperclip size={13} strokeWidth={1.5} className="shrink-0" />
              <span className="min-w-0 truncate" title={f.name}>
                {f.name}
              </span>
              <span className="shrink-0 text-fg-faint tabular-nums">{sizeText(f.size)}</span>
              <button
                type="button"
                aria-label={tr('feedback.attach.removeFile', { p0: f.name })}
                title={tr('feedback.attach.removeFile', { p0: f.name })}
                onClick={() => state.removeFile(f.id)}
                className="press flex size-6 shrink-0 items-center justify-center rounded-sm text-fg-muted hover:bg-hover hover:text-fg"
              >
                <X size={13} strokeWidth={1.5} />
              </button>
            </span>
          ))}
          {state.files.length < FEEDBACK_LIMITS.files && (
            <button
              type="button"
              data-feedback-add-file
              onClick={() => fileInput.current?.click()}
              className="press inline-flex h-8 items-center gap-1.5 rounded-md border border-dashed border-line-strong px-2.5 text-meta text-fg-muted hover:bg-hover hover:text-fg"
            >
              <Paperclip size={14} strokeWidth={1.5} />
              {tr('feedback.attach.addFile')}
            </button>
          )}
          <input
            ref={fileInput}
            type="file"
            multiple
            hidden
            onChange={e => {
              state.addFiles([...(e.target.files ?? [])])
              e.target.value = ''
            }}
          />
        </div>
      </div>
      {state.error && <p className="selectable mt-1.5 text-meta text-danger">{state.error}</p>}
    </div>
  )
}
