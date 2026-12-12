/** 当像素图放大的最长边上限：图片本身最长边不超过它才按整数倍放大（docs/ui/chat-images.md §2） */
export const PIXEL_ART_MAX = 64

/**
 * 小图（像素材质、图标）放大的整数倍数：最长边 ≤ 64 时放大到不超过 box，至少 1 倍；
 * 不是小图（或量不出尺寸）返回 null，按原来的样子显示
 */
export function pixelScale(width: number, height: number, box = 96): number | null {
  const side = Math.max(width, height)
  if (!(side > 0) || side > PIXEL_ART_MAX) return null
  return Math.max(1, Math.floor(box / side))
}
