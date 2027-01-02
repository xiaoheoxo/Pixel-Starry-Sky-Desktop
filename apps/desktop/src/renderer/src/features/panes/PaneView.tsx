import { useDraftWorkspace } from '@/features/machines/drafts'
import { useI18n } from '@/i18n/I18nProvider'
import { tr } from '../../i18n/core'
import { memo, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Columns2, Ellipsis, Maximize2, Minimize2, MousePointerClick, Plus, Rows2, X } from 'lucide-react'
import type { EngineId } from '@pixelsky/protocol'
import { EngineIcon, IconButton, Popover, PopoverItem, cn } from '@/ui'
import { ActionMenu, type MenuAction } from '@/ui/ActionMenu'
import { isLive, useEngineState, useSessionTitle } from '@/features/engine'
import { busy, orChat } from '@/features/engine/sidebarData'
import { SPLIT_DOWN, SPLIT_RIGHT, ZOOM_PANE, withShortcut } from '@/features/layout/shortcuts'
import { flipFrom } from './motion'
import { TabSlot } from './tabHost'
import { notify, paneActions, tabInUse, usePaneState } from './store'
import { isNewTab, isFileTab, parseFileTab, leaves, tabsToClose, type BulkClose, type Leaf } from './tree'
import { dirtyFile, showFiles, useFiles } from '@/features/files/store'
import { isDemo, projects } from '@/data'
import { useSessionActions } from '@/features/sidebar/SessionActions'
import { openRightTab } from '@/features/panel/workspaceStore'
import { useBeginTabDrag } from './drag'
import { useTabStripScroll } from './tabScroll'
import { watchTabProject } from './tabProjects'
import { TabStripArrows } from './TabStripArrows'
import { dropProblem, type DropTarget } from './drop'
import { FileIcon } from '@/features/files/icons/FileIcon'
import { RunningHalo } from '@/features/sidebar/RunningHalo'
import { useSessionMenu } from '@/features/session/sessionMenu'
import { useTuiToggle } from '@/features/session/tuiToggle'
import { tuiModeOf } from '@/features/session/tuiMode'
import { useHeaderSlot, useMoreHost, useToolsPane } from './headerTabs'

type TabStatus = 'running' | 'waiting' | 'unread' | 'idle'

interface TabInfo {
  title: string
  project: string | null
  status: TabStatus
  file?: boolean
  dirty?: boolean
  /** 会话用的引擎：标签用它的标志当图标 */
  engine?: EngineId | null
}

/** 标签的标题、所属项目、状态（运行中 / 待你确认 / 有新回复） */
function useTabInfo(tab: string): TabInfo {
  const sessionId = !isNewTab(tab) && !isFileTab(tab) ? tab : null
  const files = useFiles(),
    file = files.tabs.find(t => t.id === tab),
    parsed = parseFileTab(tab)
  const title = useSessionTitle(sessionId)
  const summary = useEngineState(s => (sessionId ? s.sessions.find(x => x.record.id === sessionId) : undefined))
  const engine = useEngineState(s => (sessionId ? s.snapshots[sessionId]?.record.engine : undefined))
  const draft = useDraftWorkspace(isNewTab(tab) ? tab : undefined)
  const project = useEngineState(s => {
    if (summary)
      return orChat(s.projects.find(p => p.id === summary.record.projectId)?.name, summary.record.projectId) ?? null
    // 新对话标签还没有会话记录：写这个标签绑的项目（和发消息、状态栏一致），没绑时写当前项目
    if (isNewTab(tab)) {
      const id = draft?.projectId ?? s.currentProjectId
      return orChat(s.projects.find(p => p.id === id)?.name, id) ?? null
    }
    return null
  })
  const demoProject =
    isDemo && sessionId ? (projects.find(p => p.sessions.some(x => x.id === sessionId))?.name ?? null) : null
  const unread = useEngineState(s => (sessionId ? !!s.unread[sessionId] : false))
  const pending = useEngineState(s => (sessionId ? (s.snapshots[sessionId]?.pending.length ?? 0) : 0))
  const status: TabStatus = !isLive
    ? 'idle'
    : pending > 0 || summary?.state === 'waiting'
      ? 'waiting'
      : summary && busy(summary)
        ? 'running'
        : unread
          ? 'unread'
          : 'idle'
  if (parsed)
    return {
      title: file?.path ?? parsed.path,
      project: file?.project || null,
      status: 'idle',
      file: true,
      dirty: file ? dirtyFile(file) : false,
    }
  return {
    title,
    project: project ?? demoProject,
    status,
    engine: summary?.record.engine ?? engine ?? null,
  }
}

