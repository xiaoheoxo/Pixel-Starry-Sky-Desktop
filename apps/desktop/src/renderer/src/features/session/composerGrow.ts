// 输入框用到才长高（docs/ui/composer-grow.md）：什么时候收成一行
export function composerCollapsed(s: {
  /** 极简模式：输入行另有排法，不收 */
  minimal: boolean
  /** 焦点在输入框卡片里（或它弹出的菜单、对话框里） */
  focused: boolean
  text: string
  /** 用户拖过的高度；null 是没拖过 */
  composerHeight: number | null
  /** 设置里关了自动高度：高度固定，不收 */
  autoHeight: boolean
  /** 正在往输入框里拖文件 */
  dragging: boolean
  /** 正在读附件 / 上传 */
  reading: boolean
}): boolean {
  return (
    s.autoHeight && !s.minimal && !s.focused && !s.text.trim() && s.composerHeight === null && !s.dragging && !s.reading
  )
}
