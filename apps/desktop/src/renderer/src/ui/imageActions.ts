import { Copy, Download, ZoomIn } from 'lucide-react'
import { tr } from '@/i18n/core'
import { safeFileName } from '../../../shared/safeFileName'
import type { MenuAction } from './ActionMenu'

type Toast = (message: string) => void

/** 用已加载的原图生成 PNG，不带缩略图的裁切、缩放和背景。 */
async function imagePng(img: HTMLImageElement): Promise<Blob> {
  const canvas = document.createElement('canvas')
  canvas.width = img.naturalWidth
  canvas.height = img.naturalHeight
  const ctx = canvas.getContext('2d')
  if (!ctx || !canvas.width || !canvas.height) throw new Error(tr('composer.attachment.readError'))
  ctx.drawImage(img, 0, 0)
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
  if (!blob) throw new Error(tr('composer.attachment.readError'))
  return blob
}

export async function copyImage(img: HTMLImageElement, toast: Toast): Promise<void> {
  try {
    const blob = await imagePng(img)
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
    toast(tr('imageViewer.copied'))
  } catch (error) {
    toast(tr('imageViewer.copyFailed', { error: error instanceof Error ? error.message : String(error) }))
  }
}

async function savePng(img: HTMLImageElement, name: string, toast: Toast): Promise<void> {
  try {
    const blob = await imagePng(img)
    const link = document.createElement('a')
    const stem = name.replace(/\.(png|jpe?g|webp|gif|bmp|ico|avif|svg)$/i, '')
    link.download = `${safeFileName(stem, 80, 'image')}.png`
    link.href = URL.createObjectURL(blob)
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(link.href), 1000)
  } catch (error) {
    toast(tr('imageViewer.saveFailed', { error: error instanceof Error ? error.message : String(error) }))
  }
}

export function imageMenuActions(
  img: HTMLImageElement,
  toast: Toast,
  preview?: () => void,
  name = img.alt,
): MenuAction[] {
  const disabled = !img.complete || !img.naturalWidth || !img.naturalHeight
  return [
    { label: tr('imageViewer.copy'), icon: Copy, disabled, run: () => void copyImage(img, toast) },
    ...(preview ? [{ label: tr('composer.attachment.preview'), icon: ZoomIn, disabled, run: preview }] : []),
    { label: tr('imageViewer.savePng'), icon: Download, disabled, run: () => void savePng(img, name, toast) },
  ]
}
