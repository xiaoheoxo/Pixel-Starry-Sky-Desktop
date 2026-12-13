import { describe, expect, it } from 'vitest'
import type { DiffComment } from '@/ui/code/diffComments'
import { fileTab, NEW_TAB_PREFIX } from '@/features/panes/tree'
import {
  ANNOTATION_QUOTE_MAX,
  annotationSession,
  annotationsByLine,
  jumpsToSource,
  selectionAnnotation,
} from './markdownAnnotate'

describe('Markdown 预览选区 → 批注', () => {
  it('line 取选区开头所在块的行号，code 是选中的原文，跨块的换行合成空格', () => {
    expect(selectionAnnotation(12, '  第一段的后半句\n\n第二段  开头 ')).toEqual({
      line: 12,
      code: '第一段的后半句 第二段 开头',
    })
  })

  it('超过 200 字截断加「…」，不切坏表情', () => {
    const long = '😀'.repeat(ANNOTATION_QUOTE_MAX + 5)
    const got = selectionAnnotation(3, long)!
    expect(Array.from(got.code)).toHaveLength(ANNOTATION_QUOTE_MAX + 1)
    expect(got.code.endsWith('😀…')).toBe(true)
    expect(selectionAnnotation(3, 'a'.repeat(ANNOTATION_QUOTE_MAX))!.code).toBe('a'.repeat(ANNOTATION_QUOTE_MAX))
  })

  it('没选到字、开头不在带行号的块里时不给批注', () => {
    expect(selectionAnnotation(5, ' \n\t ')).toBeNull()
    expect(selectionAnnotation(null, '文字')).toBeNull()
    expect(selectionAnnotation(undefined, '文字')).toBeNull()
    expect(selectionAnnotation(Number(undefined), '文字')).toBeNull()
    expect(selectionAnnotation(0, '文字')).toBeNull()
  })
})

describe('批注按块分组', () => {
  const c = (id: string, path: string, line: number, side: 'new' | 'old' = 'new'): DiffComment => ({
    id,
    path,
    line,
    side,
    code: '',
    text: id,
  })

  it('只取这个文件新版的评论，按行号排好，同一块的放一起', () => {
    const byLine = annotationsByLine(
      [
        c('b', 'docs/a.md', 9),
        c('a', 'docs/a.md', 3),
        c('x', 'docs/b.md', 3),
        c('old', 'docs/a.md', 3, 'old'),
        c('b2', 'docs/a.md', 9),
      ],
      'docs/a.md',
    )
    expect([...byLine.keys()]).toEqual([3, 9])
    expect(byLine.get(9)!.map(x => x.id)).toEqual(['b', 'b2'])
    expect(byLine.get(3)!.map(x => x.id)).toEqual(['a'])
  })
})

describe('批注交给哪个会话', () => {
  const file = fileTab({ projectId: 'p1' }, 'docs/a.md')
  const draft = NEW_TAB_PREFIX + 'abc'
  const any = (): boolean => true

  it('焦点在会话标签上就是它', () => {
    expect(annotationSession('s1', ['s1', file], any)).toBe('s1')
  })

  it('焦点在文件标签上时用同屏显示着的会话，没有就是 null', () => {
    expect(annotationSession(file, [file, draft, 's2'], any)).toBe('s2')
    expect(annotationSession(file, [file, draft], any)).toBeNull()
  })

  it('焦点在还没开始的新对话上、或没有标签时不给', () => {
    expect(annotationSession(draft, [draft, 's2'], any)).toBeNull()
    expect(annotationSession(null, [], any)).toBeNull()
  })

  it('终端（TUI）模式的会话没有「交给 AI」那一条：焦点在它上面时不给，文件标签找会话时跳过它', () => {
    const ui = (id: string): boolean => id !== 'tui'
    expect(annotationSession('tui', ['tui', 's2', file], ui)).toBeNull()
    expect(annotationSession(file, ['tui', 's2', file], ui)).toBe('s2')
    expect(annotationSession(file, ['tui', file], ui)).toBeNull()
  })
})

describe('预览里双击', () => {
  it('普通双击 / 三击留给选字批注，按住 Ctrl（Mac 上 ⌘）才跳到源码', () => {
    expect(jumpsToSource({ ctrlKey: false, metaKey: false })).toBe(false)
    expect(jumpsToSource({ ctrlKey: true, metaKey: false })).toBe(true)
    expect(jumpsToSource({ ctrlKey: false, metaKey: true })).toBe(true)
  })
})
