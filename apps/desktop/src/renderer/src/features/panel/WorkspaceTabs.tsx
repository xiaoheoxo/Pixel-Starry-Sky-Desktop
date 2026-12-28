import { useLayoutEffect, useRef, useState } from 'react'
import { ChevronDown, FileText, Maximize2, Minimize2, Plus, X } from 'lucide-react'
import { cn, CountBadge, IconButton } from '@/ui'
import { useInbox } from './inbox/useInbox'
import { ActionMenu, type MenuAction } from '@/ui/ActionMenu'
import { useI18n } from '@/i18n/I18nProvider'
import { dirtyFile, useFiles } from '@/features/files/store'
import {
  narrowPanelTabs,
  PANEL_BUTTON_SIZE as BUTTON_SIZE,
  PANEL_BUTTONS_WIDTH,
  PANEL_MENU_SIZE,
  PANEL_TAB_GAP as TAB_GAP,
  type NarrowPanelTabs,
} from '@/features/layout/panelWidth'
import { parseFileTab } from '@/features/panes/tree'
import { panelCloseTargets, TOOL_IDS, type PanelLayout, type ToolId } from './workspaceState'
import { GROUP_KEY, TOOLS, toolIcon } from './tools'
import { displayPath } from '@/features/files/extraFolders'
import { useOverviewAlert } from './overview/overviewAlert'

type TabDisplay = 'full' | 'compact' | 'picker' | NarrowPanelTabs | { start: number; end: number }

// 先给当前标签留位，再向两侧补完整的图标。计数和未保存标记会改变图标宽度。
function fitCompactTabs(widths: number[], active: number, available: number): TabDisplay {
  if (widths.reduce((sum, width) => sum + width, 0) <= available) return 'compact'
  let remaining = available - BUTTON_SIZE - widths[active]
  if (remaining < 0) return 'picker'
  let start = active
  let end = active + 1
  while (start > 0 || end < widths.length) {
    const before = widths[start - 1] ?? Infinity
    const after = widths[end] ?? Infinity
    if (before <= remaining && (active - start < end - active || after > remaining)) {
      start--
      remaining -= before
    } else if (after <= remaining) {
      end++
      remaining -= after
    } else break
  }
  return { start, end }
}