/**
 * 对话标签的图标（docs/ui/header-tab-icons-mockup.html 选 B）：前面总是引擎标志（不知道引擎时用像素星空的），
 * 在跑、等你、新回复是标志右下角的小点，标志在那里挖掉一圈（panes.css），不管底下是什么底色都分得开；
 * 不是当前的标签标志去色、变淡
 */
function TabEngineIcon({ info }: { info: TabInfo }) {
  useI18n()
  const badge =
    info.status === 'running'
      ? { label: tr('panes.PaneView.running'), mark: <RunningHalo /> }
      : info.status === 'waiting'
        ? {
            label: tr('panes.PaneView.waitingForConfirmation'),
            mark: <span className="block size-1.5 rounded-full bg-warn" />,
          }
        : info.status === 'unread'
          ? { label: tr('panes.PaneView.newReply'), mark: <span className="block size-1.5 rounded-full bg-accent" /> }
          : null
  return (
    <span data-tab-engine data-badge={badge ? '' : undefined} className="relative flex size-3.5 shrink-0">
      <EngineIcon engine={info.engine ?? 'platform'} size={14} />
      {badge && (
        <span role="img" aria-label={badge.label} className="absolute -right-0.5 -bottom-0.5 flex size-1.5">
          {badge.mark}
        </span>
      )}
    </span>
  )
}

export interface PaneViewProps {
  leaf: Leaf
  focused: boolean
  /** 是否画窗格头（只有一个窗格时不画，界面和单会话一样） */
  showHead: boolean
  maximized: boolean
  /** 窗格区的像素尺寸，拆分前检查放不放得下 */
  areaSize: () => { width: number; height: number }
}

/**
 * 一个窗格：窗格头 + 标签条 + 各标签的插槽。标签内容由 Workspace 的 TabHosts 渲染、搬进插槽（tabHost.tsx），
 * 其他标签保持挂载、只是隐藏，滚动位置和草稿都还在；标签换窗格时也不重建
 */
