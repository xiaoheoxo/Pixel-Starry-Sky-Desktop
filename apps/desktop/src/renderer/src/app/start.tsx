// 界面的根渲染；由 main.tsx 在装入演示数据（如果是演示模式）之后动态加载
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '../styles/globals.css'
import { App } from './App'
import { ThemeProvider } from '../features/appearance/ThemeProvider'
import { SettingsProvider } from '../features/settings/SettingsProvider'
import { ExtStoreToastHost } from '@/features/extstore/ToastHost'
import { ExtCommandHost } from '@/features/extpacks/commands/ExtCommandHost'
import { ComingSoonProvider } from '../ui'
// 字体、强调色和配色设置在第一次渲染前就写到 <html> 上，避免启动时先闪一下默认字体
import '../features/appearance/fonts'
import '../features/appearance/accent'
import '../features/appearance/customTheme'
import { WallpaperLayer } from '../features/appearance/WallpaperLayer'
import { startGlass } from '../features/appearance/glass'
import { SearchProvider } from '../features/search/SearchProvider'
import { I18nProvider } from '../i18n/I18nProvider'
import { SessionActionsProvider } from '../features/sidebar/SessionActions'
import { ArchiveOldHost } from '../features/sidebar/ArchiveOldHost'
import { ArchivedDeleteHost } from '../features/sidebar/ArchivedDeleteHost'
import { TerminalProvider } from '../features/terminal/TerminalProvider'
import { ResumeHost } from '../features/resume/ResumeHost'
import { ExportHost } from '../features/export/ExportDialog'
import { ShareHost } from '../features/share/ShareDialog'
import { ResumeHintHost } from '../features/resume/ResumeHintHost'
import { CommandPaletteProvider } from '../features/commands/CommandPaletteProvider'
import { ShortcutsHelp } from '../features/layout/ShortcutsHelp'
import { installRendererErrorLog, reactRootErrorOptions } from '../features/logs/rendererErrors'
import { installLongTaskLog } from '../features/logs/longTasks'
import { installPerformanceCapture } from '../features/logs/performanceCapture'
import { installFrameStallLog } from '../features/logs/frameStall'
import { installMemorySampler } from '../features/logs/memorySampler'
import { observeRetainedSessions } from '../features/engine/store'
import { cancelSessionSwitch, installInputClock } from '../features/logs/switchTiming'
import { timeFocusedSession } from '../features/panes/store'
import { subscribeAppMode } from '../features/coding/mode'
import { subscribePage } from '../features/layout/page'
import { RecoveredNotice } from '../features/recovery/RecoveredNotice'
import { SettingsSyncRunner } from '../features/settings/sync/RestoreNotice'
import { MainActionHost } from '../features/settings/MainActionHost'
import { WorkspaceReporter } from '../features/settings/WorkspaceReporter'
import { AuthDialogHost } from '../features/model-channels/AuthDialog'
import { BranchDialogHost } from '../features/session/branch/BranchViews'
import { startPrivacyVeil } from '../ui/privacy/veil'
import { startWindowActivity } from '../features/layout/windowActivity'
import { startAutoSave } from '../features/editor/autoSave'
import { startLoopClock } from '../features/layout/loopClock'
import { startPerfTier } from '../features/layout/perfTier'

document.documentElement.dataset.platform = window.pixelsky?.platform ?? 'web'
// 页面报错、未处理的 Promise 拒绝写进本机日志（docs/ui/logging.md §4.5）
installRendererErrorLog()
// 直播隐私模式：第一帧之前就盯住页面（docs/ui/stream-privacy.md）
startPrivacyVeil()
// 界面一次卡住超过 2 秒记一条（docs/ui/logging.md §4.9）
installLongTaskLog()
const stopCapture = installPerformanceCapture()
if (import.meta.hot) import.meta.hot.dispose(stopCapture)
// 窗口在前台却连着 3 秒画不出一帧（GPU 进程卡住）记一条（docs/ui/logging.md §4.9）
installFrameStallLog()
// 每隔一阵把界面的内存数报给主进程，写进本机日志（docs/ui/renderer-memory.md §3.2）
installMemorySampler()
const engine = window.pixelsky?.engine
if (engine?.retainHistories) {
  const stop = observeRetainedSessions(ids => engine.retainHistories(ids))
  if (import.meta.hot) import.meta.hot.dispose(stop)
}
// 窗口不在前台时暂停循环动画（docs/ui/performance.md）
startWindowActivity()
// 内置编辑器的自动保存（设置 › 编辑器 › 自动保存，默认关）
startAutoSave()
// 转圈、闪烁的点对齐同一个节奏（docs/ui/motion-proposal.html）
startLoopClock()
// 动画档位：插电、不卡时转圈平滑转，用电池或刚卡过时省电（docs/ui/performance.md §5.3）
startPerfTier()
// 毛玻璃：当前主题带玻璃才生效（docs/ui/glass-effect.md）
startGlass()
// 记最近一次点击、按键：切换对话慢时记日志用（docs/ui/performance.md §5.2 B1）
installInputClock()
subscribeAppMode(() => timeFocusedSession())
subscribePage(cancelSessionSwitch)

createRoot(document.getElementById('root')!, reactRootErrorOptions).render(
  <StrictMode>
    <I18nProvider>
      <ThemeProvider>
        <WallpaperLayer />
        <SettingsSyncRunner />
        <ComingSoonProvider>
          <SettingsProvider>
            <SearchProvider>
              <SessionActionsProvider>
                <TerminalProvider>
                  <CommandPaletteProvider>
                    <App />
                    <ShortcutsHelp />
                    <AuthDialogHost />
                    <BranchDialogHost />
                    <ArchiveOldHost />
                    <ArchivedDeleteHost />
                    <ResumeHost />
                    <ExportHost />
                    <ShareHost />
                    <ResumeHintHost />
                    <RecoveredNotice />
                    <ExtStoreToastHost />
                    <ExtCommandHost />
                    <MainActionHost />
                    <WorkspaceReporter />
                  </CommandPaletteProvider>
                </TerminalProvider>
              </SessionActionsProvider>
            </SearchProvider>
          </SettingsProvider>
        </ComingSoonProvider>
      </ThemeProvider>
    </I18nProvider>
  </StrictMode>,
)