export function WorkspaceTabs({
  layout,
  maximized,
  busy,
  onSelect,
  onClose,
  onMoveFile,
}: {
  layout: PanelLayout
  maximized: boolean
  busy: boolean
  onSelect(id: string): void
  onClose(ids: string[]): void
  onMoveFile(id: string): void
}) {
  const { t, text, locale } = useI18n(),
    files = useFiles(),
    strip = useRef<HTMLDivElement>(null)
  // 任务标签上显示待处理数量（docs/ui/tasks-inbox.md §2）
  const inboxCount = useInbox().length
  // 「概况」不是当前标签时，当前会话有要处理的就在标签上点一个点（D273）
  const overviewAlert = useOverviewAlert(layout.tabs.includes('overview') && layout.active !== 'overview')
  // id 为标签时是标签右键菜单；null 时是「+」菜单（all 为真时是「全部标签」溢出菜单）
  const [menu, setMenu] = useState<{
    id: string | null
    all?: boolean
    x: number
    y: number
    trigger: HTMLElement
  } | null>(null)
  // 先收起非当前标签的名字，再加「全部标签」。当前标签和箭头也放不下时，合成一个带名称的下拉按钮。
  const [mode, setMode] = useState<TabDisplay>('full')
  // 继续拖窄时，先把放大、再把添加放进下拉菜单。启动页没有标签，用「+」作为菜单入口。
  const narrow = mode === 'picker-add' || mode === 'picker-only' || mode === 'menu'
  const showAdd = !narrow || mode === 'picker-add' || !layout.active
  const picker = mode === 'picker' || narrow
  const visible = typeof mode === 'object' ? layout.tabs.slice(mode.start, mode.end) : layout.tabs
  const fullWidth = useRef(0)
  const compactWidths = useRef<number[]>([])
  const activeIndex = layout.active ? layout.tabs.indexOf(layout.active) : -1
  useLayoutEffect(() => {
    // 切换或关闭标签时，原来只显示图标的标签可能带上名称，旧宽度不再适用。
    fullWidth.current = 0
    setMode('full')
  }, [layout, locale, inboxCount, overviewAlert])
  const label = (id: string): string =>
    files.tabs.find(f => f.id === id)?.name ??
    parseFileTab(id)?.path.split('/').pop() ??
    (TOOL_IDS.includes(id as ToolId) ? t(`workspace.${id as ToolId}`) : id)
  useLayoutEffect(() => {
    const list = strip.current
    const row = list?.parentElement
    if (!list || !row) return
    const reveal = () => {
      // 只量整行能给标签的空间，不把临时出现的下拉按钮算进固定开销，避免临界宽度来回切换。
      const style = getComputedStyle(row)
      const room = row.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
      if (room <= 0) return
      const nextNarrow = narrowPanelTabs(room, activeIndex >= 0)
      if (nextNarrow) return setMode(nextNarrow)
      // 从单个下拉标签拉宽时重新量完整标签，不能沿用上一次压缩前的宽度。
      if (narrow) return setMode('full')
      if (activeIndex < 0) return
      const available = room - PANEL_BUTTONS_WIDTH
      if (mode === 'full') {
        if (list.scrollWidth > available) {
          fullWidth.current = list.scrollWidth
          setMode('compact')
        }
        return
      }
      if (available >= fullWidth.current) {
        setMode('full')
        return
      }
      // 紧凑模式仍挂着全部标签，量一次后拖动时只需重算可见范围。
      if (mode === 'compact') {
        compactWidths.current = Array.from(list.children, el => el.getBoundingClientRect().width + TAB_GAP)
      }
      if (activeIndex >= compactWidths.current.length) return
      const next = fitCompactTabs(compactWidths.current, activeIndex, available)
      if (typeof next === 'object' && typeof mode === 'object' && next.start === mode.start && next.end === mode.end)
        return
      setMode(next)
    }
    reveal()
    const observer = new ResizeObserver(reveal)
    observer.observe(list)
    observer.observe(row)
    return () => observer.disconnect()
  }, [activeIndex, layout, locale, inboxCount, overviewAlert, mode, narrow])
  const openMenu = (trigger: HTMLButtonElement, all: boolean) => {
    const r = trigger.getBoundingClientRect()
    setMenu(menu ? null : { id: null, all, x: r.left, y: r.bottom, trigger })
  }
  /** 「+」只列还没打开的工具（打开着的在标签上、放不下时在「全部标签」里） */
  const unopened = TOOLS.filter(tool => !layout.tabs.includes(tool.id))
  const addActions: MenuAction[] = unopened.length
    ? unopened.map((tool, i) => ({
        label: t(`workspace.${tool.id}`),
        icon: tool.icon,
        section: unopened[i - 1]?.group !== tool.group ? t(GROUP_KEY[tool.group]) : undefined,
        run: () => onSelect(tool.id),
      }))
    : [{ label: t('workspace.allOpen'), disabled: true }]
  const maximize = {
    label: t(maximized ? 'workspace.restore' : 'workspace.maximize'),
    icon: maximized ? Minimize2 : Maximize2,
    run: () => window.dispatchEvent(new Event('pixelsky:panel-maximize')),
  }
  const actions: MenuAction[] = menu?.id
    ? [
        ...(parseFileTab(menu.id) ? [{ label: t('workspace.moveChat'), run: () => onMoveFile(menu.id!) }] : []),
        ...(['one', 'others', 'right', 'all'] as const).map(mode => ({
          label: t(mode === 'one' ? 'workspace.close' : `workspace.${mode}`),
          disabled: busy || !panelCloseTargets(layout, menu.id!, mode).length,
          run: () => onClose(panelCloseTargets(layout, menu.id!, mode)),
        })),
      ]
    : menu?.all
      ? // 溢出菜单：列出全部标签，当前标签打勾
        [
          ...(!showAdd ? [{ label: t('workspace.add'), icon: Plus, children: addActions }] : []),
          ...(narrow ? [maximize] : []),
          ...layout.tabs.map(id => ({
            label: label(id),
            icon: toolIcon(id) ?? FileText,
            checked: id === layout.active,
            run: () => onSelect(id),
          })),
          ...(picker && layout.active
            ? [
                {
                  label: t('workspace.close'),
                  separator: true,
                  disabled: busy,
                  run: () => onClose([layout.active!]),
                },
              ]
            : []),
        ]
      : narrow && !layout.active
        ? [maximize, ...addActions]
        : addActions
  return (
    <div data-panel-tabs className="@container flex h-8 min-w-0 shrink-0 items-stretch">
      <div
        ref={strip}
        role="tablist"
        aria-label={t('workspace.title')}
        // 右边留 8 给当前标签的右脚：标签条只有内容那么宽，脚伸出去会被当成放不下，缩成图标又展开，来回死循环
        className={cn(
          'relative flex min-w-0 items-end gap-2 overflow-hidden pt-1',
          (layout.active || !narrow) && 'pr-2',
        )}
      >
        {visible.map(id => {
          if (picker && id !== layout.active) return null
          const Icon = toolIcon(id) ?? FileText,
            file = files.tabs.find(f => f.id === id),
            // 挤了：不是当前的只留图标，名字在悬停提示里
            iconOnly = mode !== 'full' && id !== layout.active
          return (
            <div
              key={id}
              data-panel-tab={id}
              data-active={id === layout.active || undefined}
              className={cn(
                // 下拉时也沿用选中标签的圆角和接到面板的弧线，只让长标题收缩。
                'group mb-1 flex h-6 max-w-[min(32rem,80vw)] items-center gap-1 rounded-md',
                picker ? 'min-w-0' : 'shrink-0',
                !iconOnly && !picker && 'pr-1',
                id === layout.active ? 'text-fg' : 'text-fg-muted hover:bg-hover',
              )}
              onContextMenu={e => {
                e.preventDefault()
                setMenu({ id, x: e.clientX, y: e.clientY, trigger: e.currentTarget })
              }}
            >
              <button
                type="button"
                data-workspace-tab={id}
                role="tab"
                aria-haspopup={picker ? 'menu' : undefined}
                aria-expanded={picker ? menu?.all === true : undefined}
                tabIndex={id === layout.active ? 0 : -1}
                aria-selected={id === layout.active}
                aria-label={iconOnly || mode === 'menu' ? label(id) : undefined}
                title={
                  file ? `${file.project} / ${displayPath(file.ref, file.path)}` : (parseFileTab(id)?.path ?? label(id))
                }
                className={cn(
                  'flex h-full min-w-0 items-center rounded-md text-meta',
                  mode === 'menu' ? 'gap-1 px-1' : 'gap-1.5 px-2',
                )}
                onClick={e => (picker ? openMenu(e.currentTarget, true) : onSelect(id))}
                onKeyDown={e => {
                  if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
                    e.preventDefault()
                    const r = e.currentTarget.getBoundingClientRect()
                    setMenu({ id, x: r.left, y: r.bottom, trigger: e.currentTarget })
                  }
                  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                    e.preventDefault()
                    const next =
                      layout.tabs[
                        (layout.tabs.indexOf(id) + (e.key === 'ArrowRight' ? 1 : -1) + layout.tabs.length) %
                          layout.tabs.length
                      ]
                    onSelect(next)
                    requestAnimationFrame(() =>
                      strip.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus(),
                    )
                  }
                }}
              >
                {mode !== 'menu' && <Icon size={14} className="shrink-0" />}
                {!iconOnly && <span className="truncate @max-[56px]:hidden">{label(id)}</span>}
                {mode !== 'menu' && id === 'tasks' && inboxCount > 0 && (
                  <CountBadge count={inboxCount} className="shrink-0" />
                )}
                {id === 'overview' && overviewAlert && (
                  <span
                    role="img"
                    aria-label={t('overview.alert')}
                    className="size-1.5 shrink-0 rounded-full bg-warn"
                  />
                )}
                {file && dirtyFile(file) && (
                  <span
                    aria-label={text('未保存')}
                    className={cn(
                      'size-1.5 shrink-0 rounded-full bg-fg-muted',
                      mode === 'menu' && 'absolute top-1 right-0.5',
                    )}
                  />
                )}
                {picker && <ChevronDown size={12} strokeWidth={1.5} className="shrink-0" />}
              </button>
              {!picker && !iconOnly && (
                <button
                  type="button"
                  disabled={busy}
                  aria-label={`${t('workspace.close')}: ${label(id)}`}
                  className="flex size-5 shrink-0 items-center justify-center rounded-sm text-fg-faint hover:bg-hover hover:text-fg"
                  onClick={() => onClose([id])}
                >
                  <X size={12} />
                </button>
              )}
            </div>
          )
        })}
      </div>
      {typeof mode === 'object' && (
        <IconButton
          icon={ChevronDown}
          label={t('workspace.allTabs')}
          size={BUTTON_SIZE}
          iconSize={15}
          aria-haspopup="menu"
          aria-expanded={menu?.all === true}
          onClick={e => openMenu(e.currentTarget, true)}
        />
      )}
      {showAdd && (
        <IconButton
          icon={Plus}
          label={t('workspace.add')}
          // 工具都开着了：灰一点，点开只有一行说明
          className={unopened.length ? undefined : 'opacity-50'}
          size={mode === 'menu' ? PANEL_MENU_SIZE : BUTTON_SIZE}
          iconSize={15}
          aria-haspopup="menu"
          aria-expanded={menu?.id === null && !menu.all}
          onClick={e => openMenu(e.currentTarget, false)}
        />
      )}
      {/* 「+」跟在标签后面，中间空白拖窗口；概况的「全部折叠 / 自定义」在概况页自己的第一行（docs/ui/top-rows-relayout-mockup.html） */}
      <span aria-hidden data-panel-tabs-gap className="flex-1" style={{ minWidth: narrow ? 0 : TAB_GAP }} />
      {!narrow && (
        <IconButton
          icon={maximize.icon}
          label={maximize.label}
          size={BUTTON_SIZE}
          iconSize={15}
          onClick={maximize.run}
        />
      )}
      {menu && (
        <ActionMenu
          x={menu.x}
          y={menu.y}
          label={t('workspace.title')}
          actions={actions}
          onClose={() => {
            setMenu(null)
            menu.trigger.focus({ preventScroll: true })
          }}
        />
      )}
    </div>
  )
}