export const PaneView = memo(function PaneView(props: PaneViewProps) {
  useI18n()
  const { leaf, focused, showHead, maximized } = props
  const [menuOpen, setMenuOpen] = useState(false)
  // 最上面一排的窗格：标签条画在顶栏上（docs/ui/titlebar-tabs.md），窗格里不再有窗格头和标签行
  const slot = useHeaderSlot(leaf.id)

  return (
    <div
      // 分屏时窗格之间不留缝：分界是 Workspace 画的一条分隔线，当前窗格由 Workspace 的强调色框标出
      className="flex h-full min-h-0 w-full min-w-0 flex-col bg-app"
      data-pane-id={leaf.id}
      // 标签在顶栏上：两块独立时卡片往上长到顶栏那一行，上边给标签行留位（globals.css）
      data-header-row={slot ? '' : undefined}
      data-focused={showHead && focused ? '' : undefined}
      data-split={showHead || undefined}
      onPointerDownCapture={() => paneActions.focus(leaf.id)}
    >
      {slot &&
        createPortal(
          <HeaderBar leaf={leaf} focused={focused} multi={showHead} maximized={maximized} areaSize={props.areaSize} />,
          slot,
        )}
      {!slot && showHead && (
        <div
          className="pane-head relative shrink-0"
          onDoubleClick={e => {
            if ((e.target as HTMLElement).closest('button')) return
            paneActions.toggleMaximize(leaf.id)
          }}
        >
          <div className="flex h-8 items-center">
            {leaf.tabs.length > 0 ? (
              <TabStrip leaf={leaf} areaSize={props.areaSize} />
            ) : (
              <span className="min-w-0 flex-1 truncate pl-3 text-ui text-fg-muted">
                {tr('panes.PaneView.emptyPane')}
              </span>
            )}
            <div className="ml-auto flex shrink-0 items-center gap-0.5 pr-1 text-fg-muted">
              <IconButton
                icon={maximized ? Minimize2 : Maximize2}
                label={withShortcut(
                  maximized ? tr('panes.PaneView.restorePane') : tr('panes.PaneView.expandPane'),
                  ZOOM_PANE,
                )}
                iconSize={14}
                onClick={() => paneActions.toggleMaximize(leaf.id)}
              />
              <span className="relative">
                <IconButton
                  icon={Ellipsis}
                  label={tr('session.SessionHeader.more')}
                  active={menuOpen}
                  aria-haspopup="menu"
                  aria-expanded={menuOpen}
                  onMouseDown={e => menuOpen && e.stopPropagation()}
                  onClick={() => setMenuOpen(v => !v)}
                />
                <Popover open={menuOpen} onClose={() => setMenuOpen(false)} align="end">
                  <PopoverItem
                    icon={<Columns2 size={15} strokeWidth={1.5} className="text-fg-secondary" />}
                    onClick={() => {
                      setMenuOpen(false)
                      paneActions.focus(leaf.id)
                      paneActions.split('row', props.areaSize())
                    }}
                  >
                    {tr('panes.PaneView.splitRight')} {SPLIT_RIGHT.label}）
                  </PopoverItem>
                  <PopoverItem
                    icon={<Rows2 size={15} strokeWidth={1.5} className="text-fg-secondary" />}
                    onClick={() => {
                      setMenuOpen(false)
                      paneActions.focus(leaf.id)
                      paneActions.split('col', props.areaSize())
                    }}
                  >
                    {tr('panes.PaneView.splitDown')} {SPLIT_DOWN.label}）
                  </PopoverItem>
                  {leaf.tabs.length > 0 &&
                    (['inactive', 'all'] as const).map(kind => (
                      <PopoverItem
                        key={kind}
                        icon={<span className="size-[15px] shrink-0" />}
                        disabled={kind === 'inactive' && !tabsToClose(leaf, kind, null, tabInUse).length}
                        title={kind === 'inactive' ? tr('panes.PaneView.closeInactiveHint') : undefined}
                        onClick={() => {
                          setMenuOpen(false)
                          void paneActions.closeTabs(leaf.id, kind)
                        }}
                      >
                        {BULK_LABEL[kind]()}
                      </PopoverItem>
                    ))}
                  <PopoverItem
                    icon={<X size={15} strokeWidth={1.5} className="text-fg-secondary" />}
                    onClick={() => {
                      setMenuOpen(false)
                      paneActions.closePane(leaf.id)
                    }}
                  >
                    {tr('panes.PaneView.closePane')}{' '}
                  </PopoverItem>
                </Popover>
              </span>
              <IconButton
                icon={X}
                label={tr('panes.PaneView.closePaneConversationContinues')}
                iconSize={15}
                onClick={() => paneActions.closePane(leaf.id)}
              />
            </div>
          </div>
        </div>
      )}
      {!slot && !showHead && leaf.tabs.length > 0 && (
        <div data-tab-bar data-tab-count={leaf.tabs.length} className="shrink-0 border-b border-line-layout">
          <TabStrip leaf={leaf} areaSize={props.areaSize} />
        </div>
      )}

      <div data-pane-content className="relative min-h-0 flex-1">
        {leaf.tabs.length === 0 ? <EmptyPane /> : leaf.tabs.map(tab => <TabSlot key={tab} tab={tab} />)}
      </div>
    </div>
  )
})

/**
 * 顶栏上的一组（docs/ui/titlebar-tabs.md 第 1、2 项）：标签 + 「+」，后面一段空白可以拖窗口，最右「⋯」。
 * 用 portal 画在顶栏里，事件照旧冒泡到 PaneView（按下时切到这个窗格）
 */
