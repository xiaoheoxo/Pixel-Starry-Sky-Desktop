// 代码页里打开的 Word / Excel / PowerPoint（docs/ui/feature-gaps-batch2.md §2），只读：Word、PPT 转成 Markdown 用文档模式显示
// （PPT 每页一节），Excel 按工作表画网格（底部切表）。底栏「发给 AI」走输入框附件的解析；用外部程序打开走工具栏的「打开方式」
import { useEffect, useState } from 'react'
import { Send } from 'lucide-react'
import { useI18n } from '@/i18n/I18nProvider'
import { tr } from '@/i18n/core'
import { cn, Spinner, useToast } from '@/ui'
import { sizeText } from '@/ui/ImageViewer'
import { readTextFile } from '@/features/session/attachments/files'
import { columnLetter } from '@/features/session/attachments/extract/xlsx'
import { MarkdownPreview } from './MarkdownPreview'
import { attachToComposer } from './attachToComposer'
import { openOffice, type OfficeView, type SheetView } from './officeView'

const decode = (base64: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(base64), ch => ch.charCodeAt(0))
const KIND_NAME = { docx: 'Word', xlsx: 'Excel', pptx: 'PowerPoint' } as const
const noJump = (): void => {}

export function OfficePreview({ data, name, bytes }: { data: string; name: string; bytes: number }) {
  useI18n()
  const toast = useToast()
  const [view, setView] = useState<OfficeView | null>(null)
  const [failed, setFailed] = useState(false)
  const [sending, setSending] = useState(false)

  useEffect(() => {
    let gone = false
    setView(null)
    setFailed(false)
    openOffice(decode(data)).then(
      next => !gone && setView(next),
      () => !gone && setFailed(true),
    )
    return () => {
      gone = true
    }
  }, [data])

  const send = async () => {
    setSending(true)
    try {
      toast(await attachToComposer(name, () => readTextFile(new File([decode(data)], name))))
    } catch (e) {
      toast((e as Error).message)
    } finally {
      setSending(false)
    }
  }

  return (
    <div data-office-preview="" className="flex min-h-0 min-w-0 flex-1 flex-col">
      {failed ? (
        <p className="flex-1 p-6 text-center text-ui text-fg-muted">{tr('officeView.failed')}</p>
      ) : !view ? (
        <div className="flex flex-1 items-center justify-center gap-2 text-meta text-fg-muted">
          <Spinner size={14} />
          {tr('officeView.loading')}
        </div>
      ) : view.kind === 'xlsx' ? (
        <Sheets sheets={view.sheets} />
      ) : (
        <>
          <p className="shrink-0 bg-subtle px-3 py-2 text-meta text-fg-muted">{tr('officeView.textOnly')}</p>
          <MarkdownPreview text={view.markdown} onJump={noJump} />
        </>
      )}
      <footer className="flex min-h-8 shrink-0 items-center gap-1 overflow-hidden border-t border-line-layout px-3 py-1 text-label whitespace-nowrap text-fg-muted">
        <span className="mr-2">
          {view ? `${KIND_NAME[view.kind]} · ` : ''}
          {sizeText(bytes)}
        </span>
        <span className="flex-1" />
        <button
          type="button"
          className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-1.5 text-label text-fg-secondary hover:bg-hover hover:text-fg disabled:opacity-40"
          disabled={!view || sending}
          onClick={() => void send()}
        >
          {sending ? <Spinner size={12} /> : <Send size={13} />}
          {tr('pdfView.send')}
        </button>
      </footer>
    </div>
  )
}

/** 工作表：上面网格，下面「共 N 行」的说明和切表的标签 */
export function Sheets({ sheets }: { sheets: SheetView[] }) {
  const [index, setIndex] = useState(0)
  const current = sheets[Math.min(index, sheets.length - 1)]
  const notes = current
    ? [
        current.totalRows > current.rows.length &&
          tr('officeView.rowLimit', { total: current.totalRows, limit: current.rows.length }),
        current.totalColumns > current.width &&
          tr('officeView.columnLimit', { total: current.totalColumns, limit: current.width }),
      ].filter(Boolean)
    : []
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {/* 换表时换一个滚动区，回到左上角 */}
      {/* 横竖都能滚时右下角的拐角默认是白块，深色主题下很扎眼 */}
      <div
        key={index}
        className="min-h-0 min-w-0 flex-1 overflow-auto bg-surface [&::-webkit-scrollbar-corner]:bg-transparent"
      >
        {current?.rows.length ? (
          <SheetGrid sheet={current} />
        ) : (
          <p className="p-6 text-center text-ui text-fg-muted">{tr('composer.extract.emptySheet')}</p>
        )}
      </div>
      {notes.length > 0 && (
        <p className="shrink-0 border-t border-line-layout px-3 py-1.5 text-meta text-fg-muted">{notes.join(' · ')}</p>
      )}
      {sheets.length > 0 && (
        <div
          role="tablist"
          aria-label={tr('officeView.sheets')}
          className="flex shrink-0 gap-0.5 overflow-x-auto border-t border-line-layout px-2 py-1"
        >
          {sheets.map((sheet, i) => (
            <button
              key={i}
              type="button"
              role="tab"
              aria-selected={sheet === current}
              className={cn(
                'press shrink-0 rounded-md px-2.5 py-1 text-meta whitespace-nowrap',
                sheet === current ? 'bg-selected text-fg' : 'text-fg-muted hover:bg-hover hover:text-fg',
              )}
              onClick={() => setIndex(i)}
            >
              {sheet.name || String(i + 1)}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

const isNumber = (value: string): boolean => value.trim() !== '' && Number.isFinite(Number(value))
const HEAD = 'sticky border-r border-b border-line bg-surface px-2 py-1 text-label font-normal text-fg-muted'

/** 网格：列头 A、B、C…，行号，格子不换行（太长截断，悬停看全文），横竖都能滚；数字靠右 */
function SheetGrid({ sheet }: { sheet: SheetView }) {
  const columns = Array.from({ length: sheet.width }, (_, i) => columnLetter(i))
  return (
    <table className="border-separate border-spacing-0 text-meta text-fg">
      <thead>
        <tr>
          <th className={cn(HEAD, 'top-0 left-0 z-20')} />
          {columns.map(letter => (
            <th key={letter} scope="col" className={cn(HEAD, 'top-0 z-10 text-center')}>
              {letter}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {sheet.rows.map((row, r) => (
          <tr key={r}>
            <th scope="row" className={cn(HEAD, 'left-0 z-10 text-right tabular-nums')}>
              {r + 1}
            </th>
            {columns.map((letter, c) => {
              const value = row[c] ?? ''
              return (
                <td
                  key={letter}
                  title={value || undefined}
                  className={cn(
                    'border-r border-b border-line-subtle px-2 py-1',
                    isNumber(value) && 'text-right tabular-nums',
                  )}
                >
                  <div className="max-w-80 min-w-10 truncate">{value}</div>
                </td>
              )
            })}
          </tr>
        ))}
      </tbody>
    </table>
  )
}
