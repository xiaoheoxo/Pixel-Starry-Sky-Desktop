import { PrivacyMenu } from '@/features/privacy/PrivacyMenu'
import { Ellipsis, PanelLeft, PanelRight } from 'lucide-react'
import { Fragment, useLayoutEffect, useRef, useState } from 'react'
import { cn, IconButton, SEGMENT_ICON, SEGMENT_TRACK } from '@/ui'
import { ActionMenu } from '@/ui/ActionMenu'
import { isMac } from '@/features/layout/keybindings'
import { TOGGLE_PANEL, TOGGLE_SIDEBAR, withShortcut } from '@/features/layout/shortcuts'
import { useI18n } from '@/i18n/I18nProvider'
import { MachineSwitch } from '@/features/machines/MachineSwitch'
import {
  headerActions,
  hiddenOnConversationHeader,
  MINIMAL_HEADER,
  useSidebarPrefs,
} from '@/features/appearance/sidebar'
import { useMinimal } from '@/features/appearance/ThemeProvider'
import { useAppMode } from '@/features/coding/mode'
import { useChannelUnreadTotal } from '@/features/channels/store'
import { tr } from '@/i18n/core'
import { LayoutActionButton } from '@/features/layout/LayoutActionButton'
import { ToolbarContext } from '@/features/layout/ToolbarContext'
import { SessionChannelBadge } from '@/features/channels/SessionChannelBadge'
import { HeaderPaneSlots } from '@/features/panes/HeaderPaneSlots'
import { clearMoreHost, setMoreHost, useHeaderBox } from '@/features/panes/headerTabs'
import { useSessionMenu, type TuiMenuState } from './sessionMenu'

interface SessionHeaderProps {
  title: string
  showActions: boolean
  sidebarOpen: boolean
  panelOpen: boolean
  onToggleSidebar: () => void
  onTogglePanel: () => void
  filesPanelOpen?: boolean
  onCloseFiles?: () => void
  /** 替换最右的面板开关（协作频道页控制成员面板）；null 时不显示，不传时是右侧面板开关 */
  panelToggle?: { open: boolean; label: string; onToggle: () => void } | null
  /** 当前会话：加入了频道时标题旁显示「# 频道 · 成员名」（docs/ui/import-collab.md 第 5 项②） */
  sessionId?: string | null
  /**
   * 界面 ⇄ 终端（TUI）：方案 E 收进「更多」菜单（docs/ui/tui-toggle.md）；
   * 顶栏不再放分段开关；终端模式时「更多」上有绿点
   */
  tui?: TuiMenuState | null
  /** 会话页：对话标签放到顶栏，每个最上面一排的窗格一组（docs/ui/titlebar-tabs.md） */
  paneTabs?: boolean
}

/** 跨会话区和右面板的顶栏：标题在左，工具在右侧连续排列。
 *  机器切换和右面板开关固定，中间工具的顺序和去留由图标位置设置决定（docs/ui/sidebar-compact-controls.md）。 */