function HeaderBar({
  leaf,
  focused,
  multi,
  maximized,
  areaSize,
}: {
  leaf: Leaf
  focused: boolean
  multi: boolean
  maximized: boolean
  areaSize: PaneViewProps['areaSize']
}) {
  useI18n()
  // 最右上那组的「⋯」跟在顶栏工具后面
  const moreHost = useMoreHost()
  const toMore = useToolsPane() === leaf.id && moreHost
  const more = <PaneMore leaf={leaf} multi={multi} maximized={maximized} areaSize={areaSize} />
  return (
    <div
      data-header-pane={leaf.id}
      data-split={multi || undefined}
      data-focused={multi && focused ? '' : undefined}
      className="flex h-full min-w-0 flex-1 items-center"
    >
      {leaf.tabs.length > 0 ? (
        <TabStrip leaf={leaf} areaSize={areaSize} header />
      ) : (
        <span className="no-drag min-w-0 shrink truncate pl-3 text-ui text-fg-muted">
          {tr('panes.PaneView.emptyPane')}
        </span>
      )}
      {/* 至少留 48 像素空白拖窗口（第 6 项） */}
      <span aria-hidden className="h-full min-w-12 flex-1" />
      {toMore ? createPortal(more, moreHost) : more}
      {/* 空窗格没有标签可关，给一个和下面窗格一样的 ×（有标签的关掉最后一个标签窗格就跟着关） */}
      {multi && leaf.tabs.length === 0 && (
        <span data-pane-close className="no-drag mr-1 inline-flex shrink-0">
          <IconButton
            icon={X}
            label={tr('panes.PaneView.closePaneConversationContinues')}
            size={28}
            iconSize={15}
            onClick={() => paneActions.closePane(leaf.id)}
          />
        </span>
      )}
    </div>
  )
}

/** 顶栏每组最右的「⋯」：上半是这个窗格当前对话的几项（终端界面、命令面板、交给手机、打开方式），下半是窗格的几项 */
function PaneMore({
  leaf,
  multi,
  maximized,
  areaSize,
}: {
  leaf: Leaf
  multi: boolean
  maximized: boolean
  areaSize: PaneViewProps['areaSize']
}) {
  useI18n()
  const [at, setAt] = useState<{ x: number; y: number } | null>(null)
  const sessionId = leaf.active && !isNewTab(leaf.active) && !isFileTab(leaf.active) ? leaf.active : null
  // 终端模式时「⋯」上一个绿点（和原来顶栏标题旁的一样）
  const terminal = useEngineState(s =>
    sessionId ? tuiModeOf(s.sessions.find(x => x.record.id === sessionId)?.record) === 'terminal' : false,
  )
  const label = tr('session.SessionHeader.more')
  return (
    <span data-pane-more className="no-drag relative mr-1 inline-flex shrink-0">
      <IconButton
        icon={Ellipsis}
        label={label}
        size={28}
        iconSize={15}
        active={at !== null}
        aria-haspopup="menu"
        aria-expanded={at !== null}
        onClick={e => {
          const r = e.currentTarget.getBoundingClientRect()
          setAt({ x: r.left, y: r.bottom + 4 })
        }}
      />
      {terminal && (
        <span
          className="pointer-events-none absolute top-1 right-1 size-1.5 rounded-full bg-[var(--terminal-ansi-2,#3d9a6a)]"
          aria-label={tr('session.tui.terminalActive')}
        />
      )}
      {at && (
        <PaneMoreMenu
          leaf={leaf}
          sessionId={sessionId}
          multi={multi}
          maximized={maximized}
          areaSize={areaSize}
          at={at}
          label={label}
          onClose={() => setAt(null)}
        />
      )}
    </span>
  )
}

