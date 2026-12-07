// 文本文件的「预览」（docs/orca-learn.md ⑩）：Markdown 照旧；Mermaid（.mmd / .mermaid）整个文件画成一张图，
// 图块自带「图 / 源码」切换和放大（ui/markdown/MermaidBlock）
import { MermaidBlock } from '@/ui/markdown/MermaidBlock'
import { fileLanguage } from './code/languages'
import { MarkdownPreview } from './MarkdownPreview'

export const isMermaidPath = (path: string): boolean => /\.(mmd|mermaid)$/i.test(path)

export const previewable = (path: string): boolean => fileLanguage(path) === 'Markdown' || isMermaidPath(path)

export function TextPreview({ path, text, onJump }: { path: string; text: string; onJump(line: number): void }) {
  if (!isMermaidPath(path)) return <MarkdownPreview text={text} onJump={onJump} />
  return (
    <div data-mermaid-preview className="min-h-0 min-w-0 flex-1 overflow-auto p-4">
      <MermaidBlock code={text} />
    </div>
  )
}
