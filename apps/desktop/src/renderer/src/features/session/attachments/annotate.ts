// 截图标注的图形和绘制（docs/ui/rewind-fork-sidechat.md §6，马赛克见 docs/ui/feature-gaps-batch1.md §1）：纯数据 + 画到 canvas 上，坐标都是图片像素
export type Tool = 'box' | 'arrow' | 'text' | 'mosaic'
export type Size = 'small' | 'medium' | 'large'

/** 画进图片里的颜色：设计变量 --annotate-*（深浅主题一样，因为是图片内容） */
export const COLOR_NAMES = ['red', 'orange', 'yellow', 'blue'] as const
export type ColorName = (typeof COLOR_NAMES)[number]

export const colorVar = (name: ColorName | 'outline'): string => `var(--annotate-${name})`

/** canvas 不认 var()，画之前取出实际颜色 */
function resolve(name: ColorName | 'outline'): string {
  return getComputedStyle(document.documentElement).getPropertyValue(`--annotate-${name}`).trim() || 'red'
}

export type Shape =
  | { kind: 'box' | 'arrow' | 'mosaic'; x1: number; y1: number; x2: number; y2: number; color: ColorName; size: Size }
  | { kind: 'text'; x: number; y: number; text: string; color: ColorName; size: Size }

/** 线宽随图片大小：小图细、大截图粗一些 */
export function lineWidth(width: number, height: number, size: Size): number {
  const base = Math.max(2, Math.round(Math.min(width, height) / 320))
  return base * (size === 'small' ? 1 : size === 'medium' ? 2 : 3)
}

export function fontSize(width: number, height: number, size: Size): number {
  return lineWidth(width, height, size) * 6 + 8
}

/** 太小的框 / 箭头（误点）不算 */
export function tooSmall(shape: Shape): boolean {
  return shape.kind !== 'text' && Math.hypot(shape.x2 - shape.x1, shape.y2 - shape.y1) < 4
}

/** 马赛克的块边长：跟着粗细档位，最小 8px */
export function mosaicBlock(width: number, height: number, size: Size): number {
  return Math.max(8, lineWidth(width, height, size) * 4)
}

/**
 * 把 RGBA 像素按 block × block 的块换成块内平均色（就地改）。w、h 是这块数据的宽高；
 * 写回的是同一份数据，原像素不留
 */
export function pixelate(data: Uint8ClampedArray, w: number, h: number, block: number): void {
  for (let by = 0; by < h; by += block)
    for (let bx = 0; bx < w; bx += block) {
      const ex = Math.min(bx + block, w),
        ey = Math.min(by + block, h)
      const sum = [0, 0, 0, 0]
      for (let y = by; y < ey; y++)
        for (let x = bx; x < ex; x++) {
          const i = (y * w + x) * 4
          for (let c = 0; c < 4; c++) sum[c] += data[i + c]
        }
      const n = (ex - bx) * (ey - by)
      const avg = sum.map(v => Math.round(v / n))
      for (let y = by; y < ey; y++)
        for (let x = bx; x < ex; x++) {
          const i = (y * w + x) * 4
          for (let c = 0; c < 4; c++) data[i + c] = avg[c]
        }
    }
}

function drawMosaic(
  ctx: CanvasRenderingContext2D,
  s: { x1: number; y1: number; x2: number; y2: number; size: Size },
  width: number,
  height: number,
): void {
  const x = Math.max(0, Math.floor(Math.min(s.x1, s.x2))),
    y = Math.max(0, Math.floor(Math.min(s.y1, s.y2)))
  const w = Math.min(width, Math.ceil(Math.max(s.x1, s.x2))) - x,
    h = Math.min(height, Math.ceil(Math.max(s.y1, s.y2))) - y
  if (w <= 0 || h <= 0) return
  const image = ctx.getImageData(x, y, w, h)
  pixelate(image.data, w, h, mosaicBlock(width, height, s.size))
  ctx.putImageData(image, x, y)
}

export function drawShapes(ctx: CanvasRenderingContext2D, shapes: Shape[], width: number, height: number): void {
  for (const s of shapes) {
    if (s.kind === 'mosaic') {
      drawMosaic(ctx, s, width, height)
      continue
    }
    const color = resolve(s.color)
    ctx.strokeStyle = color
    ctx.fillStyle = color
    ctx.lineJoin = 'round'
    ctx.lineCap = 'round'
    if (s.kind === 'text') {
      const px = fontSize(width, height, s.size)
      ctx.font = `600 ${px}px system-ui, sans-serif`
      ctx.textBaseline = 'top'
      // 白色描边，深浅背景上都看得清
      ctx.lineWidth = Math.max(2, px / 6)
      ctx.strokeStyle = resolve('outline')
      ctx.strokeText(s.text, s.x, s.y)
      ctx.fillText(s.text, s.x, s.y)
      continue
    }
    const w = lineWidth(width, height, s.size)
    ctx.lineWidth = w
    if (s.kind === 'box') {
      ctx.strokeRect(Math.min(s.x1, s.x2), Math.min(s.y1, s.y2), Math.abs(s.x2 - s.x1), Math.abs(s.y2 - s.y1))
      continue
    }
    const angle = Math.atan2(s.y2 - s.y1, s.x2 - s.x1)
    const head = w * 4 + 6
    ctx.beginPath()
    ctx.moveTo(s.x1, s.y1)
    ctx.lineTo(s.x2 - Math.cos(angle) * head * 0.6, s.y2 - Math.sin(angle) * head * 0.6)
    ctx.stroke()
    ctx.beginPath()
    ctx.moveTo(s.x2, s.y2)
    ctx.lineTo(s.x2 - head * Math.cos(angle - Math.PI / 7), s.y2 - head * Math.sin(angle - Math.PI / 7))
    ctx.lineTo(s.x2 - head * Math.cos(angle + Math.PI / 7), s.y2 - head * Math.sin(angle + Math.PI / 7))
    ctx.closePath()
    ctx.fill()
  }
}
