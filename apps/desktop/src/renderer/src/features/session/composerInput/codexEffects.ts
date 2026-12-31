import type { ViewUpdate } from '@codemirror/view'

const active = new WeakMap<HTMLElement, HTMLCanvasElement>()

export function playCodexEffect(update: ViewUpdate) {
  const { state, view } = update
  const { head, empty } = state.selection.main
  if (!empty || !update.transactions.some(t => t.isUserEvent('input.type') || t.isUserEvent('input.paste'))) return
  const match = /(?:^|[^\p{L}\p{M}\p{N}\p{Cf}_])(swarm[ \u00a0]it|zerg[ \u00a0]it|megacook)$/iu.exec(
    state.sliceDoc(Math.max(0, head - 10), head),
  )
  if (!match || matchMedia('(prefers-reduced-motion: reduce)').matches) return
  const word = match[1].toLowerCase()
  const start = head - word.length
  const root = view.dom
  // Measure only after CodeMirror has finished updating its DOM.
  requestAnimationFrame(() => {
    if (!root.isConnected || view.state.doc.length < head || view.state.sliceDoc(start, head).toLowerCase() !== word)
      return
    const points = Array.from(word, (_, i) => {
      const a = view.coordsAtPos(start + i, 1),
        b = view.coordsAtPos(start + i + 1, -1)
      if (!a || !b) return null
      return { x: (a.left + b.left) / 2, y: (a.top + a.bottom) / 2 }
    })
    const anchor = points[0]
    if (!anchor) return
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    active.get(root)?.remove()
    active.set(root, canvas)
    const box = root.getBoundingClientRect()
    const left = box.left - 64,
      top = box.top - 64
    const width = box.width + 128,
      height = box.height + 128
    const scale = devicePixelRatio
    canvas.width = Math.ceil(width * scale)
    canvas.height = Math.ceil(height * scale)
    canvas.setAttribute('aria-hidden', 'true')
    canvas.style.cssText = `position:fixed;pointer-events:none;z-index:2147483646;left:${left}px;top:${top}px;width:${width}px;height:${height}px`
    document.body.append(canvas)
    ctx.scale(scale, scale)
    const began = performance.now()
    const swarm = word.startsWith('swarm'),
      cook = word === 'megacook'
    const indices = swarm ? [0, 1, 2, 3, 4, 6, 7] : cook ? [0, 1, 2, 3, 4, 5, 6, 7] : [0, 3, 5, 6]
    const frame = (now: number) => {
      const t = Math.max(0, (now - began) / 850)
      if (
        t >= 1 ||
        !canvas.isConnected ||
        !root.isConnected ||
        view.state.doc.length < head ||
        view.state.sliceDoc(start, head).toLowerCase() !== word
      ) {
        canvas.remove()
        return
      }
      ctx.clearRect(0, 0, width, height)
      indices.forEach((idx, i) => {
        const pt = points[idx]
        if (!pt) return
        const side = i % 2 ? 1 : -1
        const p = Math.max(0, (t - i * 0.016) / (1 - i * 0.016))
        const approach = Math.pow(Math.max(0, 1 - p * 1.7), 2)
        const c = ctx
        c.save()
        c.translate(pt.x - left, pt.y - top)
        c.globalAlpha = Math.min(1, p * 12, (1 - p) * 5)
        c.lineJoin = 'round'
        c.lineCap = 'round'
        if (swarm) {
          c.translate((i - 3) * 12 * approach, side * (5 + 39 * approach))
          if (p > 0.52) {
            c.strokeStyle = '#64daff'
            c.lineWidth = 1.6
            c.beginPath()
            c.arc(0, 0, 1 + (p - 0.52) * 21, 0, Math.PI * 2)
            c.stroke()
          }
          c.rotate((side < 0 ? Math.PI : 0) + (3 - i) * 0.18)
          const k = 1 - 0.28 * Math.exp(-Math.pow((p - 0.62) * 16, 2))
          c.scale(k, k)
          c.beginPath()
          c.moveTo(0, 0)
          for (const [x, y] of [
            [12, 8],
            [7, 9],
            [10, 15],
            [7, 16],
            [4, 10],
            [0, 14],
          ])
            c.lineTo(x, y)
          c.closePath()
          c.fillStyle = ['#5be3ff', '#b795ff', '#ff977c', '#7be9b0'][i % 4]
          c.strokeStyle = '#152037'
          c.lineWidth = 1.6
          c.stroke()
          c.fill()
        } else if (cook) {
          const heat = Math.sin(Math.PI * p)
          c.shadowBlur = 9
          c.shadowColor = '#ff5800'
          c.fillStyle = '#ff9a24'
          c.fillRect(-4, 8 + Math.sin(i + p * 15), 8, 2)
          c.strokeStyle = i % 2 ? '#ffb963' : '#ff7140'
          c.lineWidth = 1.8
          c.beginPath()
          for (let j = 0; j <= 16; j++) {
            c.lineTo(Math.sin(j * 0.36 - p * 9 + i) * 2, -6 - p * 13 - j * heat * (i % 2 ? 1.5 : 1))
          }
          c.stroke()
        } else {
          const dir = i < 2 ? 1 : -1
          c.translate(-dir * approach * 42, side * (9 + approach * 14 + Math.sin(p * 28)))
          c.scale(dir, 1)
          c.lineWidth = 1.6
          c.strokeStyle = '#cb77ff'
          for (const sign of [-1, 1]) {
            for (let j = -1; j <= 1; j++) {
              c.beginPath()
              c.moveTo(3 * j, 0)
              c.lineTo(3 * j - 2, sign * 5)
              c.lineTo(3 * j - 4 + Math.sin(p * 41 + j) * 2, sign * 7)
              c.stroke()
            }
            c.beginPath()
            c.moveTo(3, 0)
            c.quadraticCurveTo(6, sign * 7, 10, sign * 2)
            c.stroke()
          }
          c.fillStyle = '#692687'
          c.beginPath()
          c.ellipse(0, 0, 6, 3.6, 0, 0, Math.PI * 2)
          c.fill()
          c.stroke()
          c.fillStyle = '#bfff71'
          c.fillRect(2, -2, 2, 3)
        }
        c.restore()
      })
      requestAnimationFrame(frame)
    }
    frame(began)
  })
}