export function SessionHeader({
  title,
  showActions,
  sidebarOpen,
  panelOpen,
  onToggleSidebar,
  onTogglePanel,
  filesPanelOpen,
  onCloseFiles,
  panelToggle,
  sessionId,
  tui,
  paneTabs,
}: SessionHeaderProps) {
  const { text } = useI18n()
  const { layout } = useSidebarPrefs()
  const channelUnread = useChannelUnreadTotal()
  // 极简模式的会话页（对话模式）：顶栏默认摆上概况和常用工具（docs/ui/minimal-mode.md §12 C）；看板、频道页不变
  const minimalOn = useMinimal()
  const appMode = useAppMode()
  const headerItems = headerActions(layout, minimalOn && appMode !== 'code' && panelToggle === undefined)
  // 顶栏放对话标签（docs/ui/titlebar-tabs.md）：每个最上面一排的窗格在顶栏有一组标签，「⋯」跟着窗格走；
  // 量不到窗格区（右侧面板放大了）时照旧
  const headerRef = useRef<HTMLElement>(null)
  const box = useHeaderBox(headerRef, !!paneTabs)
  const paneMode = !!paneTabs && !!box
  // 极简的默认摆法和对话页顶栏里没有「打开方式」：放进「⋯」；顶栏放标签时「打开方式」在每个窗格的「⋯」里
  const menuOpenIn = (headerItems === MINIMAL_HEADER || !!paneTabs) && !paneMode
  // 对话页（标签放顶栏）：面板标签和「+」菜单里已经有的工具（概况、终端、Git、浏览器、文件）不再在顶栏重复放一遍，
  // 「打开方式」在对话的「⋯」里
  // （docs/ui/top-rows-relayout-mockup.html「重复的入口」）
  const items = paneTabs ? headerItems.filter(action => !hiddenOnConversationHeader(action)) : headerItems
  // 工具固定在顶栏最右、窗口按钮左边：面板开不开、开合动画中途都不挪（docs/ui/panel-close-open-with.md §6 A）。
  // 两块独立时面板标签和它们在同一行，面板标签行按它们的宽度让位（globals.css --header-tools-w）
  const right = useRef<HTMLDivElement>(null)
  useToolsWidth(right, paneMode)
  const [more, setMore] = useState<{ x: number; y: number } | null>(null)
  const moreLabel = text('更多')
  const menu = useSessionMenu(paneMode ? null : sessionId, paneMode ? null : (tui ?? null), menuOpenIn)
  const showMore = !paneMode && (showActions || !!tui || menu.hasOpenIn || menu.canHandoff)
  const tuiActive = Boolean(tui?.running || tui?.mode === 'terminal')

  const tools = (
    <>
      <PrivacyMenu />
      <MachineSwitch />
      {(items.length > 0 || panelToggle !== null) && (
        <div data-header-group className={SEGMENT_TRACK}>
          <ToolbarContext.Provider value={{ panelOpen, filesPanelOpen, onCloseFiles }}>
            {items.map(action => (
              <Fragment key={action}>
                <LayoutActionButton action={action} placement="header" />
                {action === 'tool:overview' && headerItems === MINIMAL_HEADER && (
                  <span aria-hidden data-header-tools-sep className="mx-0.5 h-3.5 w-px shrink-0 bg-line" />
                )}
              </Fragment>
            ))}
          </ToolbarContext.Provider>
          {items.length > 0 && panelToggle !== null && (
            <span aria-hidden data-panel-sep className="mx-0.5 h-3.5 w-px shrink-0 bg-line" />
          )}
          {panelToggle === undefined ? (
            <IconButton
              icon={PanelRight}
              label={withShortcut(panelOpen ? text('收起右侧面板') : text('展开右侧面板'), TOGGLE_PANEL)}
              style={SEGMENT_ICON}
              active={panelOpen}
              aria-expanded={panelOpen}
              data-tour="panel"
              onClick={onTogglePanel}
            />
          ) : (
            panelToggle && (
              <IconButton
                icon={PanelRight}
                label={withShortcut(panelToggle.label, TOGGLE_PANEL)}
                style={SEGMENT_ICON}
                active={panelToggle.open}
                aria-expanded={panelToggle.open}
                data-tour="panel"
                onClick={panelToggle.onToggle}
              />
            )
          )}
        </div>
      )}
      {/* 最右上那组对话标签的「⋯」放到这里，四个一组（PaneView） */}
      {paneMode && <MoreHost />}
    </>
  )

  return (
    <header
      ref={headerRef}
      // 两块独立时叠在卡片第一行上（globals.css「三张卡片顶边齐」）；右侧面板放大、量不到窗格区时照旧
      data-pane-tabs={paneMode || undefined}
      className={cn(
        'session-header drag @container relative flex h-10 shrink-0 items-center gap-2',
        // 侧栏收起时展开按钮和对话面板左边对齐（两块独立是一条缝 --frame-gap，一条线没有这个变量时照旧 8，minimal-mode.md §18 / §19）
        sidebarOpen ? 'pl-4' : isMac ? 'pl-20' : 'pl-[var(--frame-gap,8px)]',
      )}
      style={{ paddingRight: 'calc(var(--titlebar-reserve) + 12px)' }}
    >
      {paneMode && <HeaderPaneSlots box={box} sidebarOpen={sidebarOpen} />}
      {!sidebarOpen && (
        <span className="relative z-10 inline-flex shrink-0">
          <IconButton
            icon={PanelLeft}
            label={[
              withShortcut(text('展开侧边栏'), TOGGLE_SIDEBAR),
              channelUnread > 0 ? tr('sidebar.channelsUnread', { n: channelUnread }) : '',
            ]
              .filter(Boolean)
              .join(' · ')}
            size={32}
            iconSize={16}
            onClick={onToggleSidebar}
          />
          {channelUnread > 0 && (
            <span
              data-channel-unread
              className="pointer-events-none absolute top-1 right-1 size-1.5 rounded-full bg-accent"
            />
          )}
        </span>
      )}
      <div className="flex min-w-0 flex-1 items-center gap-1">
        {title && (
          <h1 title={title} className="min-w-0 truncate text-ui font-semibold text-fg">
            {title}
          </h1>
        )}
        {sessionId && <SessionChannelBadge sessionId={sessionId} />}
        {showMore && (
          <span data-header-more data-tui-active={tuiActive ? '' : undefined} className="relative inline-flex shrink-0">
            <IconButton
              icon={Ellipsis}
              label={moreLabel}
              size={32}
              iconSize={16}
              aria-haspopup="menu"
              aria-expanded={more !== null}
              onClick={e => {
                const rect = e.currentTarget.getBoundingClientRect()
                setMore({ x: rect.left, y: rect.bottom + 4 })
              }}
            />
            {tuiActive && (
              <span
                className="pointer-events-none absolute top-1 right-1 size-1.5 rounded-full bg-[var(--terminal-ansi-2,#3d9a6a)]"
                title={tr('session.tui.terminalActive')}
                aria-label={tr('session.tui.terminalActive')}
              />
            )}
          </span>
        )}
      </div>
      <div
        ref={right}
        data-header-right
        className="header-tools no-drag relative z-10 ml-auto flex shrink-0 items-center gap-0.5"
      >
        {tools}
      </div>
      {more && (
        <ActionMenu x={more.x} y={more.y} label={moreLabel} actions={menu.actions} onClose={() => setMore(null)} />
      )}
    </header>
  )
}

/** 顶栏工具后面放最右上那组「⋯」的位置（headerTabs.ts setMoreHost） */
function MoreHost() {
  const ref = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    setMoreHost(el)
    return () => clearMoreHost(el)
  }, [])
  return <span ref={ref} data-header-more-host className="flex shrink-0 items-center empty:hidden" />
}

/** 顶栏右边工具有多宽：写到根元素的 --header-tools-w，两块独立时面板标签行按它让位 */
function useToolsWidth(ref: { current: HTMLElement | null }, enabled: boolean): void {
  useLayoutEffect(() => {
    const el = ref.current
    const root = document.documentElement
    if (!enabled || !el) return
    const update = (): void => root.style.setProperty('--header-tools-w', `${Math.ceil(el.offsetWidth)}px`)
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => {
      observer.disconnect()
      root.style.removeProperty('--header-tools-w')
    }
  }, [ref, enabled])
}
