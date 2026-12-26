import { createContext, useContext, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { cn, Switch } from '@/ui'
import { useI18n } from '@/i18n/I18nProvider'

interface SettingsPane {
  jump?: { title: string } | null
  actions?: HTMLElement | null
}

const SettingsPaneContext = createContext<SettingsPane | null>(null)
const SettingGroupContext = createContext(false)

/** 包裹在 SettingsContent 右栏外，使吸顶页头已经展示过标题的页面不重复渲染大标题，单测独立挂载各 Section 时仍可见 */
export function SettingsPaneProvider({ children, jump, actions }: SettingsPane & { children: ReactNode }) {
  return <SettingsPaneContext.Provider value={{ jump, actions }}>{children}</SettingsPaneContext.Provider>
}

/** 操作仍由各页管理，和标题一起固定在设置窗口顶部。 */
export function SettingsActions({ children }: { children: ReactNode }) {
  const pane = useContext(SettingsPaneContext)
  if (!pane) return children
  return pane.actions ? createPortal(children, pane.actions) : null
}

export function useSettingsJump() {
  return useContext(SettingsPaneContext)?.jump
}

export function SectionTitle({ children }: { children: ReactNode }) {
  const { text } = useI18n()
  const inPane = useContext(SettingsPaneContext)
  return (
    <h3
      data-section-title={inPane ? '' : undefined}
      className={inPane ? 'sr-only' : 'mb-4 text-section font-semibold text-fg'}
    >
      {typeof children === 'string' ? text(children) : children}
    </h3>
  )
}

/** 节标题那一行（docs/ui/settings-page-templates.md 模板二）：标题贴页面左边（x=0），后面一条细线拉到右边，action 在线后面。
 *  标题太长时自己换行，细线至少留 24px。SettingsSection、SettingGroup、GroupTitle 共用 */
function SectionHeading({
  as: Tag = 'h4',
  title,
  rawTitle,
  action,
}: {
  as?: 'h3' | 'h4'
  title?: ReactNode
  rawTitle?: string
  action?: ReactNode
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      {title && (
        <Tag data-setting-title={rawTitle} className="min-w-0 text-ui font-semibold text-fg">
          {title}
        </Tag>
      )}
      <span aria-hidden className="h-px min-w-6 flex-1 bg-line" />
      {action && <div className="flex max-w-full min-w-0 items-center gap-2">{action}</div>}
    </div>
  )
}

/** 设置分组标题（用于独立卡片列表、说明或按钮行上方）：和 SettingGroup 的标题同一种节标题样式 */
export function GroupTitle({ children, action }: { children: ReactNode; action?: ReactNode }) {
  const { text } = useI18n()
  return (
    <div className="mt-8 mb-3 first:mt-0 [h3+&]:mt-0">
      <SectionHeading
        title={typeof children === 'string' ? text(children) : children}
        rawTitle={typeof children === 'string' ? children : undefined}
        action={action}
      />
    </div>
  )
}

/** 圆角分组卡片容器（docs/ui/settings-layout-plan.md §2.4）：有标题时标题是节标题样式（x=0 加细线，D436），内部按行细线分隔。
 *  没标题的组紧跟上一组（同一节里的第二张卡） */
export function SettingGroup({
  title,
  description,
  action,
  anchorId,
  className,
  children,
}: {
  title?: ReactNode
  description?: ReactNode
  action?: ReactNode
  anchorId?: string
  className?: string
  children: ReactNode
}) {
  const { text } = useI18n()
  const rawTitle = typeof title === 'string' ? title : undefined
  const head = Boolean(title || description || action)
  return (
    <div
      data-appearance-group={anchorId}
      className={cn('mb-3 last:mb-0 scroll-mt-4', head && 'mt-8 first:mt-0 [h3+&]:mt-0', className)}
    >
      {head && (
        <div className="mb-3">
          <SectionHeading title={typeof title === 'string' ? text(title) : title} rawTitle={rawTitle} action={action} />
          {description && (
            <p className="mt-1 text-meta text-fg-muted">
              {typeof description === 'string' ? text(description) : description}
            </p>
          )}
        </div>
      )}
      <SettingGroupContext.Provider value={true}>
        <div className="overflow-hidden rounded-xl bg-surface shadow-sm">{children}</div>
      </SettingGroupContext.Provider>
    </div>
  )
}

/** 一行设置：标题、说明、控件、可选的展开内容与提示 */
export function SettingRow({
  title,
  description,
  hint,
  hintTone = 'muted',
  control,
  children,
}: {
  title: string
  description: string
  hint?: string
  hintTone?: 'muted' | 'danger'
  control?: ReactNode
  children?: ReactNode
}) {
  const { text } = useI18n()
  const inGroup = useContext(SettingGroupContext)
  const translatedTitle = text(title)
  const translatedDesc = description ? text(description) : ''
  const hasChildren = children !== undefined && children !== null && children !== false
  return (
    <div
      data-setting-title={title}
      className={
        inGroup
          ? 'relative px-5 py-3.5 first:[&>.setting-row-divider]:hidden'
          : 'rounded-md border-t border-line-subtle/60 py-4 first-of-type:border-t-0 first-of-type:pt-0 [h4+&]:first-of-type:border-t [h4+&]:first-of-type:pt-4'
      }
    >
      {inGroup && (
        <div
          aria-hidden
          className="setting-row-divider pointer-events-none absolute top-0 right-5 left-5 h-px bg-line-subtle/55"
        />
      )}
      {/* 标题块至少 16em（跟字号走）；放不下时控件整块换到下一行，仍然贴右，同一张卡里的控件始终在右边一列 */}
      <div className={control ? 'flex flex-wrap items-center gap-x-6 gap-y-2' : undefined}>
        <div className={control ? 'min-w-0 flex-[1_1_16em]' : 'min-w-0'}>
          <div className="text-ui font-medium text-fg">{translatedTitle}</div>
          {translatedDesc && <p className="mt-0.5 text-meta text-fg-muted">{translatedDesc}</p>}
        </div>
        {control && <div className="ml-auto max-w-full">{control}</div>}
      </div>
      {hasChildren && <div className="mt-3">{children}</div>}
      {hint && (
        <p className={cn('mt-2 text-meta', hintTone === 'danger' ? 'text-danger' : 'text-fg-faint')}>{text(hint)}</p>
      )}
    </div>
  )
}

/**
 * 节（docs/ui/settings-page-templates.md 模板二）：节标题在页面左边（x=0），后面一条细线拉到右边，比卡片高一级；
 * action 槽放一样东西（小号分段、ghost 按钮或说明文字），只管这一节。节里的卡片、磁贴之间 gap-3
 */
export function SettingsSection({
  title,
  action,
  children,
}: {
  title: ReactNode
  action?: ReactNode
  children: ReactNode
}) {
  const { text } = useI18n()
  const rawTitle = typeof title === 'string' ? title : undefined
  return (
    <section className="mt-8 first:mt-0">
      <div className="mb-3">
        <SectionHeading
          as="h3"
          title={typeof title === 'string' ? text(title) : title}
          rawTitle={rawTitle}
          action={action}
        />
      </div>
      <div className="flex flex-col gap-3 [&>*]:mb-0">{children}</div>
    </section>
  )
}

/** 一组并列的小开关（同步内容这种）：开关在前、文字在后，整项都能点；最多 3 列，窄了自动减列 */
export function OptionGrid({ children }: { children: ReactNode }) {
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,max(11em,30%)),1fr))] gap-x-6 gap-y-2.5">
      {children}
    </div>
  )
}

/** 卡片里单独的一块（上面一条内缩分隔线）：选项分区、卡脚 */
export function CardZone({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div className={cn('relative px-5 py-3.5', className)}>
      <div aria-hidden className="pointer-events-none absolute top-0 right-5 left-5 h-px bg-line-subtle/55" />
      {children}
    </div>
  )
}

/** 设置页的开关（ui/Switch，md） */
export function Toggle({
  label,
  checked,
  onChange,
}: {
  label: string
  checked: boolean
  onChange: (value: boolean) => void
}) {
  return <Switch checked={checked} label={label} onChange={onChange} />
}