/** 菜单开着时才挂：终端界面的开关要定时问主进程能不能切，不开菜单就不问 */
function PaneMoreMenu({
  leaf,
  sessionId,
  multi,
  maximized,
  areaSize,
  at,
  label,
  onClose,
}: {
  leaf: Leaf
  sessionId: string | null
  multi: boolean
  maximized: boolean
  areaSize: PaneViewProps['areaSize']
  at: { x: number; y: number }
  label: string
  onClose: () => void
}) {
  useI18n()
  const tui = useTuiToggle(sessionId)
  const session = useSessionMenu(sessionId, tui, !!sessionId)
  const pane: MenuAction[] = [
    {
      label: tr('panes.PaneView.splitRightMenu'),
      icon: Columns2,
      hint: SPLIT_RIGHT.label,
      separator: true,
      run: () => {
        paneActions.focus(leaf.id)
        paneActions.split('row', areaSize())
      },
    },
    {
      label: tr('panes.PaneView.splitDownMenu'),
      icon: Rows2,
      hint: SPLIT_DOWN.label,
      run: () => {
        paneActions.focus(leaf.id)
        paneActions.split('col', areaSize())
      },
    },
    ...(multi
      ? [
          {
            label: maximized ? tr('panes.PaneView.restorePane') : tr('panes.PaneView.expandPane'),
            icon: maximized ? Minimize2 : Maximize2,
            hint: ZOOM_PANE.label,
            run: () => paneActions.toggleMaximize(leaf.id),
          },
        ]
      : []),
    ...(leaf.tabs.length > 0 ? bulkActions(leaf, null, ['inactive', 'all']) : []).map((a, i) =>
      i === 0 ? { ...a, separator: true } : a,
    ),
    ...(multi ? [{ label: tr('panes.PaneView.closePane'), icon: X, run: () => paneActions.closePane(leaf.id) }] : []),
  ]
  return <ActionMenu x={at.x} y={at.y} label={label} actions={[...session.actions, ...pane]} onClose={onClose} />
}

/** 标签增减时其余标签平滑移位（FLIP）。顶栏和内嵌标签共用外观，顶栏需要排除窗口拖动。 */
function TabStrip({
  leaf,
  areaSize,
  header = false,
}: {
  leaf: Leaf
  areaSize: PaneViewProps['areaSize']
  header?: boolean
}) {
  useI18n()
  const refs = useRef(new Map<string, HTMLDivElement>())
  const prev = useRef(new Map<string, number>())
  const seen = useRef(new Set(leaf.tabs))
  const [menu, setMenu] = useState<{ tab: string; x: number; y: number } | null>(null)
  // 标签栏空白处右键：关闭所有 / 不活跃的标签页（GitHub #32）
  const [blankMenu, setBlankMenu] = useState<{ x: number; y: number } | null>(null)
  // 滚轮横向滚、中键 / 空白处拖动平移、当前标签滚进可视区、两头淡出（GitHub #16，tabScroll.ts）
  const strip = useRef<HTMLDivElement>(null)
  useTabStripScroll(strip, leaf.active, leaf.tabs)

  useLayoutEffect(() => {
    const next = new Map<string, number>()
    for (const [tab, el] of refs.current) {
      const left = el.offsetLeft
      next.set(tab, left)
      const old = prev.current.get(tab)
      if (old !== undefined) flipFrom(el, old - left, 0, 200)
    }
    prev.current = next
  })

  const isNew = (tab: string): boolean => {
    if (seen.current.has(tab)) return false
    seen.current.add(tab)
    return true
  }

  return (
    <div
      className={cn('pane-tabs flex min-w-0 items-center', header ? 'no-drag' : 'flex-1')}
      onContextMenu={e => {
        if (e.target !== e.currentTarget && e.target !== strip.current) return
        e.preventDefault()
        setBlankMenu({ x: e.clientX, y: e.clientY })
      }}
    >
      <div className="tab-strip-wrap">
        <div
          ref={strip}
          data-tab-strip
          role="tablist"
          aria-label={tr('panes.PaneView.conversationTabsDragTo')}
          className="pane-tab-strip relative flex min-w-0 flex-1 items-center overflow-x-auto [scrollbar-width:none]"
        >
          {leaf.tabs.map(tab => (
            <Tab
              key={tab}
              tab={tab}
              leafId={leaf.id}
              active={tab === leaf.active}
              entering={isNew(tab)}
              onMenu={(x, y) => setMenu({ tab, x, y })}
              refCb={el => {
                if (el) refs.current.set(tab, el)
                else refs.current.delete(tab)
              }}
            />
          ))}
        </div>
        <TabStripArrows strip={strip} />
      </div>
      {/* 新建按钮固定在标签栏右边，标签多了也不会被挤出去；上下留白和标签栏一样，和标签对齐 */}
      <span data-tab-new className="flex shrink-0">
        <button
          type="button"
          aria-label={tr('panes.PaneView.newConversationInThis')}
          title={tr('panes.PaneView.newConversationInThis')}
          onClick={() => {
            paneActions.focus(leaf.id)
            paneActions.open(null)
          }}
          className="press flex size-7 items-center justify-center rounded-md text-fg-muted hover:bg-hover hover:text-fg"
        >
          <Plus size={15} strokeWidth={1.75} />
        </button>
      </span>
      {blankMenu && (
        <ActionMenu
          x={blankMenu.x}
          y={blankMenu.y}
          label={tr('panes.PaneView.conversationTabsDragTo')}
          actions={bulkActions(leaf, null, ['inactive', 'all'])}
          onClose={() => setBlankMenu(null)}
        />
      )}
      {menu && (
        <TabMenu
          leaf={leaf}
          menu={menu}
          areaSize={areaSize}
          onClose={() => {
            setMenu(null)
            requestAnimationFrame(() => {
              if (!document.querySelector('[aria-modal="true"]')) refs.current.get(menu.tab)?.focus()
            })
          }}
        />
      )}
    </div>
  )
}

