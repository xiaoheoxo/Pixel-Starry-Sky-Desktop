// 输入框底栏的「拟计划」开关：交给一个本机 AI 时，这一条先出计划还是直接做。默认由主进程预演算
// （它在这个频道里第一次接活时开、之后关），点了只改这一条，发出后回到默认。会补充到提案时灰掉
import { tr } from '../../i18n/core'
import { cn } from '@/ui'

export function PlanToggle({
  on,
  lead,
  first,
  touched,
  disabled,
  onChange,
}: {
  on: boolean
  lead: boolean
  /** 按默认开着、默认开是因为第一次：写「· 第一次」 */
  first: boolean
  /** 这一条点过 */
  touched: boolean
  /** 这条会补充到还没开工的提案：开关不起作用 */
  disabled: boolean
  onChange: (on: boolean) => void
}) {
  const title = tr(
    disabled
      ? 'channels.route.planToggleRefine'
      : on
        ? 'channels.route.planToggleOn'
        : lead
          ? 'channels.route.leadHint'
          : 'channels.route.planToggleOff',
  )
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on && !disabled}
      aria-disabled={disabled}
      data-plan-toggle={on && !disabled ? 'on' : 'off'}
      data-plan-touched={touched ? '' : undefined}
      title={title}
      onClick={() => !disabled && onChange(!on)}
      className={cn(
        'no-drag mb-1 inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full border pr-2.5 pl-1 text-meta',
        disabled
          ? 'cursor-not-allowed border-line-subtle text-fg-faint opacity-50'
          : on
            ? 'press border-accent-line bg-accent-soft text-accent-fg'
            : 'press border-line-subtle text-fg-muted hover:bg-subtle',
      )}
    >
      <span
        aria-hidden
        className={cn(
          'relative h-3.5 w-6 rounded-full transition-colors',
          on && !disabled ? 'bg-accent' : 'bg-line-strong',
        )}
      >
        <span
          className={cn(
            'absolute top-0.5 size-2.5 rounded-full bg-white transition-[left]',
            on && !disabled ? 'left-3' : 'left-0.5',
          )}
        />
      </span>
      {tr('channels.route.planToggle')}
      {first && !disabled && <span className="text-fg-faint">{tr('channels.route.planToggleFirst')}</span>}
    </button>
  )
}
