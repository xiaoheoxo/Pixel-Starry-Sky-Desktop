import { PrivacyHost } from '../features/privacy/PrivacyHost'
import { useI18n } from '@/i18n/I18nProvider'
import { tr } from '../i18n/core'
import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { Sidebar } from '../features/sidebar/Sidebar'
import { SidebarHeader } from '../features/sidebar/SidebarHeader'
import { SidebarFollow } from './SidebarFollow'
import { ToolbarContext } from '../features/layout/ToolbarContext'
import { RightPanel } from '../features/panel/RightPanel'
import { defaultPanelOpen, defaultSessionId } from '../data'
import {
  NEW_TASK,
  OPEN_BUILTIN_BROWSER,
  TOGGLE_BOTTOM_PANEL,
  TOGGLE_PANEL,
  TOGGLE_SIDEBAR,
} from '../features/layout/shortcuts'
import { cn, CollapsibleSlot, useComingSoon } from '../ui'
import { isLive, useEngineBoot, useOpenSessionRequests } from '../features/engine'
import { Workspace, WorkspaceHeader } from '../features/panes/Workspace'
import { paneActions, startPanes, usePaneState } from '../features/panes/store'
import { focusedTab, isNewTab, isFileTab, leaves } from '../features/panes/tree'
import { ResizeHandle } from '../ui/ResizeHandle'
import { DEFAULT_SIDEBAR_WIDTH, setLayoutSize, useLayoutSize } from '../features/layout/sizes'
import { panelWidthLimits, preferredPanelWidth } from '../features/layout/panelWidth'
import { TOGGLE_RIGHT, useHeaderToolsInset } from '../features/panes/headerTabs'
import { sidebarOnResize } from '../features/layout/sidebarAuto'
import { CacheMissAlerts } from '../features/session/CacheMissAlerts'
import { NotificationDispatcher } from '../features/notifications/NotificationDispatcher'
import { FeedbackNotifier } from '../features/feedback/FeedbackNotifier'
import { TeamNotifier } from '../features/channels/TeamNotifier'
import { JoinChannelHost } from '../features/channels/JoinChannelDialog'
import { OPEN_FILES_EVENT } from '../features/files/store'
import { FileLifecycle } from '../features/files/FileLifecycle'
import { FileConfirm } from '../features/files/FileConfirm'
import { WindowControls } from '../features/layout/WindowControls'
import { FirstLaunch } from '../features/onboarding/FirstLaunch'
import { WorkbenchTour } from '../features/onboarding/WorkbenchTour'
import { OPEN_RIGHT_WORKSPACE, openRightTab } from '../features/panel/workspaceStore'
import { LAST_OPEN_KEY, panelOpenFor, readOpenMap, saveOpenMap, withOpen } from '../features/panel/panelOpen'
import { CodingLayout } from '../features/coding/CodingLayout'
import { codingLayout } from '../features/coding/layoutStore'
import { getAppMode, useAppMode } from '../features/coding/mode'
import { usePaneHousekeeping } from '../features/panes/housekeeping'
import { MachineDialogs } from '../features/machines/MachineDialogs'
import { ProjectImport } from '../features/sidebar/ProjectImport'
import { WslCheckCard } from '../features/machines/WslCheckCard'
import { WhatsNewDialog } from '../features/update/WhatsNewDialog'
import { MachineStatus } from '../features/machines/MachineStatus'
import { showWorkbench, usePage } from '../features/layout/page'
import { CHANNEL_PANEL_WIDTH, ChannelsPage } from '../features/channels/ChannelsPage'
import { TaskBoardPage } from '../features/board/TaskBoardPage'
import { useTheme } from '../features/appearance/ThemeProvider'

/** 各栏宽度，需与对应组件的 class 保持一致（docs/ui/workbench.md §2.1） */
const SESSION_MIN_WIDTH = 464 // SessionView min-w-[464px]

/** 协作频道页：频道列表 + 时间线最小宽 + 成员面板（docs/ui/channels.md §3） */
const CHANNEL_LIST_WIDTH = 260
const CHANNEL_CENTER_MIN = 360
/** 任务看板最窄：再窄就横向滚动（每列最窄 260px） */
const BOARD_MIN_WIDTH = 560
const MEMBERS_KEY = 'pixelsky.channels.members-open.v2'
function fitsChannels(sidebarOpen: boolean, sidebarWidth: number): boolean {
  return (
    (sidebarOpen ? sidebarWidth : 0) + CHANNEL_LIST_WIDTH + CHANNEL_CENTER_MIN + CHANNEL_PANEL_WIDTH <=
    window.innerWidth
  )
}