function Tab({
  tab,
  leafId,
  active,
  entering,
  refCb,
  onMenu,
}: {
  tab: string
  leafId: string
  active: boolean
  entering: boolean
  refCb: (el: HTMLDivElement | null) => void
  onMenu: (x: number, y: number) => void
}) {
  useI18n()
  const info = useTabInfo(tab)
  const beginDrag = useBeginTabDrag()
  const project = info.file ? null : info.project
  const [showProject, setShowProject] = useState(false)
  useLayoutEffect(() => watchTabProject(info.title, project, setShowProject), [info.title, project])
  const fullTitle = project ? `${project} / ${info.title}` : info.title
  const focusTip = useRef<HTMLSpanElement>(null)
  return (
    <div
      ref={refCb}
      data-tab-id={tab}
      role="tab"
      aria-selected={active}
      tabIndex={active ? 0 : -1}
      title={tr('panes.PaneView.dragToReorderMove', { p0: fullTitle })}
      onFocus={e => {
        if (e.target === e.currentTarget && e.currentTarget.matches(':focus-visible')) focusTip.current?.showPopover()
      }}
      onBlur={() => focusTip.current?.hidePopover()}
      onPointerDown={e => {
        focusTip.current?.hidePopover()
        beginDrag(e, tab, info.title)
      }}
      onContextMenu={e => {
        e.preventDefault()
        e.stopPropagation()
        onMenu(e.clientX, e.clientY)
      }}
      onKeyDown={e => {
        if (e.target !== e.currentTarget) return
        if (e.key === 'Escape') focusTip.current?.hidePopover()
        if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
          e.preventDefault()
          const r = e.currentTarget.getBoundingClientRect()
          onMenu(r.left, r.bottom)
        } else if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          paneActions.activate(leafId, tab)
        } else if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
          const strip = e.currentTarget.parentElement
          e.preventDefault()
          paneActions.focus(leafId)
          paneActions.cycleTab(e.key === 'ArrowLeft' ? -1 : 1)
          requestAnimationFrame(() => strip?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus())
        }
      }}
      onClick={() => paneActions.activate(leafId, tab)}
      onAuxClick={e => e.button === 1 && paneActions.closeTab(leafId, tab)}
      className={cn(
        'group/tab flex h-7 cursor-grab touch-none items-center gap-1.5 rounded-md border pr-1 pl-2 text-meta select-none transition-colors',
        active ? 'border-line bg-surface text-fg' : 'border-transparent text-fg-muted hover:bg-hover hover:text-fg',
        entering && 'pane-tab-in',
      )}
    >
      <span
        ref={focusTip}
        popover="manual"
        aria-hidden
        className="pane-tab-tip pointer-events-none rounded-md border border-line bg-popover px-2 py-1 text-label text-fg shadow-sm"
      >
        {fullTitle}
      </span>
      {showProject && project && (
        <span
          data-tab-project
          className="flex min-w-0 max-w-[40%] shrink-0 items-center gap-1 font-mono text-label text-fg-muted"
        >
          <span className="truncate">{project}</span> /
        </span>
      )}
      {info.file ? (
        <FileIcon name={info.title.split('/').pop() ?? info.title} kind="file" size={14} />
      ) : (
        <TabEngineIcon info={info} />
      )}
      <span className="min-w-0 truncate">{info.file ? info.title.split('/').pop() : info.title}</span>
      {info.dirty && (
        <span aria-label={tr('panes.PaneView.unsavedChanges')} className="size-1.5 shrink-0 rounded-full bg-fg-muted" />
      )}
      <button
        type="button"
        aria-label={tr('panes.PaneView.close', { p0: info.title })}
        onClick={e => {
          e.stopPropagation()
          paneActions.closeTab(leafId, tab)
        }}
        className={cn(
          'flex size-4 shrink-0 items-center justify-center rounded-sm text-fg-faint hover:bg-hover hover:text-fg',
          active ? 'opacity-100' : 'opacity-0 group-hover/tab:opacity-100 focus-visible:opacity-100',
        )}
      >
        <X size={11} strokeWidth={1.75} />
      </button>
    </div>
  )
}

