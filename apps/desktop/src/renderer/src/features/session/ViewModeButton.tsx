// 对话查看模式的按钮和菜单（docs/ui/view-mode.md §6）：放在输入框状态栏，三档都带文字，聊天、详细另加强调底色
import { useRef, useState } from 'react'
import { Check, Eye, ListTree, MessagesSquare, type LucideIcon } from 'lucide-react'
import { useI18n } from '@/i18n/I18nProvider'
import { tr, type TranslationKey } from '../../i18n/core'
import { Popover, cn } from '@/ui'
import { CYCLE_VIEW_MODE } from '@/features/layout/shortcuts'
import {
  PROCESS_STYLES,
  VIEW_MODES,
  setProcessStyle,
  setViewMode,
  useProcessStyle,
  useStoredViewMode,
  type ProcessStyle,
  type ViewMode,
} from './viewMode'

export const VIEW_MODE_META: Record<ViewMode, { icon: LucideIcon; label: TranslationKey; hint: TranslationKey }> = {
  normal: { icon: Eye, label: 'viewMode.normal', hint: 'viewMode.normalHint' },
  chat: { icon: MessagesSquare, label: 'viewMode.chat', hint: 'viewMode.chatHint' },
  detailed: { icon: ListTree, label: 'viewMode.detailed', hint: 'viewMode.detailedHint' },
}

const PROCESS_STYLE_LABELS: Record<ProcessStyle, TranslationKey> = {
  default: 'viewMode.styleDefault',
  claude: 'viewMode.styleClaude',
  antigravity: 'viewMode.styleAntigravity',
}

export function ViewModeButton({ onPick }: { onPick: (mode: ViewMode) => void }) {
  useI18n()
  const mode = useStoredViewMode()
  const style = useProcessStyle()
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  const { icon: Icon, label } = VIEW_MODE_META[mode]
  return (
    <>
      <button
        ref={anchor}
        type="button"
        data-view-mode-toggle
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={tr('viewMode.buttonLabel', { mode: tr(label) })}
        title={tr('viewMode.buttonTitle', { mode: tr(label), key: CYCLE_VIEW_MODE.label })}
        onClick={() => setOpen(v => !v)}
        className={cn(
          'press inline-flex items-center gap-1 rounded px-1 hover:bg-hover hover:text-fg',
          mode !== 'normal' && 'bg-accent-soft text-accent-fg hover:bg-accent-soft',
        )}
      >
        <Icon size={13} strokeWidth={1.5} />
        <span data-composer-extra-label>{tr(label)}</span>
      </button>
      <Popover
        open={open}
        onClose={() => setOpen(false)}
        anchor={anchor}
        side="top"
        role="menu"
        aria-label={tr('viewMode.title')}
        className="w-72"
      >
        {VIEW_MODES.map(m => {
          const meta = VIEW_MODE_META[m]
          const MIcon = meta.icon
          const on = m === mode
          // 两行：名字一行、说明一行（说明放名字后面时窄菜单里会折到图标底下）；当前的打勾
          return (
            <button
              key={m}
              type="button"
              data-menu-item
              role="menuitemradio"
              aria-checked={on}
              onClick={() => {
                setOpen(false)
                setViewMode(m)
                onPick(m)
              }}
              className={cn(
                'flex w-full items-start gap-2.5 rounded-md px-2 py-1.5 text-left hover:bg-hover',
                on && 'bg-selected hover:bg-selected',
              )}
            >
              <MIcon size={15} strokeWidth={1.5} className="mt-0.5 shrink-0 text-fg-muted" />
              <span className="min-w-0 flex-1">
                <span className="block text-ui text-fg">{tr(meta.label)}</span>
                <span className="block text-meta text-fg-faint">{tr(meta.hint)}</span>
              </span>
              {on && <Check size={14} strokeWidth={1.75} className="mt-0.5 shrink-0 text-fg-secondary" />}
            </button>
          )
        })}
        <div className="mt-1 border-t border-line-subtle px-2 pt-2 pb-1.5">
          <div className="mb-1.5 text-meta text-fg-faint">{tr('viewMode.styleTitle')}</div>
          <div
            className="grid grid-cols-3 gap-1 rounded-md bg-bg-subtle p-0.5"
            role="group"
            aria-label={tr('viewMode.styleTitle')}
          >
            {PROCESS_STYLES.map(s => {
              const active = s === style
              return (
                <button
                  key={s}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setProcessStyle(s)}
                  className={cn(
                    'rounded px-1.5 py-1 text-center text-meta transition-colors',
                    active ? 'bg-bg font-medium text-fg shadow-xs' : 'text-fg-muted hover:text-fg',
                  )}
                >
                  {tr(PROCESS_STYLE_LABELS[s])}
                </button>
              )
            })}
          </div>
        </div>
        <p className="mt-0.5 border-t border-line-subtle px-2 pt-2 pb-1 text-meta text-fg-faint">
          {tr('viewMode.footer', { key: CYCLE_VIEW_MODE.label })}
        </p>
      </Popover>
    </>
  )
}
