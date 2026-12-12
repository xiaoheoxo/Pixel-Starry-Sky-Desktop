// 输入框里引用别的对话的卡片（docs/ui/at-session.md §2）：标题、带几轮（可改）、多少字、读的时间；点开看发给 AI 的原文
import { useState } from 'react'
import { MessageSquare, X } from 'lucide-react'
import type { FileAttachment } from '@pixelsky/protocol'
import { Select, cn } from '@/ui'
import { useI18n } from '@/i18n/I18nProvider'
import { tr } from '@/i18n/core'
import { FilePreview } from './FileAttachments'
import { QUOTE_COUNTS, QUOTE_WARN_CHARS, quoteInfo, quoteTitle } from './sessionQuote'

const COUNT_OPTIONS = () => QUOTE_COUNTS.map(n => ({ value: String(n), label: tr('composer.quote.turns', { n }) }))

const clock = (at: number): string => {
  const d = new Date(at)
  return `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`
}

export function QuoteCards({
  files,
  onCount,
  onRemove,
}: {
  files: FileAttachment[]
  onCount: (id: string, count: number) => void
  onRemove: (id: string) => void
}) {
  useI18n()
  const [open, setOpen] = useState<FileAttachment | null>(null)
  return (
    <div data-quote-cards className="flex min-w-0 flex-wrap gap-2">
      {files.map(file => {
        const info = quoteInfo(file.id)
        if (!info) return null
        const title = quoteTitle(file)
        const big = file.text.length > QUOTE_WARN_CHARS
        return (
          <div
            key={file.id}
            data-quote-card={info.sessionId}
            className="group relative flex h-12 max-w-96 min-w-48 items-center gap-2 rounded-lg border border-line-card bg-subtle pr-7 pl-2"
          >
            <button
              type="button"
              className="flex min-w-0 flex-1 items-center gap-2 text-left"
              aria-label={`${tr('composer.quote.preview')} ${title}`}
              title={tr('composer.quote.hint')}
              onClick={() => setOpen(file)}
            >
              <MessageSquare size={18} strokeWidth={1.5} className="shrink-0 text-fg-muted" />
              <span className="flex min-w-0 flex-col">
                <span className="truncate text-list text-fg">{title}</span>
                <span className="flex min-w-0 items-center gap-1.5 text-label text-fg-muted">
                  <span
                    className={cn('shrink-0', big && 'text-warn')}
                    title={big ? tr('composer.quote.big') : undefined}
                  >
                    {tr('composer.quote.chars', { n: file.text.length.toLocaleString() })}
                  </span>
                  <span className="truncate">{tr('composer.quote.readAt', { time: clock(info.at) })}</span>
                </span>
              </span>
            </button>
            <Select
              label={tr('composer.quote.count')}
              value={String(info.count)}
              options={COUNT_OPTIONS()}
              onChange={value => onCount(file.id, Number(value))}
              fitContent
              className="h-7 w-auto shrink-0 px-2 text-meta"
            />
            <button
              type="button"
              aria-label={`${tr('composer.quote.remove')} ${title}`}
              title={tr('composer.quote.remove')}
              onClick={() => onRemove(file.id)}
              className="absolute top-1 right-1 inline-flex size-5 items-center justify-center rounded-full border border-line-card bg-popover text-fg hover:bg-hover"
            >
              <X size={12} />
            </button>
          </div>
        )
      })}
      {open && <FilePreview file={open} onClose={() => setOpen(null)} />}
    </div>
  )
}