/**
 * 标签右键菜单（docs/ui/ui-polish-2026-10-13.md §4、§7）：独立浮层，不被窄窗格或标签栏的滚动裁切。
 * 按作用对象分组：对话（重命名、归档；文件标签是文件的几项）→ 布局（分屏到 ›、标签位置 ›）→ 关闭（范围从小到大）
 * → 最下面单独一组红色的「删除对话」
 */
function TabMenu({
  leaf,
  menu,
  areaSize,
  onClose,
}: {
  leaf: Leaf
  menu: { tab: string; x: number; y: number }
  areaSize: PaneViewProps['areaSize']
  onClose: () => void
}) {
  useI18n()
  const layout = usePaneState(s => s.layout)
  const closing = usePaneState(s => s.closing)
  const all = leaves(layout.root)
  const sessionActions = useSessionActions()
  const summary = useEngineState(s => s.sessions.find(row => row.record.id === menu.tab))
  const info = useTabInfo(menu.tab)
  const demo = projects.flatMap(p => [...p.sessions, ...(p.archived ?? [])]).find(row => row.id === menu.tab)
  const sessionTarget =
    !isNewTab(menu.tab) && !isFileTab(menu.tab) && (summary || demo)
      ? {
          id: menu.tab,
          title: info.title,
          archived: !!summary?.record.archivedAt || !!demo?.archivedAt,
          running: summary ? summary.state !== 'idle' : demo?.status === 'running',
        }
      : null
  const index = leaf.tabs.indexOf(menu.tab)
  type Choice = { label: string; target: DropTarget; disabled?: boolean; separator?: boolean }
  // 分屏到 ›：四个方向 | 移到别的窗格
  const splits: Choice[] = [
    { label: tr('tabMenu.splitLeft'), target: { leafId: leaf.id, edge: 'left' } },
    { label: tr('tabMenu.splitRight'), target: { leafId: leaf.id, edge: 'right' } },
    { label: tr('tabMenu.splitUp'), target: { leafId: leaf.id, edge: 'top' } },
    { label: tr('tabMenu.splitDown'), target: { leafId: leaf.id, edge: 'bottom' } },
    ...all
      .map((l, i) => ({ l, i }))
      .filter(({ l }) => l.id !== leaf.id && !closing[l.id])
      .map(({ l, i }, n) => ({
        label: tr('panes.PaneView.moveToPane', { p0: i + 1 }),
        target: { leafId: l.id, index: l.tabs.length },
        separator: n === 0,
      })),
  ]
  // 标签位置 ›：在标签栏里左右挪
  const positions: Choice[] = [
    { label: tr('tabMenu.moveLeft'), target: { leafId: leaf.id, index: index - 1 }, disabled: index <= 0 },
    {
      label: tr('tabMenu.moveRight'),
      target: { leafId: leaf.id, index: index + 2 },
      disabled: index >= leaf.tabs.length - 1,
    },
  ]
  if (index < 0) return null
  const toAction = (choice: Choice): MenuAction => {
    const problem = choice.disabled ? null : dropProblem(layout, menu.tab, choice.target, areaSize())
    return {
      label: choice.label,
      disabled: choice.disabled || !!problem,
      title: problem ?? undefined,
      separator: choice.separator,
      run: () => paneActions.dropTab(menu.tab, choice.target, areaSize()),
    }
  }
  const file = parseFileTab(menu.tab)
  // 按动作作用的对象分组：对话本身（文件标签是文件的几项）→ 布局 → 关闭 → 危险操作（D116）
  const actions: MenuAction[] = [
    ...(sessionTarget
      ? [
          {
            label: tr('session.rename'),
            disabled: sessionActions.busy,
            run: () => sessionActions.request('rename', sessionTarget),
          },
          {
            label: tr(sessionTarget.archived ? 'session.restore' : 'session.archive'),
            disabled: sessionActions.busy,
            run: () => sessionActions.request(sessionTarget.archived ? 'restore' : 'archive', sessionTarget),
          },
        ]
      : []),
    ...(file
      ? [
          {
            label: tr('workspace.moveRight'),
            run: () => {
              paneActions.detachFileTab(menu.tab)
              openRightTab(menu.tab)
            },
          },
          { label: tr('panes.PaneView.revealInFileTree'), run: () => showFiles(file.ref, file.path) },
          {
            label: tr('panes.PaneView.copyFilePath'),
            run: () => {
              if (!isDemo) void window.pixelsky!.files.copyPath(file.ref, file.path)
            },
          },
          {
            label: tr('panes.PaneView.openWithExternalEditor'),
            run: () => {
              if (!isDemo)
                void window.pixelsky!.editor.open(file.ref, undefined, file.path).catch(e => notify(e.message))
            },
          },
        ]
      : []),
    { label: tr('tabMenu.splitTo'), separator: true, children: splits.map(toAction) },
    { label: tr('tabMenu.tabPosition'), children: positions.map(toAction) },
    { label: tr('tabMenu.close'), separator: true, run: () => void paneActions.closeTab(leaf.id, menu.tab) },
    // 范围从小到大，「关闭所有」放最后
    ...bulkActions(leaf, menu.tab, ['others', 'right', 'inactive', 'all']),
    ...(sessionTarget
      ? [
          {
            label: tr('tabMenu.deleteConversation'),
            danger: true,
            separator: true,
            disabled: sessionActions.busy,
            run: () => sessionActions.request('delete', sessionTarget),
          },
        ]
      : []),
  ]
  return (
    <ActionMenu
      x={menu.x}
      y={menu.y}
      label={tr('panes.PaneView.moveConversationTab')}
      actions={actions}
      onClose={onClose}
    />
  )
}

