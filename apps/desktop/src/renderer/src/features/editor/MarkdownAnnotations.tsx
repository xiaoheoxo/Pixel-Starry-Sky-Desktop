// Markdown 预览里选文字批注（docs/ui/feature-gaps-batch2.md §1）：选中文字浮出「批注」，写好存成会话的代码评论
// （session/reviewComments），输入框上方「N 条代码评论 · 交给 AI」和右栏「评论」页照旧列出、和 diff 评论一起发出。
// 批注过的块左边一条强调色竖线：悬停看内容，点开改 / 删
import { getPrivacy } from '@/ui/privacy/store'
import { originalSelection } from '@/ui/privacy/veil'
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { MessageSquarePlus, Trash2 } from 'lucide-react'
import { useI18n } from '@/i18n/I18nProvider'
import { tr } from '@/i18n/core'
import { cn, Popover } from '@/ui'
import type { DiffComment, DiffCommentsApi } from '@/ui/code/diffComments'
import { useEngineState } from '@/features/engine/store'
import { usePaneState } from '@/features/panes/store'
import { focusedTab, visibleTabs } from '@/features/panes/tree'
import { useReviewComments } from '@/features/session/reviewComments'
import { quotePath } from '@/features/session/quote'
import { tuiModeOf } from '@/features/session/tuiMode'
import { annotationSession, annotationsByLine, selectionAnnotation } from './markdownAnnotate'

/** 选中的文字：批注的 line / code，和「批注」按钮在 frame 里的位置 */
interface Picked {
  line: number
  code: string
  x: number
  y: number
}

/** 一条竖线：块的源码行和它在 frame 里的上下位置 */
interface Mark {
  line: number
  top: number
  height: number
}

