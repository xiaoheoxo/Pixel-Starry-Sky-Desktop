import { useRef, type KeyboardEvent } from 'react'
import { cn } from '@/ui'
import { useI18n } from '@/i18n/I18nProvider'
import type { ExtTab } from '@/features/extstore/nav'

export function ExtTabs({
  value,
  onChange,
  installedCount,
}: {
  value: ExtTab
  onChange(tab: ExtTab): void
  /** 已安装的个数；还没取到（0）时不显示 */
  installedCount: number
}) {
  const { t } = useI18n()
  const refs = useRef<Partial<Record<ExtTab, HTMLButtonElement | null>>>({})
  const tabs: Array<{ id: ExtTab; label: string }> = [
    { id: 'installed', label: t('extstore.tab.installed') },
    { id: 'discover', label: t('extstore.tab.discover') },
    { id: 'publish', label: t('extstore.tab.publish') },
  ]

  // 左右键在页签间移动（角色是 tablist，选中即切换）
  const onKeyDown = (e: KeyboardEvent): void => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
    if (!step) return
    e.preventDefault()
    const index = tabs.findIndex(x => x.id === value)
    const next = tabs[(index + step + tabs.length) % tabs.length].id
    onChange(next)
    refs.current[next]?.focus()
  }

  return (
    <div
      role="tablist"
      aria-label={t('extstore.tabs.label')}
      onKeyDown={onKeyDown}
      className="flex w-fit max-w-full flex-wrap gap-0.5 rounded-lg bg-selected p-[3px] @max-[480px]:w-full"
    >
      {tabs.map(({ id, label }) => {
        const selected = id === value
        return (
          <button
            key={id}
            ref={el => {
              refs.current[id] = el
            }}
            type="button"
            role="tab"
            id={`ext-tab-${id}`}
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(id)}
            className={cn(
              'press no-drag flex min-h-[29px] items-center justify-center gap-2 rounded-md px-[13px] text-list whitespace-nowrap @max-[480px]:flex-auto @max-[480px]:px-2',
              selected ? 'bg-surface font-semibold text-fg shadow-sm' : 'text-fg-muted hover:text-fg',
            )}
          >
            {label}
            {id === 'installed' && installedCount > 0 && (
              <span className={cn('text-meta font-normal tabular-nums', selected ? 'text-accent-fg' : 'text-fg-faint')}>
                {installedCount}
              </span>
            )}
          </button>
        )
      })}
    </div>
  )
}
