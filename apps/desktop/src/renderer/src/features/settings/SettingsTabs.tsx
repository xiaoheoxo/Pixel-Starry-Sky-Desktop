import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import type { TranslationKey } from '@/i18n/core'
import { useI18n } from '@/i18n/I18nProvider'
import { cn } from '@/ui'
import { scrollPaneOf } from '@/ui/scrollInPane'
import { useSettingsJump } from './SettingRow'
import { findSettingRow } from './settingsJump'

export function SettingsTabs<T extends string>({
  items,
  active,
  select,
}: {
  items: { id: T; label: string; icon?: LucideIcon }[]
  active: T
  select: (id: T) => void
}) {
  return (
    <div
      data-settings-tabs
      className="sticky top-0 z-10 mb-4 flex flex-wrap gap-x-5 border-b border-line bg-app pt-1 @max-[560px]:gap-x-3"
    >
      {items.map(({ id, label, icon: Icon }) => (
        <button
          key={id}
          type="button"
          aria-pressed={active === id}
          onClick={event => {
            select(id)
            scrollPaneOf(event.currentTarget)?.scrollTo({ top: 0 })
          }}
          className={cn(
            'flex shrink-0 items-center gap-2 border-b-2 px-0.5 py-2.5 text-ui whitespace-nowrap @max-[560px]:gap-1 @max-[560px]:text-meta',
            active === id
              ? 'border-accent font-semibold text-accent-fg'
              : 'border-transparent text-fg-secondary hover:text-fg',
          )}
        >
          {Icon && <Icon size={15} className="@max-[560px]:hidden" />}
          {label}
        </button>
      ))}
    </div>
  )
}

interface SettingsPanel {
  id: TranslationKey
  icon: LucideIcon
  content: ReactNode
}

/** 表单页切换时保留输入和局部状态。搜索先展开目标页签，再由设置窗口滚动到对应行。 */
export function SettingsPanels({ items }: { items: [SettingsPanel, ...SettingsPanel[]] }) {
  const { t } = useI18n()
  const [active, setActive] = useState(items[0].id)
  const panels = useRef<HTMLDivElement>(null)
  const jump = useSettingsJump()
  useLayoutEffect(() => {
    if (!jump || !panels.current) return
    const row = findSettingRow(panels.current, jump.title)
    const id = row?.closest<HTMLElement>('[data-settings-panel]')?.dataset.settingsPanel
    setActive(items.find(item => item.id === id)?.id ?? items[0].id)
  }, [jump, items])

  return (
    <div ref={panels}>
      <SettingsTabs
        items={items.map(({ id, icon }) => ({ id, icon, label: t(id) }))}
        active={active}
        select={setActive}
      />
      {items.map(({ id, content }) => (
        <div key={id} data-settings-panel={id} hidden={id !== active}>
          {content}
        </div>
      ))}
    </div>
  )
}
