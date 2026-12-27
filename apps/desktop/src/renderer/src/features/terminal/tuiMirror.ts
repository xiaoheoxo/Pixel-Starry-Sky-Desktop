import type { Terminal } from '@xterm/xterm'
import { rangesOf, subscribeKnown } from '@/ui/privacy/veil'
import { tuiFrame, type TuiFrame } from './tuiPrivacy'

export type TuiStatus = number | 'code' | 'unsafe'
type Row = Exclude<TuiFrame, string>['rows'][number]

/** xterm 按 ANSI 颜色、光标、选区把一行拆成 span。先核对行，再在脱离页面的副本上跨 span 替换。 */
function safeRow(source: Element, row: Row, fileLabel: string): Element | null {
  if (row.file) {
    const copy = source.cloneNode(false) as HTMLElement
    if (row.file === 'start') {
      copy.textContent = fileLabel
      copy.className = 'text-accent-fg'
    }
    return copy
  }
  const text = source.textContent ?? ''
  if (text.replaceAll('\u00a0', ' ').trimEnd() !== row.text.replaceAll('\u00a0', ' ').trimEnd()) return null
  const copy = source.cloneNode(true) as HTMLElement
  if (!row.ranges.length) return copy
  let at = 0
  for (const span of Array.from(copy.children)) {
    const original = span.textContent ?? ''
    const start = at
    at += original.length
    let pos = start
    const pieces: Node[] = []
    const keep = (end: number) => {
      if (end <= pos) return
      const part = span.cloneNode(false) as HTMLElement
      part.textContent = text.slice(pos, end)
      pieces.push(part)
    }
    for (const cut of row.ranges) {
      if (cut.start >= at || cut.end <= start) continue
      keep(cut.start)
      if (cut.start >= start && cut.to) {
        const mask = document.createElement('span')
        mask.className = cut.to === '~' ? 'text-accent-fg' : 'tui-mask'
        mask.textContent = cut.to
        pieces.push(mask)
      }
      pos = Math.min(at, cut.end)
    }
    if (pos === start) continue
    keep(at)
    if (span.classList.contains('xterm-cursor')) {
      span.textContent = ' '
      pieces.push(span)
    }
    span.replaceWith(...pieces)
  }
  return at === text.length ? copy : null
}

/** 只复制当前视口的行。原终端保持透明，鼠标、键盘、选区和协议照常走 xterm。
 * 不复制 IME、辅助文字或装饰层。切屏、重排时行与缓冲区对不上就留空，等下一次重画。 */
export function mountTuiMirror(term: Terminal, target: HTMLElement, fileLabel: string, report: (s: TuiStatus) => void) {
  const source = term.element?.querySelector('.xterm-rows')
  const owner = Array.from(term.element?.classList ?? []).find(c => c.startsWith('xterm-dom-renderer-owner-'))
  if (!source || !owner) {
    report('unsafe')
    return
  }
  target.classList.add(owner)
  const render = (): TuiStatus => {
    const frame = tuiFrame(term.buffer.active, term.rows, rangesOf)
    if (typeof frame === 'string') return frame
    const rows = source.cloneNode(false) as HTMLElement
    for (const [i, row] of frame.rows.entries()) {
      const original = source.children[i]
      const copy = original && safeRow(original, row, fileLabel)
      if (!copy) return 'unsafe'
      rows.append(copy)
    }
    target.replaceChildren(rows)
    return frame.count
  }
  const update = () => {
    let status: TuiStatus = 'unsafe'
    try {
      status = render()
    } finally {
      if (typeof status !== 'number') target.replaceChildren()
      report(status)
    }
  }
  // 包括只重画光标、链接或选区的帧，后两种不一定触发 onRender。
  const observer = new MutationObserver(update)
  observer.observe(source, { childList: true, subtree: true, attributes: true, characterData: true })
  const stop = subscribeKnown(update)
  update()
  return () => {
    stop()
    observer.disconnect()
    target.classList.remove(owner)
    target.replaceChildren()
  }
}
