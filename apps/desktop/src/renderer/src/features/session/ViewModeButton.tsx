// 对话查看模式的按钮和菜单（docs/ui/view-mode.md §6）：放在输入框状态栏，三档都带文字，聊天、详细另加强调底色
import { useRef, useState } from 'react'
import { ChartNoAxesCombined, Check, FoldVertical, ListTree, MessageSquareText, type LucideIcon } from 'lucide-react'
import { useI18n } from '@/i18n/I18nProvider'
import { tr, type TranslationKey } from '../../i18n/core'
import { Kbd, Popover, cn } from '@/ui'
import { CYCLE_VIEW_MODE } from '@/features/layout/shortcuts'
import { SwitchRow } from './SwitchRow'
import {
  PROCESS_STYLES,
  VIEW_MODES,
  setFoldFailures,
  setProcessStyle,
  setViewMode,
  useProcessStyle,
  useViewPreferences,
  type ProcessStyle,
  type ViewMode,
} from './viewMode'

export const VIEW_MODE_META: Record<ViewMode, { icon: LucideIcon; label: TranslationKey; hint: TranslationKey }> = {
  normal: { icon: FoldVertical, label: 'viewMode.normal', hint: 'viewMode.normalHint' },
  chat: { icon: MessageSquareText, label: 'viewMode.chat', hint: 'viewMode.chatHint' },
  detailed: { icon: ListTree, label: 'viewMode.detailed', hint: 'viewMode.detailedHint' },
}

const PROCESS_STYLE_LABELS: Record<ProcessStyle, TranslationKey> = {
  default: 'viewMode.styleDefault',
  claude: 'viewMode.styleClaude',
  antigravity: 'viewMode.styleAntigravity',
}

export function ViewModeButton({
  onPick,
  visualAnswers,
  onVisualAnswers,
}: {
  onPick: (mode: ViewMode) => void
  visualAnswers?: boolean
  onVisualAnswers?: (on: boolean) => void
}) {
  useI18n()
  const { mode, foldFailures } = useViewPreferences()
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
        {visualAnswers && (
          <ChartNoAxesCombined size={13} className="text-accent-fg" aria-label={tr('viewMode.visualAnswers')} />
        )}
      </button>
      <Popover
        open={open}
        onClose={() => setOpen(false)}
        anchor={anchor}
        side="top"
        role="menu"
        aria-label={tr('viewMode.title')}
        className="w-76"
      >
        {VIEW_MODES.map(m => {
          const meta = VIEW_MODE_META[m]
          const MIcon = meta.icon
          const on = m === mode
          // 两行：名字一行、说明一行（说明只占一行，放不下省略）；图标放进一样大的方块对齐成一列，当前的用强调色并打勾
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
                'flex w-full items-center gap-2.5 rounded-md py-1.5 pr-2 pl-1.5 text-left hover:bg-hover',
                on && 'bg-selected hover:bg-selected',
              )}
            >
              <span
                className={cn(
                  'flex size-7 shrink-0 items-center justify-center rounded-md',
                  on ? 'bg-accent-soft text-accent-fg' : 'bg-subtle text-fg-secondary',
                )}
              >
                <MIcon size={16} strokeWidth={1.5} />
              </span>
              <span className="min-w-0 flex-1 leading-snug">
                <span className="block text-ui font-medium text-fg">{tr(meta.label)}</span>
                <span className="block truncate text-meta text-fg-muted" title={tr(meta.hint)}>
                  {tr(meta.hint)}
                </span>
              </span>
              {on && <Check size={15} strokeWidth={1.75} className="shrink-0 text-accent-fg" />}
            </button>
          )
        })}
        {/* 标题和三格同一行，放不下（英文界面、宽字体）三格整组换到下一行；三格按文字长短分宽度、不换行（等分时 Claude Code 折成两行、Antigravity 被切） */}
        <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1.5 border-t border-line-subtle px-1.5 pt-2 pb-1.5">
          <span className="shrink-0 text-meta text-fg-muted">{tr('viewMode.styleTitle')}</span>
          <div
            className="flex flex-1 gap-0.5 rounded-md bg-subtle p-0.5"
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
                    'flex-auto rounded px-1.5 py-0.5 text-center text-label whitespace-nowrap transition-colors',
                    active ? 'bg-popover font-medium text-fg shadow-sm' : 'text-fg-muted hover:text-fg',
                  )}
                >
                  {tr(PROCESS_STYLE_LABELS[s])}
                </button>
              )
            })}
          </div>
        </div>
        <div className="px-1.5">
          <SwitchRow
            label={tr('viewMode.foldFailures')}
            desc={tr(foldFailures ? 'viewMode.foldFailuresOn' : 'viewMode.foldFailuresOff')}
            checked={foldFailures}
            onChange={setFoldFailures}
          />
        </div>
        <p className="flex items-center gap-1.5 border-t border-line-subtle px-1.5 pt-1.5 pb-1 text-label whitespace-nowrap text-fg-faint">
          <Kbd className="rounded border border-line px-1">{CYCLE_VIEW_MODE.label}</Kbd>
          <span>{tr('viewMode.footerCycle')}</span>
          <span className="ml-auto">{tr('viewMode.footerScope')}</span>
        </p>
        {onVisualAnswers && (
          <div className="mt-1 border-t border-line-subtle px-1.5">
            <SwitchRow
              icon={<ChartNoAxesCombined size={15} className={visualAnswers ? 'text-accent-fg' : 'text-fg-muted'} />}
              label={tr('viewMode.visualAnswers')}
              desc={tr('viewMode.visualHint')}
              checked={visualAnswers === true}
              onChange={onVisualAnswers}
            />
          </div>
        )}
      </Popover>
    </>
  )
}
