import { useLayoutEffect, useRef, type ReactNode } from 'react'

const key = 'pixelsky.editor.panelToolbar'
type Point = { x: number; y: number }

function readPosition(): Point | null {
  try {
    const p = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) return p
  } catch {
    // 存储不可用时保留默认位置。
  }
  return null
}

export function FileToolbar({ movable, children }: { movable: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const tools = ref.current
    const editor = tools?.closest<HTMLElement>('[data-file-editor]')
    if (!movable || !tools || !editor) return

    let position = readPosition()
    let offset = { x: 0, y: 0 }
    let drag: (Point & { id: number }) | null = null

    // 位置按剩余可移动距离的比例保存。用 translate 保留工具栏原来的布局占位。
    const place = (event?: PointerEvent) => {
      const area = editor.getBoundingClientRect()
      const box = tools.getBoundingClientRect()
      if (!box.width || !area.width || !area.height) return
      const width = Math.max(0, area.width - box.width)
      const height = Math.max(0, area.height - box.height)
      if (event && drag) {
        position = toolbarPosition(event.clientX - drag.x - area.left, event.clientY - drag.y - area.top, width, height)
      }
      if (!position) return
      offset = {
        x: offset.x + area.left + width * position.x - box.left,
        y: offset.y + area.top + height * position.y - box.top,
      }
      tools.style.translate = `${offset.x}px ${offset.y}px`
      tools.dataset.floating = ''
    }
    const start = (e: PointerEvent) => {
      if (e.button !== 1 || drag) return
      e.preventDefault()
      e.stopPropagation()
      const box = tools.getBoundingClientRect()
      drag = { id: e.pointerId, x: e.clientX - box.left, y: e.clientY - box.top }
      tools.setPointerCapture(e.pointerId)
    }
    const finish = () => {
      if (!drag) return
      const { id } = drag
      drag = null
      if (tools.hasPointerCapture(id)) tools.releasePointerCapture(id)
      if (position) {
        try {
          localStorage.setItem(key, JSON.stringify(position))
        } catch {
          // 仍可在当前文件内拖动。
        }
      }
    }
    const move = (e: PointerEvent) => {
      if (drag?.id !== e.pointerId) return
      if (!(e.buttons & 4)) return finish()
      place(e)
    }
    const stop = (e: PointerEvent) => {
      if (drag?.id === e.pointerId) finish()
    }
    const preventMiddle = (e: MouseEvent) => {
      if (e.button === 1) e.preventDefault()
    }
    const events = new AbortController()
    const options = { capture: true, signal: events.signal }
    tools.addEventListener('pointerdown', start, options)
    tools.addEventListener('pointermove', move, options)
    tools.addEventListener('pointerup', stop, options)
    tools.addEventListener('pointercancel', stop, options)
    tools.addEventListener('lostpointercapture', stop, options)
    tools.addEventListener('auxclick', preventMiddle, options)
    window.addEventListener('blur', finish, options)
    const observer = new ResizeObserver(() => place())
    observer.observe(editor)
    observer.observe(tools)
    if (tools.parentElement) observer.observe(tools.parentElement)
    place()
    return () => {
      events.abort()
      observer.disconnect()
      finish()
      tools.style.translate = ''
      delete tools.dataset.floating
    }
  }, [movable])

  return (
    <div
      ref={ref}
      className="ml-auto flex max-w-full shrink-0 flex-wrap items-center gap-1 data-floating:z-40 data-floating:rounded-md data-floating:bg-popover data-floating:opacity-100! data-floating:shadow-sm"
    >
      {children}
    </div>
  )
}

export function toolbarPosition(x: number, y: number, width: number, height: number): Point {
  const fraction = (value: number, range: number) => (range > 0 ? Math.min(1, Math.max(0, value / range)) : 0)
  return { x: fraction(x, width), y: fraction(y, height) }
}
