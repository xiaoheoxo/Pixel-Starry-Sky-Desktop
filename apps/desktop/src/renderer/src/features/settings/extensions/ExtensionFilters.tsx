import { createContext, useContext, useState, type ReactNode, type Ref } from 'react'
import { createPortal } from 'react-dom'
import { ListFilter, Search, X } from 'lucide-react'
import { useI18n } from '@/i18n/I18nProvider'
import { Button, cn, Popover } from '@/ui'
import { scrollPaneOf } from '@/ui/scrollInPane'

/** 让各页管理自己的筛选状态，搜索框与页签共用同一行工具栏。 */
export const FilterTarget = createContext<HTMLElement | null | undefined>(undefined)

/** 已安装和发现共用搜索、筛选菜单和可单独清除的条件。 */
export function ExtensionFilters({
  search,
  inputRef,
  maxLength,
  query,
  onQuery,
  onReset,
  chips,
  children,
}: {
  search: string
  inputRef?: Ref<HTMLInputElement>
  maxLength?: number
  query: string
  onQuery(value: string): void
  onReset(): void
  chips: { label: string; clear(): void }[]
  children: ReactNode
}) {
  const { t } = useI18n()
  const target = useContext(FilterTarget)
  const [open, setOpen] = useState(false)
  const showResults = () => {
    if (target) scrollPaneOf(target)?.scrollTo({ top: 0 })
  }
  const controls = (
    <div className="ml-auto flex w-full min-w-0 max-w-[372px] items-center gap-2.5 @max-[640px]:max-w-none">
      <label className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg border border-line bg-surface px-2.5 text-fg-muted focus-within:border-accent-line">
        <Search size={15} className="shrink-0" />
        <input
          ref={inputRef}
          type="search"
          value={query}
          maxLength={maxLength}
          onChange={e => {
            onQuery(e.target.value)
            showResults()
          }}
          aria-label={search}
          placeholder={search}
          className="no-drag min-w-0 flex-1 bg-transparent text-list text-fg outline-none placeholder:text-fg-faint"
        />
      </label>
      <div>
        <Button
          icon={ListFilter}
          aria-expanded={open}
          aria-haspopup="dialog"
          className={cn(chips.length > 0 && 'border-accent-line bg-accent-soft text-accent-fg')}
          onClick={() => setOpen(!open)}
        >
          {t('extstore.installed.filter')}
        </Button>
        <Popover
          role="dialog"
          aria-label={t('extstore.installed.filter')}
          open={open}
          onClose={() => setOpen(false)}
          align="end"
          className="max-h-[70vh] w-60 overflow-y-auto"
        >
          <div className="absolute top-2 right-3 flex justify-end">
            <button
              type="button"
              className="text-meta text-accent-fg hover:underline"
              onClick={() => {
                onReset()
                showResults()
                setOpen(false)
              }}
            >
              {t('usage.range.reset')}
            </button>
          </div>
          <div
            className="divide-y divide-line [&>div]:py-1 [&>div:first-child>h5]:pr-[4em] [&_h5]:pointer-events-none [&_h5]:mb-1 [&_h5]:px-2 [&_h5]:text-meta [&_h5]:text-fg-muted"
            onClick={e => {
              if (e.target instanceof Element && e.target.closest('button')) {
                showResults()
                setOpen(false)
              }
            }}
          >
            {children}
          </div>
        </Popover>
      </div>
    </div>
  )
  return (
    <>
      {target === undefined ? controls : target && createPortal(controls, target)}
      {chips.length > 0 && (
        <div className="mb-3 flex flex-wrap gap-2">
          {chips.map(({ label, clear }) => (
            <button
              type="button"
              key={label}
              onClick={() => {
                clear()
                showResults()
              }}
              className="inline-flex items-center gap-1.5 rounded-md bg-accent-soft px-2 py-1 text-meta text-accent-fg"
            >
              {label}
              <X size={13} />
            </button>
          ))}
        </div>
      )}
    </>
  )
}