/** 「两块独立」边框在主区左右各留一条缝（globals.css 的 --frame-gap = 4；设置还没写到 <html> 上时按默认的两块独立算） */
const BLOCK_GAP = 8
const frameGap = (): number => (document.documentElement.dataset.workbenchFrame === 'line' ? 0 : BLOCK_GAP)

/** 给定侧边栏、右侧面板的开合状态，当前窗口宽度能否放下所有打开的栏 */
function fits(sidebarOpen: boolean, panelOpen: boolean, sidebarWidth: number, panelWidth: number): boolean {
  const needed = (sidebarOpen ? sidebarWidth : 0) + SESSION_MIN_WIDTH + (panelOpen ? panelWidth : 0) + frameGap()
  return needed <= window.innerWidth
}

/** 布局：侧边栏 + 会话区（可拆成多个窗格，features/panes/）+ 右侧面板 */
export function App() {
  const { workbenchFrame } = useTheme()
  useI18n()
  const mode = useAppMode()
  // 主区显示工作台还是协作频道（docs/ui/channels.md §2）；工作台在频道页期间保持挂载
  const page = usePage()
  const onWorkbench = page === 'workbench'
  const comingSoon = useComingSoon()
  const preferredSidebarWidth = useLayoutSize('sidebar')
  const [windowWidth, setWindowWidth] = useState(window.innerWidth)
  const [sidebarOpen, setSidebarOpen] = useState(true)
  // 现在收着是因为放不下（不是用户点的）：窗口变宽放得下时展开回来
  const sidebarAutoClosed = useRef(false)
  const autoCloseSidebar = () => {
    sidebarAutoClosed.current = true
    setSidebarOpen(false)
  }
  const [panelMaximized, setPanelMaximized] = useState(false)
  // 没拖过时按窗口宽度自动算（docs/ui/workbench-ux-3.md §2.3）
  const savedPanelWidth = useLayoutSize('rightWorkspace')
  const toolsInset = useHeaderToolsInset()
  const panelLimits = panelWidthLimits(workbenchFrame, toolsInset)
  const panelMin = panelLimits.min
  // 三栏刚好塞满时分隔条的上下限会重合，侧栏展开时给右栏留一档方向键的余量。
  const panelFitMin = panelMin + 8
  const gap = workbenchFrame === 'block' ? BLOCK_GAP : 0
  const panelMax = Math.max(panelMin, windowWidth - (sidebarOpen ? preferredSidebarWidth : 0) - SESSION_MIN_WIDTH - gap)
  const panelWidth = Math.min(
    preferredPanelWidth(savedPanelWidth, windowWidth, preferredSidebarWidth, panelLimits),
    panelMax,
  )
  const panelFitWidth = Math.max(panelWidth, panelFitMin)
  // 多对话窗格：第一次渲染前读出保存的布局（没有记录时打开默认会话），docs/ui/multi-pane.md
  useState(() => startPanes(defaultSessionId))
  // 侧栏高亮当前窗格正在显示的会话；新会话（欢迎页）时为 null
  const current = usePaneState(s => focusedTab(s.layout))
  const sessionId = current && !isNewTab(current) && !isFileTab(current) ? current : null
  // 右侧面板按对话各自开合；没开合过的对话沿用最近一次；并排几个窗格时不按对话分
  const [openMap, setOpenMap] = useState(readOpenMap)
  const [lastOpen, setLastOpen] = useState(
    () =>
      (localStorage.getItem(LAST_OPEN_KEY) === 'true' || defaultPanelOpen) &&
      fits(true, true, preferredSidebarWidth, panelFitMin),
  )
  const panelKey = useRef('')
  panelKey.current = current ?? ''
  // 并排几个窗格时面板的开合整个窗口只算一份（panelOpenFor）
  const multiPane = usePaneState(s => leaves(s.layout.root).length > 1)
  let panelOpen = panelOpenFor(openMap, panelKey.current, lastOpen, multiPane)
  // 刚分出第二个窗格、刚合回一个窗格：面板保持眼前的样子，记到新的那一份上
  // （分出时最近一次可能是在别的对话里开合的；合回时剩下的对话自己记的可能是另一个样子）
  const paneWas = useRef({ multi: multiPane, open: panelOpen })
  if (multiPane !== paneWas.current.multi && paneWas.current.open !== panelOpen) {
    const shown = (panelOpen = paneWas.current.open)
    const key = panelKey.current
    if (multiPane) setLastOpen(shown)
    else setOpenMap(map => withOpen(map, key, shown))
  }
  paneWas.current = { multi: multiPane, open: panelOpen }
  // 事件回调里可能是旧闭包：对话从 ref 读，记到当时正在看的那个
  const setPanelOpen = (open: boolean) => {
    const key = panelKey.current
    setOpenMap(map => withOpen(map, key, open))
    setLastOpen(open)
  }
  // 频道页的最窄情况是 220px 紧凑列表 + 360px 时间线
  const sidebarMax = Math.max(
    240,
    Math.min(
      480,
      onWorkbench
        ? windowWidth - SESSION_MIN_WIDTH - gap - (panelOpen ? panelFitWidth : 0)
        : page === 'board'
          ? windowWidth - BOARD_MIN_WIDTH
          : windowWidth - 220 - CHANNEL_CENTER_MIN,
    ),
  )
  const sidebarWidth = Math.min(preferredSidebarWidth, sidebarMax)
  const [membersOpen, setMembersOpen] = useState(() => {
    try {
      return localStorage.getItem(MEMBERS_KEY) === 'true'
    } catch {
      return false
    }
  })
  // 放不下时成员面板自动隐藏，偏好不变
  const membersShown = membersOpen && fitsChannels(sidebarOpen, sidebarWidth)
  useEffect(() => {
    try {
      localStorage.setItem(MEMBERS_KEY, String(membersOpen))
    } catch {}
  }, [membersOpen])
  // 引擎系统：连接主进程（演示模式下什么都不做）；正在看的会话由 Workspace 统一标记
  useEngineBoot()
  // 设置 › 用量 里点「打开这个会话」：和在侧栏点一样，打开到当前窗格；
  // 代码模式下对话在右栏，右栏正显示通知 / 任务等别的视图（例如从「待处理」点「去回答」）时切回对话，不然看不到任何变化
  useOpenSessionRequests(id => {
    paneActions.open(id)
    if (getAppMode() === 'code') codingLayout.showRight('chat')
  })
  // 「正在看」标记和失效会话标签清理（两种模式都要跑）
  usePaneHousekeeping()
  useEffect(() => saveOpenMap(openMap), [openMap])
  useEffect(() => {
    try {
      localStorage.setItem(LAST_OPEN_KEY, String(lastOpen))
    } catch {}
  }, [lastOpen])
  useEffect(() => {
    const reveal = () => {
      // 代码模式下这些事件由 coding/routing.ts 接
      if (getAppMode() === 'code') return
      showWorkbench()
      setPanelOpen(true)
      if (sidebarOpen && !fits(true, true, preferredSidebarWidth, panelFitMin)) autoCloseSidebar()
    }
    const close = () => {
      if (getAppMode() === 'code') return
      setPanelOpen(false)
      setPanelMaximized(false)
    }
    const maximize = () => {
      if (getAppMode() === 'code') return
      showWorkbench()
      setPanelOpen(true)
      setPanelMaximized(v => !v)
    }
    const events = [OPEN_RIGHT_WORKSPACE, OPEN_FILES_EVENT, 'pixelsky:open-browser', 'pixelsky:open-task']
    events.forEach(name => window.addEventListener(name, reveal))
    window.addEventListener('pixelsky:panel-maximize', maximize)
    window.addEventListener('pixelsky:close-right-workspace', close)
    return () => {
      events.forEach(name => window.removeEventListener(name, reveal))
      window.removeEventListener('pixelsky:panel-maximize', maximize)
      window.removeEventListener('pixelsky:close-right-workspace', close)
    }
  }, [sidebarOpen, preferredSidebarWidth, panelFitMin])

  useEffect(() => {
    const toggleSidebarEvent = () => {
      if (getAppMode() !== 'code') toggleSidebar()
    }
    const togglePanelEvent = () => {
      if (getAppMode() !== 'code') togglePanel()
    }
    window.addEventListener('pixelsky:toggle-sidebar', toggleSidebarEvent)
    window.addEventListener('pixelsky:toggle-panel', togglePanelEvent)
    return () => {
      window.removeEventListener('pixelsky:toggle-sidebar', toggleSidebarEvent)
      window.removeEventListener('pixelsky:toggle-panel', togglePanelEvent)
    }
  })

  // 窗口缩窄到放不下时自动收起侧栏，变宽放得下时展开回来
  useEffect(() => {
    const apply = (resized: boolean) => {
      setWindowWidth(window.innerWidth)
      if (panelMaximized) return
      const move = sidebarOnResize({
        open: sidebarOpen,
        autoClosed: sidebarAutoClosed.current,
        panelOpen,
        fits: fits(true, panelOpen, preferredSidebarWidth, panelFitMin),
      })
      // 只在工作台可见时按右侧面板收侧栏；频道页的成员面板放不下时自己隐藏
      if (move === 'close' && mode === 'chat' && onWorkbench) autoCloseSidebar()
      // 只在窗口真的变了时展开：切对话、开合面板不带着侧栏一起动
      else if (move === 'open' && resized) {
        sidebarAutoClosed.current = false
        setSidebarOpen(true)
      }
    }
    apply(false)
    const onResize = () => apply(true)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [mode, sidebarOpen, panelOpen, preferredSidebarWidth, panelFitMin, panelMaximized, onWorkbench])

  // 窄窗口下侧边栏和右侧面板不同时打开：打开一个时如果放不下，就收起另一个
  const togglePanel = () => {
    // 任务看板没有右侧面板（docs/ui/task-board.md §2）
    if (page === 'board') return
    // 频道页：面板开关和 Ctrl+Alt+B 开合成员面板，放不下时先收起侧栏
    if (!onWorkbench) {
      const next = !membersShown
      if (next && sidebarOpen && !fitsChannels(true, sidebarWidth)) setSidebarOpen(false)
      setMembersOpen(next)
      return
    }
    const next = !panelOpen
    if (next && sidebarOpen && !fits(true, true, preferredSidebarWidth, panelFitMin)) autoCloseSidebar()
    setPanelOpen(next)
    if (!next) setPanelMaximized(false)
  }

  const toggleSidebar = () => {
    const next = !sidebarOpen
    if (onWorkbench && next && panelOpen && !fits(true, true, preferredSidebarWidth, panelFitWidth)) setPanelOpen(false)
    sidebarAutoClosed.current = false
    setSidebarOpen(next)
  }

  // 快捷键：Ctrl+B 侧边栏，Ctrl+Alt+B 右侧面板（macOS 用 ⌘），见 features/layout/shortcuts.ts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.defaultPrevented ||
        document.querySelector('[aria-modal="true"]') ||
        (document.activeElement instanceof HTMLElement && document.activeElement.closest('[data-terminal-input]'))
      )
        return
      // 新建任务 Ctrl+N：任务看板页里它是「新建卡片」、频道页里是「新建频道」，由页面自己处理（docs/ui/layout-v2.md §9）；
      // 演示模式弹「即将推出」
      const newTask =
        page !== 'board' && page !== 'channels' && NEW_TASK.match(e)
          ? isLive
            ? () => paneActions.open(null)
            : () => comingSoon(tr('sidebar.NewTaskButton.newTask'))
          : null
      const code = getAppMode() === 'code'
      const action = TOGGLE_SIDEBAR.match(e)
        ? code
          ? () => codingLayout.toggle('left')
          : toggleSidebar
        : TOGGLE_PANEL.match(e)
          ? code
            ? () => codingLayout.toggle('right')
            : togglePanel
          : code && TOGGLE_BOTTOM_PANEL.match(e)
            ? () => codingLayout.toggle('bottom')
            : OPEN_BUILTIN_BROWSER.match(e)
              ? () => openRightTab('browser')
              : newTask
      if (!action) return
      e.preventDefault()
      action()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  })

  return (
    <div className="flex h-full w-full overflow-hidden bg-app text-fg">
      <CacheMissAlerts />
      <NotificationDispatcher />
      <FeedbackNotifier />
      <PrivacyHost />
      <TeamNotifier />
      <JoinChannelHost />
      <MachineDialogs />
      <ProjectImport />
      <WslCheckCard />
      <WhatsNewDialog />
      <FileLifecycle />
      <FileConfirm />
      {mode === 'code' ? (
        <CodingLayout />
      ) : (
        <>
          {/* 侧边栏、右侧面板一直挂载，收起 / 展开带滑动动画（docs/ui/workbench.md §4.1） */}
          <SidebarFollow open={sidebarOpen} />
          <div data-vt-chat-sidebar className="relative flex shrink-0">
            <CollapsibleSlot open={sidebarOpen} width={sidebarWidth} side="left" slide>
              <ToolbarContext.Provider
                value={{ panelOpen, filesPanelOpen: panelOpen, onCloseFiles: () => setPanelOpen(false) }}
              >
                {/* 上面一排工具 + 侧栏（docs/ui/minimal-mode.md §18）：两块独立时侧栏是外框上的一张卡片 */}
                <div data-sidebar-column className="flex h-full w-full min-w-0 flex-col bg-sidebar">
                  <SidebarHeader onCollapse={() => setSidebarOpen(false)} />
                  <Sidebar selectedSessionId={onWorkbench ? sessionId : null} onSelectSession={paneActions.open} />
                </div>
              </ToolbarContext.Provider>
            </CollapsibleSlot>
            {sidebarOpen && (
              <ResizeHandle
                label={tr('App.resizeSidebar')}
                axis="x"
                className="sidebar-resize"
                value={sidebarWidth}
                min={240}
                max={sidebarMax}
                onChange={v => setLayoutSize('sidebar', v)}
                onCommit={v => setLayoutSize('sidebar', v, true)}
                onCancel={() => setLayoutSize('sidebar', preferredSidebarWidth, true)}
                onReset={() => setLayoutSize('sidebar', DEFAULT_SIDEBAR_WIDTH, true)}
              />
            )}
          </div>
          {/* 顶栏、会话与右面板直接拼接侧栏，主区不留外层间距或装饰轮廓。 */}
          <div
            className="workbench-surface flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
            data-sidebar={sidebarOpen ? 'open' : 'closed'}
          >
            <WorkspaceHeader
              sidebarOpen={sidebarOpen}
              panelOpen={panelOpen}
              onToggleSidebar={toggleSidebar}
              onTogglePanel={togglePanel}
              filesPanelOpen={panelOpen}
              onCloseFiles={() => setPanelOpen(false)}
              membersShown={membersShown}
            />
            <MachineStatus />
            {/* data-workbench-body：两块独立时对话卡片、面板卡片往上长到顶栏那一行（docs/ui/titlebar-tabs.md「三张卡片顶边齐」） */}
            <div data-workbench-body className="relative flex min-h-0 flex-1">
              {/* 频道页叠在工作台上面；工作台只是不可见（不用 display:none），窗格测量、终端、浏览器都保持原样 */}
              <div
                className={cn('workbench-content flex min-h-0 min-w-0 flex-1', !onWorkbench && 'invisible')}
                inert={!onWorkbench}
                aria-hidden={!onWorkbench || undefined}
              >
                <div
                  data-vt-chat-conversation
                  className={panelMaximized && panelOpen ? 'hidden' : 'relative flex min-h-0 min-w-0 flex-1 flex-col'}
                >
                  <Workspace
                    sidebarOpen={sidebarOpen}
                    panelOpen={panelOpen}
                    onToggleSidebar={toggleSidebar}
                    onTogglePanel={togglePanel}
                  />
                </div>
                <div
                  data-vt-chat-right
                  className="relative flex min-h-0 shrink-0"
                  style={
                    {
                      '--header-tools-inset': `${toolsInset}px`,
                      '--panel-tabs-left': panelMaximized && !sidebarOpen ? `${TOGGLE_RIGHT}px` : undefined,
                    } as CSSProperties
                  }
                >
                  <CollapsibleSlot
                    open={panelOpen}
                    width={panelMaximized ? windowWidth - (sidebarOpen ? sidebarWidth : 0) - gap : panelWidth}
                    side="right"
                  >
                    <RightPanel maximized={panelMaximized} visible={panelOpen} />
                  </CollapsibleSlot>
                  {panelOpen && !panelMaximized && (
                    <ResizeHandle
                      label={tr('workspace.width')}
                      axis="x"
                      scale={-1}
                      className="right-workspace-resize"
                      value={panelWidth}
                      min={panelMin}
                      max={panelMax}
                      onChange={v => setLayoutSize('rightWorkspace', v)}
                      onCommit={v => setLayoutSize('rightWorkspace', v, true)}
                      // Esc 撤回：回到拖动前（没拖过的仍按窗口宽度自动算），不存盘
                      onCancel={() => setLayoutSize('rightWorkspace', savedPanelWidth)}
                      onReset={() => setLayoutSize('rightWorkspace', null, true)}
                    />
                  )}
                </div>
              </div>
              {page === 'channels' && <ChannelsPage membersShown={membersShown} onToggleMembers={togglePanel} />}
              {page === 'board' && <TaskBoardPage />}
            </div>
          </div>
        </>
      )}
      {/* 第一次打开的欢迎页：盖住整个窗口，窗口按钮在它上面 */}
      <FirstLaunch />
      {/* 第一次进工作台的分步引导（docs/ui/feature-gaps-batch4.md §2） */}
      <WorkbenchTour />
      {/* Electron 按 DOM 顺序收集拖动区域；窗口按钮必须在全部 drag 区域之后排除。 */}
      <WindowControls />
    </div>
  )
}
