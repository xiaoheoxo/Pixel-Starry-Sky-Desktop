// 旁聊面板（docs/ui/rewind-fork-sidechat.md §3）：对话区右侧，上面问答，下面输入框；不进主对话
import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowUp, MessagesSquare, Paperclip, Square, Trash2, X } from 'lucide-react'
import type { SideStep } from '@pixelsky/protocol'
import { useI18n } from '@/i18n/I18nProvider'
import { tr, translateMessage } from '@/i18n/core'
import { CopyButton, IconButton, Spinner, cn } from '@/ui'
import { Markdown } from '@/ui/markdown/Markdown'
import { machineOf } from '@/features/machines/store'
import { transferFiles, useChannelAttachments } from '@/features/channels/useChannelAttachments'
import { ImageAttachments } from '../attachments/ImageAttachments'
import { FileAttachments } from '../attachments/FileAttachments'
import { updateFiles, updateImages } from '../attachments/drafts'
import { isComposingKey } from '../live/approvals/cardKeys'
import { askSide, clearSide, stopSide, useSideChat, type SideAsk, type SideCancel, type SideEntry } from './store'

const stepText = (step: SideStep): string => tr(`side.step.${step.kind}`, { target: step.target })

export function SideChatPanel({
  sessionId,
  ask,
  cancel,
  look,
  disabledReason,
  initialQuestion,
  belowHeader,
  onClose,
}: {
  sessionId: string
  ask: SideAsk
  cancel: SideCancel
  /** 能看图、读文件、查网页；不能的引擎（Antigravity）只能打字 */
  look: boolean
  /** 还不能问的原因（例如还没发过消息）；null 表示可以 */
  disabledReason: string | null
  /** 从输入框的 /btw 打开时直接问这一句 */
  initialQuestion?: { text: string; token: number; draft?: boolean } | null
  belowHeader: boolean
  onClose: () => void
}) {
  useI18n()
  const entries = useSideChat(sessionId)
  // 组字期间让浏览器维护原文和选区，面板只关心发送按钮是否可用。
  const [hasText, setHasText] = useState(false)
  const input = useRef<HTMLTextAreaElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const pending = entries.some(e => e.pending)
  const attachKey = `side:${sessionId}`
  const remote = useMemo(() => (machineOf(sessionId) === 'local' ? null : { sessionId }), [sessionId])
  const attach = useChannelAttachments(attachKey, remote)
  const fileInput = useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = useState(false)
  const canAttach = look && !disabledReason
  const attached = attach.images.length > 0 || attach.files.length > 0
  const canSend = (hasText || attached) && !attach.busy && !pending && !disabledReason

  // 和没发出去的文字一样，关掉面板就不留；打开时也清，上次没关面板就退出应用的会留在草稿库里
  useEffect(() => {
    const drop = (): void => {
      void updateImages(attachKey, () => []).catch(() => {})
      void updateFiles(attachKey, () => []).catch(() => {})
    }
    drop()
    return drop
  }, [attachKey])

  useEffect(() => {
    // draft：对话区右键「在旁聊里问」，引用的文字放进输入框，等用户写完问题再发
    if (initialQuestion?.draft) {
      if (input.current) input.current.value = initialQuestion.text
      setHasText(/\S/.test(initialQuestion.text))
      requestAnimationFrame(() => {
        const el = input.current
        el?.focus()
        el?.setSelectionRange(el.value.length, el.value.length)
      })
      return
    }
    if (initialQuestion?.text && !disabledReason) void askSide(sessionId, initialQuestion.text, ask)
    input.current?.focus()
    // 只在打开 / 再次从 /btw、右键菜单提问时触发
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialQuestion?.token])

  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight })
  }, [entries])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.defaultPrevented || isComposingKey(e)) return
      if (!list.current?.closest('aside')?.contains(document.activeElement)) return
      e.preventDefault()
      onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const submit = (): void => {
    const el = input.current
    if (!canSend || !el) return
    const sent = { images: attach.images, files: attach.files }
    void askSide(sessionId, el.value, ask, sent)
    el.value = ''
    setHasText(false)
    if (attached) void attach.clear(sent).catch(() => {})
  }

  return (
    <aside
      data-side-chat
      className={cn(
        'pop-in absolute right-0 bottom-0 z-30 flex w-[min(420px,92%)] flex-col border-l border-line bg-surface shadow-popover',
        belowHeader ? 'top-12' : 'top-0',
      )}
      aria-label={tr('side.title')}
      onDragOver={e => {
        if (!canAttach || !e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
        setDragging(true)
      }}
      onDragLeave={e => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false)
      }}
      onDrop={e => {
        if (!canAttach || !e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
        setDragging(false)
        attach.add(transferFiles(e.dataTransfer))
      }}
    >
      {dragging && (
        <div className="pointer-events-none absolute inset-1.5 z-10 grid place-items-center rounded-lg border border-dashed border-accent bg-surface/90 text-list text-fg">
          {tr('composer.file.drop')}
        </div>
      )}
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-line px-4">
        <MessagesSquare size={16} strokeWidth={1.5} className="shrink-0 text-fg-secondary" />
        <span className="text-ui font-medium text-fg">{tr('side.title')}</span>
        <span className="flex-1" />
        <IconButton
          icon={Trash2}
          label={tr('side.clear')}
          disabled={entries.length === 0}
          onClick={() => clearSide(sessionId, cancel)}
        />
        <IconButton icon={X} label={tr('side.close')} onClick={onClose} />
      </header>
      <div ref={list} className="selectable flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-4">
        <p className="text-meta text-fg-muted">{tr(look ? 'side.hintLook' : 'side.hint')}</p>
        {entries.map(entry => (
          <SideReply key={entry.id} entry={entry} />
        ))}
        {entries.length === 0 && <p className="text-meta text-fg-faint">{tr('side.empty')}</p>}
      </div>
      <div className="shrink-0 border-t border-line-subtle p-3">
        {disabledReason && <p className="mb-2 text-meta text-fg-muted">{disabledReason}</p>}
        {attached && (
          <div className="mb-2 flex max-h-40 flex-col gap-2 overflow-y-auto">
            {attach.images.length > 0 && (
              <ImageAttachments images={attach.images} onRemove={attach.removeImage} onReplace={attach.replaceImage} />
            )}
            {attach.files.length > 0 && <FileAttachments files={attach.files} onRemove={attach.removeFile} />}
          </div>
        )}
        {attach.error && (
          <p role="alert" className="mb-2 text-meta text-danger">
            {translateMessage(attach.error)}
          </p>
        )}
        <div className="flex items-end gap-2 rounded-xl border border-line bg-app px-3 py-2 focus-within:border-line-strong">
          {look && (
            <>
              <IconButton
                icon={Paperclip}
                label={tr('channels.attach.add')}
                size={28}
                disabled={!canAttach}
                onClick={() => fileInput.current?.click()}
              />
              <input
                ref={fileInput}
                type="file"
                multiple
                hidden
                onChange={e => {
                  if (e.currentTarget.files) attach.add(e.currentTarget.files)
                  e.currentTarget.value = ''
                }}
              />
            </>
          )}
          <textarea
            ref={input}
            rows={1}
            spellCheck={false}
            disabled={!!disabledReason}
            placeholder={tr(look ? 'side.placeholderLook' : 'side.placeholder')}
            aria-label={tr('side.placeholder')}
            onPaste={e => {
              const pasted = canAttach ? transferFiles(e.clipboardData) : []
              if (pasted.length) attach.add(pasted)
            }}
            onInput={e => setHasText(/\S/.test(e.currentTarget.value))}
            onKeyDown={e => {
              if (e.key === 'Enter' && !e.shiftKey && !isComposingKey(e.nativeEvent)) {
                e.preventDefault()
                submit()
              }
            }}
            className="max-h-32 min-h-6 flex-1 resize-none bg-transparent text-list text-fg outline-none placeholder:text-fg-faint"
          />
          {pending ? (
            <IconButton icon={Square} label={tr('side.stop')} size={28} onClick={() => stopSide(sessionId, cancel)} />
          ) : (
            <IconButton icon={ArrowUp} label={tr('side.send')} size={28} disabled={!canSend} onClick={submit} />
          )}
        </div>
        <p className="mt-1.5 text-label text-fg-faint">{tr('side.note')}</p>
      </div>
    </aside>
  )
}