const BULK_LABEL: Record<BulkClose, () => string> = {
  others: () => tr('panes.PaneView.closeOtherTabs'),
  right: () => tr('panes.PaneView.closeTabsToRight'),
  all: () => tr('panes.PaneView.closeAllTabs'),
  inactive: () => tr('panes.PaneView.closeInactiveTabs'),
}

/** 批量关闭的几项（GitHub #32）：没有可关的标签时灰掉 */
function bulkActions(leaf: Leaf, anchor: string | null, kinds: BulkClose[]): MenuAction[] {
  return kinds.map(kind => ({
    label: BULK_LABEL[kind](),
    disabled: !tabsToClose(leaf, kind, anchor, tabInUse).length,
    title: kind === 'inactive' ? tr('panes.PaneView.closeInactiveHint') : undefined,
    run: () => void paneActions.closeTabs(leaf.id, kind, anchor),
  }))
}

function EmptyPane() {
  useI18n()
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center text-fg-muted">
      <MousePointerClick size={22} strokeWidth={1.5} />
      <span className="text-ui">{tr('panes.PaneView.openConversationFromSidebar')}</span>
      <span className="text-meta text-fg-faint">
        {SPLIT_RIGHT.label}
        {tr('panes.PaneView.splitRight2')} {SPLIT_DOWN.label}
        {tr('panes.PaneView.splitDown2')}{' '}
      </span>
      <button
        type="button"
        onClick={() => paneActions.open(null)}
        className="press mt-2 inline-flex h-8 items-center gap-1.5 rounded-md border border-line-strong bg-surface px-3 text-ui font-medium text-fg shadow-sm hover:border-fg-faint"
      >
        <Plus size={15} strokeWidth={1.5} />
        {tr('sidebar.NewTaskButton.newTask')}{' '}
      </button>
    </div>
  )
}
