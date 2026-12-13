// Markdown 预览里选文字批注（docs/ui/feature-gaps-batch2.md §1）：选区换算、批注按块分组、交给哪个会话。纯函数
import type { DiffComment } from '@/ui/code/diffComments'
import { isFileTab, isNewTab } from '@/features/panes/tree'

/** 批注里存的原文最多这么多字，再长截断加「…」 */
export const ANNOTATION_QUOTE_MAX = 200

/**
 * 选区 → 一条批注的 line / code：line 是选区开头所在块的源码起始行（块上的 data-line），
 * code 是选中的原文，空白合成一个空格（拼进消息时是一行），超过 200 字截断加「…」（按字算，不切坏表情）。
 * 选区里没有字、开头不在带行号的块里时 null
 */
export function selectionAnnotation(
  startLine: number | null | undefined,
  selected: string,
): { line: number; code: string } | null {
  if (typeof startLine !== 'number' || !Number.isInteger(startLine) || startLine < 1) return null
  const text = selected.replace(/\s+/g, ' ').trim()
  if (!text) return null
  const chars = Array.from(text)
  const code = chars.length > ANNOTATION_QUOTE_MAX ? chars.slice(0, ANNOTATION_QUOTE_MAX).join('') + '…' : text
  return { line: startLine, code }
}

/** 这个文件的批注按块（源码行）分组，行号从小到大；删掉的行（side 为 old）是 diff 里旧文件的，不算 */
export function annotationsByLine(comments: readonly DiffComment[], path: string): Map<number, DiffComment[]> {
  const byLine = new Map<number, DiffComment[]>()
  for (const c of [...comments].sort((a, b) => a.line - b.line)) {
    if (c.path !== path || c.side !== 'new') continue
    byLine.set(c.line, [...(byLine.get(c.line) ?? []), c])
  }
  return byLine
}

/**
 * 批注交给哪个会话：焦点在会话标签上就是它（和右栏「评论」页同一个）；
 * 焦点在文件标签上（预览开在中间的标签里）时用同屏另一个窗格里显示着的会话；都没有时 null（「批注」按钮灰掉）。
 * usable 为 false 的（终端 TUI 模式，没有「N 条评论 · 交给 AI」那一条）不算，同 session/composerTarget
 */
export function annotationSession(
  focused: string | null,
  visible: readonly string[],
  usable: (id: string) => boolean,
): string | null {
  const isSession = (tab: string): boolean => !isFileTab(tab) && !isNewTab(tab) && usable(tab)
  if (focused && !isFileTab(focused)) return isSession(focused) ? focused : null
  return visible.find(isSession) ?? null
}

/** 预览里双击：能选字批注后，普通双击 / 三击是选字，按住 Ctrl（Mac 上 ⌘）双击才跳到源码那一行 */
export const jumpsToSource = (e: { ctrlKey: boolean; metaKey: boolean }): boolean => e.ctrlKey || e.metaKey
