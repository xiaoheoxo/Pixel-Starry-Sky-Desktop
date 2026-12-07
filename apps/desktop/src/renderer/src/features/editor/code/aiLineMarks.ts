// 对比里标出 AI 写的行（docs/orca-learn.md ⑫）：新版本里改过的块逐行和 AI 写过的行对，
// 对上的行左边一条强调色细条；「只看我写的」时把 AI 的行调淡。每次重算后把计数报给外面（文件头的「AI n / m」）
import { getChunks } from '@codemirror/merge'
import { RangeSetBuilder, type EditorState, type Extension } from '@codemirror/state'
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view'
import { markAiLines, type LineBag } from '@/features/panel/git/aiLines'

/** mark：画细条；dim：「只看我写的」把 AI 的行调淡；none：不画，只计数 */
export type AiLineShow = 'mark' | 'dim' | 'none'

export interface AiLineCount {
  /** AI 写的行 */
  ai: number
  /** 改过的非空行 */
  total: number
}

const aiLine = Decoration.line({ class: 'cm-ai-line' })
const aiDim = Decoration.line({ class: 'cm-ai-line cm-ai-dim' })

const theme = EditorView.baseTheme({
  '.cm-ai-line': { boxShadow: 'inset 3px 0 0 var(--accent)' },
  '.cm-ai-dim': { opacity: '0.4' },
})

function build(state: EditorState, bag: LineBag, show: AiLineShow): { set: DecorationSet; count: AiLineCount } {
  const chunks = getChunks(state)?.chunks ?? []
  const doc = state.doc
  const lines: Array<{ from: number; text: string }> = []
  for (const chunk of chunks)
    for (let pos = chunk.fromB; pos < chunk.toB && pos <= doc.length; ) {
      const line = doc.lineAt(pos)
      lines.push({ from: line.from, text: line.text })
      pos = line.to + 1
    }
  const marks = markAiLines(
    lines.map(l => l.text),
    bag,
  )
  const builder = new RangeSetBuilder<Decoration>()
  let ai = 0,
    total = 0
  lines.forEach((l, i) => {
    if (marks[i] === null) return
    total++
    if (!marks[i]) return
    ai++
    if (show !== 'none') builder.add(l.from, l.from, show === 'dim' ? aiDim : aiLine)
  })
  return { set: builder.finish(), count: { ai, total } }
}

/** 放在对比的新版本那边（左右对比的右边、上下对比的唯一编辑器） */
export function aiLineMarks(bag: LineBag, show: AiLineShow, onCount: (count: AiLineCount) => void): Extension {
  const plugin = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet
      last = ''
      constructor(view: EditorView) {
        this.decorations = this.run(view.state)
      }
      update(u: ViewUpdate) {
        if (u.docChanged || getChunks(u.state)?.chunks !== getChunks(u.startState)?.chunks)
          this.decorations = this.run(u.state)
      }
      run(state: EditorState): DecorationSet {
        const { set, count } = build(state, bag, show)
        const key = `${count.ai}/${count.total}`
        if (key !== this.last) {
          this.last = key
          // 不在 CodeMirror 的更新里改 React 状态
          queueMicrotask(() => onCount(count))
        }
        return set
      }
    },
    { decorations: v => v.decorations },
  )
  return [plugin, theme]
}
