// 终端模式的语音输入（docs/ui/tui-toggle.md §15）：麦克风放在顶部横幅里，胶囊挂在横幅下面；
// 识别出的文字填进终端里程序的输入行，不带回车
import { useEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import type { TerminalRecord } from '../../../../shared/types/terminal'
import { cn, useToast } from '@/ui'
import { tr } from '@/i18n/core'
import { useI18n } from '@/i18n/I18nProvider'
import { TOGGLE_TUI_VOICE } from '@/features/layout/shortcuts'
import { keyForConversation } from '@/features/search/ConversationFind'
import { useSettings } from '@/features/settings/SettingsProvider'
import { screens } from '@/features/terminal/screens'
import { spokenLine } from './model'
import { VoiceButton, useVoiceInput } from './useVoiceInput'
import { VoiceBars } from './VoiceBars'

/** 「已填入」显示多久；出错的留着，等用户关 */
const DONE_MS = 8000

interface Notice {
  text: string
  error?: true
  /** 识别出的文字：终端停在选择菜单、已经退出时填不进去，留着能复制 */
  spoken?: string
}

export function TuiVoice({ record }: { record: TerminalRecord }) {
  useI18n()
  const toast = useToast()
  const settings = useSettings()
  const root = useRef<HTMLSpanElement>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  const voice = useVoiceInput({
    onText: text => {
      const spoken = spokenLine(text)
      const screen = record.status === 'running' ? screens.get(record.id) : undefined
      if (!screen) return setNotice({ text: tr('voice.tui.gone'), error: true, spoken })
      screen.paste(spoken)
      setNotice({ text: tr('voice.tui.done'), spoken })
      // 识别期间去别处打字了就不抢焦点
      const active = document.activeElement
      if (!active || active === document.body || root.current?.closest('main')?.contains(active)) screen.focus()
    },
    onError: message => setNotice(message ? { text: message, error: true } : null),
    onSetup: () =>
      toast(tr('voice.setup'), {
        action: { label: tr('voice.openSettings'), run: () => settings.openSettings('assist') },
      }),
  })
  useEffect(() => {
    if (!notice || notice.error) return
    const timer = window.setTimeout(() => setNotice(null), DONE_MS)
    return () => window.clearTimeout(timer)
  }, [notice])

  const toggle = useRef(voice.toggle)
  toggle.current = voice.toggle
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const main = root.current?.closest('main')
      if (!main || !TOGGLE_TUI_VOICE.match(e) || !keyForConversation(main, e)) return
      e.preventDefault()
      toggle.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const copy = (text: string): void =>
    void window.pixelsky!.terminal.clipboardWrite(text).then(
      () => toast(tr('voice.tui.copied')),
      () => toast(tr('ctxmenu.copyFailed')),
    )
  const small = 'press shrink-0 rounded px-1.5 text-fg-muted hover:bg-hover hover:text-fg'
  return (
    // 按下时焦点给终端、不给按钮：点完接着在终端里打字，回车也不会再按一次麦克风；
    // 原来在这个对话区以外（编辑器、另一格的输入框）的也收过来，不然填完按 Enter 会发到那边去
    <span
      ref={root}
      className="contents"
      onMouseDown={e => {
        e.preventDefault()
        if (!root.current?.closest('main')?.contains(document.activeElement)) screens.get(record.id)?.focus()
      }}
    >
      <VoiceButton voice={voice} size={24} stopOnly shortcut={TOGGLE_TUI_VOICE} />
      <VoiceBars voice={voice} shortcut={TOGGLE_TUI_VOICE} below />
      {notice && voice.state === 'idle' && (
        <div
          role="status"
          data-tui-voice-notice={notice.error ? 'error' : 'done'}
          className="voice-capsule absolute top-full left-1/2 z-10 mt-2 flex min-h-[34px] w-max max-w-[calc(100%-16px)] items-center gap-1.5 rounded-2xl border border-line bg-popover py-1 pr-1.5 pl-3 text-meta shadow-popover"
        >
          <span className={cn('min-w-0 break-words', notice.error ? 'text-danger' : 'text-fg')}>{notice.text}</span>
          {notice.spoken ? (
            <button type="button" className={small} onClick={() => copy(notice.spoken!)}>
              {tr('voice.tui.copy')}
            </button>
          ) : (
            <button type="button" className={small} onClick={voice.toggle}>
              {tr('voice.tui.retry')}
            </button>
          )}
          <button
            type="button"
            aria-label={tr('voice.tui.close')}
            title={tr('voice.tui.close')}
            onClick={() => setNotice(null)}
            className="press inline-flex size-6 shrink-0 items-center justify-center rounded-full text-fg-muted hover:bg-hover hover:text-fg"
          >
            <X size={13} strokeWidth={1.75} />
          </button>
        </div>
      )}
    </span>
  )
}