// 旁聊只替换有变化的那一条，打字、主对话流式输出、查询进度都不必重算旧附件。
const SideReply = memo(function SideReply({ entry: e }: { entry: SideEntry }) {
  useI18n()
  return (
    <div data-side-entry className="flex flex-col gap-2">
      {e.images.length > 0 && (
        <div className="self-end">
          <ImageAttachments images={e.images} caption={false} />
        </div>
      )}
      {e.files.length > 0 && (
        <div className="max-w-full self-end">
          <FileAttachments files={e.files} />
        </div>
      )}
      {e.question && (
        <div className="max-w-full self-end rounded-xl bg-subtle px-3 py-2 text-list [overflow-wrap:anywhere] whitespace-pre-wrap text-fg">
          {e.question}
        </div>
      )}
      {!e.pending && e.steps.length > 0 && (
        <details className="text-meta text-fg-muted">
          <summary className="cursor-pointer">{tr('side.looked', { count: e.steps.length })}</summary>
          <ul className="mt-1 flex flex-col gap-0.5 pl-4 [overflow-wrap:anywhere]">
            {e.steps.map((step, i) => (
              <li key={i}>{stepText(step)}</li>
            ))}
          </ul>
        </details>
      )}
      {e.pending ? (
        <div className="flex min-w-0 items-center gap-2 text-list text-fg-muted">
          <Spinner size={13} />
          <span className="truncate">
            {e.steps.length ? tr('side.lookingNow', { step: stepText(e.steps.at(-1)!) }) : tr('side.answering')}
          </span>
        </div>
      ) : e.error ? (
        <div role="alert" className="text-list text-danger">
          {e.error}
        </div>
      ) : (
        <div className="group/side flex flex-col gap-1">
          <Markdown text={e.answer ?? ''} assistantReply />
          <span className="opacity-0 transition-opacity group-hover/side:opacity-100">
            <CopyButton text={e.answer ?? ''} label={tr('side.copy')} iconOnly />
          </span>
        </div>
      )}
    </div>
  )
})