/** 选区开头所在的块（带 data-line 的最里层）；开头落在块外（从页边拖进来）时取选区碰到的第一个块 */
function startBlock(range: Range, box: HTMLElement): HTMLElement | null {
  let node: Node = range.startContainer
  if (node.nodeType === Node.ELEMENT_NODE && range.startOffset < node.childNodes.length)
    node = node.childNodes[range.startOffset]!
  const hit = (node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>('[data-line]')
  if (hit && box.contains(hit)) return hit
  for (const el of box.querySelectorAll<HTMLElement>('[data-line]')) if (range.intersectsNode(el)) return el
  return null
}

/** 批注记的是原文：直播隐私模式换过的文字先还原 */
const rangeText = (range: Range): string => (getPrivacy().on ? originalSelection(range) : range.toString())

/** 当前选区落在预览内容（box）里、有字时：批注的 line / code，「批注」按钮放在选区末尾；没有时 null */
function pickSelection(box: HTMLElement, base: HTMLElement): Picked | null {
  const sel = getSelection()
  if (!sel || sel.isCollapsed || !sel.rangeCount) return null
  const range = sel.getRangeAt(0).cloneRange()
  if (!range.intersectsNode(box)) return null
  // 拖出了预览（拖到目录上）：只算预览里的那段
  if (!box.contains(range.startContainer)) range.setStart(box, 0)
  if (!box.contains(range.endContainer)) range.setEnd(box, box.childNodes.length)
  const found = selectionAnnotation(Number(startBlock(range, box)?.dataset.line), rangeText(range))
  if (!found) return null
  const rects = [...range.getClientRects()].filter(r => r.width > 0)
  const end = rects[rects.length - 1] ?? range.getBoundingClientRect()
  const b = base.getBoundingClientRect()
  return { ...found, x: Math.min(Math.max(end.right - b.left, 0), b.width), y: end.bottom - b.top }
}

/** 这一行的块：同一行号可能套了几层（列表和第一项、引用和里面的段落），取最里层 */
function blockAt(box: HTMLElement, line: number): HTMLElement | null {
  const all = box.querySelectorAll<HTMLElement>(`[data-line="${line}"]`)
  return all[all.length - 1] ?? null
}

/**
 * 预览里的批注层，放在 frame（预览那一栏，position: relative）里、content（渲染好的 Markdown）后面。
 * 交给哪个会话见 annotationSession；路径和编辑器「引用到输入框」一样用 quotePath
 */
export function MarkdownAnnotations({
  file,
  frame,
  content,
  text,
}: {
  file: { root: string; path: string }
  frame: RefObject<HTMLElement | null>
  content: RefObject<HTMLElement | null>
  text: string
}) {
  useI18n()
  const layout = usePaneState(s => s.layout)
  // 终端（TUI）模式的会话和窗格（PaneView）一样按列表里的记录认
  const sessionId = useEngineState(s =>
    annotationSession(
      focusedTab(layout),
      visibleTabs(layout),
      id => tuiModeOf(s.sessions.find(x => x.record.id === id)?.record) !== 'terminal',
    ),
  )
  const cwd = useEngineState(s => {
    if (!sessionId) return null
    const record = s.snapshots[sessionId]?.record ?? s.sessions.find(x => x.record.id === sessionId)?.record
    return record?.cwd ?? null
  })
  const path = quotePath(file, cwd)
  const { comments, api } = useReviewComments(sessionId)
  const byLine = useMemo(() => annotationsByLine(comments, path), [comments, path])
  const [picked, setPicked] = useState<Picked | null>(null)
  const [composing, setComposing] = useState(false)
  const composingRef = useRef(false)
  composingRef.current = composing
  const button = useRef<HTMLButtonElement>(null)
  const [marks, setMarks] = useState<Mark[]>([])

  // 竖线的位置：内容、批注变了，或内容高度变了（图片、公式、图表后到，栏宽变了）时重新量。
  // 用 useEffect：frame 是外层元素，挂载时它的 ref 在子组件的 layout effect 之后才接上
  useEffect(() => {
    const box = content.current,
      base = frame.current
    if (!box || !base) return
    const measure = (): void => {
      const top = base.getBoundingClientRect().top
      const next: Mark[] = []
      for (const line of byLine.keys()) {
        const r = blockAt(box, line)?.getBoundingClientRect()
        if (r) next.push({ line, top: r.top - top, height: r.height })
      }
      setMarks(next)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(box)
    return () => observer.disconnect()
  }, [byLine, text, content, frame])

  // 松开鼠标时看选区：落在预览内容里、有字就在选区末尾浮出「批注」；选区没了就收起
  useEffect(() => {
    const onUp = (): void => {
      const box = content.current,
        base = frame.current
      if (!composingRef.current && box && base) setPicked(pickSelection(box, base))
    }
    const onChange = (): void => {
      if (!composingRef.current && getSelection()?.isCollapsed !== false) setPicked(null)
    }
    document.addEventListener('mouseup', onUp)
    document.addEventListener('selectionchange', onChange)
    return () => {
      document.removeEventListener('mouseup', onUp)
      document.removeEventListener('selectionchange', onChange)
    }
  }, [content, frame])

  const close = (): void => {
    setComposing(false)
    setPicked(null)
  }

  return (
    <>
      {api && marks.map(m => <AnnotationMark key={m.line} mark={m} notes={byLine.get(m.line) ?? []} api={api} />)}
      {picked && (
        <span className="absolute z-[3]" style={{ left: picked.x, top: picked.y + 6 }}>
          <button
            ref={button}
            type="button"
            data-md-annotate
            aria-disabled={!api}
            aria-expanded={composing}
            title={api ? tr('review.annotate.hint') : tr('review.annotate.noSession')}
            // 不让点按钮清掉选区
            onMouseDown={e => e.preventDefault()}
            onClick={() => {
              // 浮出按钮后选区可能用键盘改过（Shift+End）：按现在的选区重算再写
              const box = content.current,
                base = frame.current
              if (!api || !box || !base) return
              const now = pickSelection(box, base)
              setPicked(now)
              if (now) setComposing(true)
            }}
            className={cn(
              'pop-in flex -translate-x-1/2 items-center gap-1 rounded-lg bg-primary px-2.5 py-1 text-meta font-medium whitespace-nowrap text-primary-fg shadow-menu',
              !api && 'opacity-50',
            )}
          >
            <MessageSquarePlus size={13} strokeWidth={1.5} />
            {tr('review.annotate.button')}
          </button>
          {api && (
            <Popover
              open={composing}
              onClose={close}
              anchor={button}
              role="dialog"
              aria-label={tr('review.annotate.button')}
              bare
              className="w-72 p-2"
            >
              <AnnotationEditor
                quote={picked.code}
                initial=""
                onSave={note => {
                  api.add({ path, line: picked.line, side: 'new', code: picked.code, text: note })
                  getSelection()?.removeAllRanges()
                  close()
                }}
                onCancel={close}
              />
            </Popover>
          )}
        </span>
      )}
    </>
  )
}

/** 块左边的竖线：悬停浮出批注内容，点开小框改 / 删 */
function AnnotationMark({ mark, notes, api }: { mark: Mark; notes: DiffComment[]; api: DiffCommentsApi }) {
  useI18n()
  const ref = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  return (
    <div
      data-md-annotation={mark.line}
      className="group/mark absolute left-[14px] z-[2] w-3 -translate-x-1/2"
      style={{ top: mark.top, height: mark.height }}
    >
      <button
        ref={ref}
        type="button"
        aria-label={tr('review.annotate.mark')}
        aria-expanded={open}
        onClick={() => setOpen(v => !v)}
        className="flex h-full w-full justify-center"
      >
        <span className="h-full w-[3px] rounded-full bg-accent transition-[width] duration-(--dur-fast) group-hover/mark:w-1" />
      </button>
      {!open && (
        <div className="pointer-events-none absolute top-0 left-full ml-1.5 hidden w-max max-w-[280px] flex-col gap-1 rounded-lg border border-line-card bg-popover px-2.5 py-1.5 text-meta break-words whitespace-pre-wrap text-fg shadow-menu group-hover/mark:flex">
          {notes.map(n => (
            <p key={n.id}>{n.text}</p>
          ))}
        </div>
      )}
      <Popover
        open={open}
        onClose={() => setOpen(false)}
        anchor={ref}
        side="right"
        offset={8}
        role="dialog"
        aria-label={tr('review.annotate.dialog')}
        bare
        className="flex w-72 flex-col gap-3 p-2"
      >
        {notes.map((n, i) => (
          <AnnotationEditor
            key={n.id}
            quote={n.code}
            initial={n.text}
            autoFocus={i === 0}
            onSave={note => {
              api.update(n.id, note)
              setOpen(false)
            }}
            onCancel={() => setOpen(false)}
            onDelete={() => {
              api.remove(n.id)
              if (notes.length === 1) setOpen(false)
            }}
          />
        ))}
      </Popover>
    </div>
  )
}

/** 批注小框：上面一行灰字是批注的原文，回车保存、Shift+回车换行、Esc 取消；改的时候多一个「删除」 */
function AnnotationEditor({
  quote,
  initial,
  autoFocus = true,
  onSave,
  onCancel,
  onDelete,
}: {
  quote: string
  initial: string
  autoFocus?: boolean
  onSave: (text: string) => void
  onCancel: () => void
  onDelete?: () => void
}) {
  useI18n()
  const [text, setText] = useState(initial)
  const input = useRef<HTMLTextAreaElement>(null)
  // 打开就聚焦，光标放到末尾（改已有的批注时接着写）
  useEffect(() => {
    const el = input.current
    if (!autoFocus || !el) return
    el.focus()
    el.setSelectionRange(el.value.length, el.value.length)
  }, [autoFocus])
  const save = (): void => {
    if (text.trim()) onSave(text.trim())
  }
  return (
    <div data-md-annotation-editor className="flex flex-col gap-1.5">
      {quote && (
        <p className="line-clamp-2 border-l-2 border-line-strong pl-2 text-meta break-words text-fg-muted">{quote}</p>
      )}
      <textarea
        ref={input}
        rows={2}
        value={text}
        placeholder={tr('review.annotate.placeholder')}
        aria-label={tr('review.annotate.button')}
        onChange={e => setText(e.target.value)}
        onKeyDown={e => {
          if (e.nativeEvent.isComposing) return
          if (e.key === 'Enter' && !e.shiftKey && !e.altKey) {
            e.preventDefault()
            save()
          } else if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            onCancel()
          }
        }}
        className="w-full resize-y rounded-md border border-line bg-app px-2 py-1.5 text-list text-fg outline-none placeholder:text-fg-faint focus:border-line-strong"
      />
      <div className="flex items-center gap-1.5">
        {onDelete && (
          <button
            type="button"
            onClick={onDelete}
            className="press inline-flex items-center gap-1 rounded-md px-2 py-1 text-meta text-fg-muted hover:bg-hover hover:text-danger"
          >
            <Trash2 size={12} strokeWidth={1.5} />
            {tr('review.delete')}
          </button>
        )}
        <button
          type="button"
          onClick={onCancel}
          className="press ml-auto rounded-md px-2.5 py-1 text-meta text-fg-secondary hover:bg-hover"
        >
          {tr('review.cancel')}
        </button>
        <button
          type="button"
          disabled={!text.trim()}
          onClick={save}
          className="press rounded-md bg-accent px-2.5 py-1 text-meta text-accent-on disabled:opacity-50"
        >
          {tr('review.save')}
        </button>
      </div>
    </div>
  )
}
