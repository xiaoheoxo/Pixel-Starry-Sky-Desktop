import { machineOf, openMachineManager, openWorkspacePicker } from '@/features/machines/store'
import { getPrivacy, togglePrivacy } from '@/ui/privacy/store'
import { openResumePicker } from '@/features/resume/store'
import { openWorkbenchTour } from '@/features/onboarding/tourSteps'
import { isChatProject } from '@pixelsky/protocol'
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal, flushSync } from 'react-dom'
import {
  Inbox,
  Bell,
  BellOff,
  Code2,
  Download,
  Eye,
  EyeOff,
  Command,
  File,
  History,
  FolderOpen,
  GitBranch,
  Globe,
  Hash,
  Keyboard,
  LayoutDashboard,
  ListChecks,
  Package,
  Puzzle,
  MessageSquare,
  MessageSquareQuote,
  PanelLeft,
  PanelRight,
  Palette,
  Search,
  Settings,
  Share2,
  Signpost,
  Split,
  SquareKanban,
  TerminalSquare,
  X,
  Zap,
  type LucideIcon,
} from 'lucide-react'
import { Eye as EyeIcon, FilePlus2, ListTree as ListTreeIcon, MessagesSquare as ChatIcon } from 'lucide-react'
import { pickOutsideFiles } from '@/features/coding/left/files/openOutside'
import { setViewMode } from '@/features/session/viewMode'
import { channelActions, getChannels } from '@/features/channels/store'
import { listedChannels } from '@/features/channels/teamModel'
import { useI18n } from '@/i18n/I18nProvider'
import { useSettings } from '@/features/settings/SettingsProvider'
import { OPEN_SESSION_EVENT } from '@/features/engine/openRequests'
import type { SectionId } from '@/features/settings/SettingsDialog'
import { useOpenSearch } from '@/features/search/SearchProvider'
import { useTerminalUi } from '@/features/terminal/TerminalProvider'
import { terminalState } from '@/features/terminal/store'
import { getActiveWorkspace, useActiveWorkspace } from '@/features/editor/target'
import { cn, Kbd, useToast } from '@/ui'
import {
  CLOSE_TAB,
  COMMAND_PALETTE,
  NEW_TASK,
  NEW_TERMINAL,
  OPEN_BUILTIN_BROWSER,
  OPEN_SEARCH,
  OPEN_SETTINGS,
  QUOTE_SELECTION,
  SHORTCUTS_HELP,
  SPLIT_DOWN,
  SPLIT_RIGHT,
  TOGGLE_BOTTOM_PANEL,
  TOGGLE_PANEL,
  TOGGLE_PRIVACY,
  TOGGLE_SIDEBAR,
  TOGGLE_TERMINAL,
  ZOOM_PANE,
} from '@/features/layout/shortcuts'
import { isMac } from '@/features/layout/keybindings'
import { formatBinding } from '@/features/layout/keybindingModel'
import { getPaneState, paneActions } from '@/features/panes/store'
import { SHORTCUTS_HELP_EVENT } from '@/features/layout/ShortcutsHelp'
import { getPage, setPage, showWorkbench } from '@/features/layout/page'
import { extStoreCommands } from '@/features/extstore/commands'
import { getPackState } from '@/features/extpacks/store'
import { commandBlock, packCommands } from '@/features/extpacks/commands/model'
import { editorSnapshot, runPackCommand } from '@/features/extpacks/commands/ExtCommandHost'
import { checkExtUpdates } from '@/features/extstore/store'
import { getNotificationPrefs, setNotificationPrefs } from '@/features/settings/notifications'
import { requestGitAction } from '@/features/panel/git/GitPanel'
import { focusedTab, isFileTab, isNewTab, findLeaf } from '@/features/panes/tree'
import { useTheme } from '@/features/appearance/ThemeProvider'
import { allMessages, getLocale, tr, translateMessage, type TranslationKey } from '@/i18n/core'
import { useSessionActions, type SessionTarget } from '@/features/sidebar/SessionActions'
import { getEngineState } from '@/features/engine/store'
import { getPanelLayout, getPanelScope, openRightTab } from '@/features/panel/workspaceStore'
import { getFiles, saveFile, showFiles } from '@/features/files/store'
import { quoteSelection } from '@/features/editor/code/CodeEditor'
import { isDemo, projects } from '@/data'
import { groupCommands, rankCommands } from './rank'
import { getAppMode, setAppMode } from '@/features/coding/mode'
import { codingLayout } from '@/features/coding/layoutStore'
import { demoSessionChanges } from '@/data/demo'
import { openExport } from '@/features/export/store'
import { openShare } from '@/features/share/store'
import { hasExportable } from '@/features/export/model'

interface CommandItem {
  id: string
  label: string
  keywords: string
  category: string
  icon: LucideIcon
  shortcut?: string
  reason?: string
  valid?: () => boolean
  run: () => void | boolean | Promise<unknown>
}
const PANE_COMMANDS = new Set(['pane.right', 'pane.down', 'pane.maximize', 'pane.close', 'pane.next'])
const Context = createContext<{ open(): void; isOpen: boolean } | null>(null)
const HISTORY_KEY = isDemo ? 'pixelsky.command-history.demo' : 'pixelsky.command-history'
function history(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(HISTORY_KEY) ?? '[]')
    return Array.isArray(v) ? v.filter(x => typeof x === 'string').slice(0, 8) : []
  } catch {
    return []
  }
}
/** 侧栏里的会话 → 归档、改名等操作的目标；输入框的 /archive 也用（session/appCommands.ts） */
export function sessionTarget(id: string | null): SessionTarget | null {
  if (!id || isFileTab(id) || isNewTab(id)) return null
  if (isDemo) {
    const s = projects.flatMap(p => [...p.sessions, ...(p.archived ?? [])]).find(s => s.id === id),
      change = demoSessionChanges()[id]
    if (!s || change?.deleted) return null
    return {
      id,
      title: change?.title ?? s.title,
      archived: !!(change?.archivedAt ?? s.archivedAt),
      bottomed: !!(change?.bottomedAt ?? s.bottomedAt),
      running: !change?.stopped && s.status === 'running',
    }
  }
  const state = getEngineState(),
    s = state.snapshots[id],
    summary = state.sessions.find(s => s.record.id === id),
    r = s?.record ?? summary?.record
  return r
    ? {
        id,
        title: r.title,
        archived: !!r.archivedAt,
        bottomed: !!r.bottomedAt,
        running: (s?.state ?? summary?.state ?? 'idle') !== 'idle',
      }
    : null
}
export function CommandPaletteProvider({ children }: { children: ReactNode }) {
  const { t } = useI18n(),
    settings = useSettings(),
    openSearch = useOpenSearch(),
    terminal = useTerminalUi(),
    theme = useTheme(),
    workspace = useActiveWorkspace(),
    sessions = useSessionActions(),
    toast = useToast()
  const [open, setOpen] = useState(false),
    [commands, setCommands] = useState<CommandItem[]>([]),
    [query, setQuery] = useState(''),
    [selected, setSelected] = useState(0),
    [recent, setRecent] = useState(history)
  const input = useRef<HTMLInputElement>(null),
    popup = useRef<HTMLDivElement>(null),
    list = useRef<HTMLDivElement>(null),
    returnFocus = useRef<HTMLElement | null>(null),
    executing = useRef(false)
  const build = (): CommandItem[] => {
    const layout = getPaneState().layout,
      tab = focusedTab(layout),
      pane = layout.focused,
      target = sessionTarget(tab),
      file =
        getFiles().tabs.find(f => f.id === tab) ??
        getFiles().tabs.find(f => f.id === getPanelLayout(getPanelScope()).active),
      ref = workspace.ref
    const terminalId = terminal.activeId,
      projectId =
        ref?.projectId ??
        (ref?.sessionId ? getEngineState().sessions.find(s => s.record.id === ref.sessionId)?.record.projectId : null)
    const samePane = () =>
      !!findLeaf(getPaneState().layout.root, pane) &&
      getPaneState().layout.focused === pane &&
      focusedTab(getPaneState().layout) === tab
    // 「对话」不在项目列表里，但有自己的文件夹：终端、文件这些照样能用
    const hasProject = () =>
      !!ref &&
      (isDemo || (!!projectId && (isChatProject(projectId) || getEngineState().projects.some(p => p.id === projectId))))
    const hasFile = () => !!file && getFiles().tabs.some(f => f.id === file.id)
    const hasSession = () => !!target && !!sessionTarget(target.id)
    const items: CommandItem[] = []
    const add = (
      id: string,
      key: TranslationKey,
      category: TranslationKey,
      icon: LucideIcon,
      run: CommandItem['run'],
      shortcut?: string,
      valid?: () => boolean,
      reason?: string,
    ): void => {
      const words = allMessages[key]
      items.push({
        id,
        label: tr(key),
        keywords: words.zh + ' ' + words.en,
        category: tr(category),
        icon,
        run,
        shortcut,
        valid,
        reason: valid && !valid() ? (reason ?? t('palette.unavailable')) : undefined,
      })
    }
    add(
      'task.new',
      'palette.newTask',
      'terminal.categoryWorkbench',
      File,
      () => {
        paneActions.open(null)
      },
      NEW_TASK.label,
      samePane,
    )
    // 接着终端里的 Claude Code / Codex 会话（docs/ui/claude-resume.md、codex-resume.md §2.1），各一条入口：按当前项目打开选择框；远程机器上暂不支持
    // 对话不能接：它的文件夹在 chats/ 下，按它找旧会话会扫到所有对话
    const remoteWorkspace = machineOf(ref?.sessionId ?? ref?.projectId) !== 'local'
    add(
      'resume.open.claude',
      'resume.open.claude',
      'terminal.categoryWorkbench',
      History,
      () => {
        openResumePicker({ engine: 'claude', projectId: projectId ?? (isDemo ? 'demo' : null) })
      },
      undefined,
      () => hasProject() && !isChatProject(projectId) && !remoteWorkspace,
      remoteWorkspace ? t('resume.remote') : undefined,
    )
    // Codex 没装好（不是已就绪、也不是只差登录）时灰掉；演示模式没有引擎信息，照常可用
    const codex = getEngineState().engines.find(e => e.id === 'codex')
    const codexMissing = !isDemo && !!codex && codex.status !== 'ready' && codex.status !== 'unauthenticated'
    add(
      'resume.open.codex',
      'resume.open.codex',
      'terminal.categoryWorkbench',
      History,
      () => {
        openResumePicker({ engine: 'codex', projectId: projectId ?? (isDemo ? 'demo' : null) })
      },
      undefined,
      () => hasProject() && !remoteWorkspace && !codexMissing,
      remoteWorkspace ? t('resume.remote') : codexMissing ? t('resume.open.codexMissing') : undefined,
    )
    add('nav.workbench', 'nav.workbench', 'terminal.categoryWorkbench', LayoutDashboard, showWorkbench)
    add('nav.channels', 'nav.channels', 'terminal.categoryWorkbench', MessageSquare, () => setPage('channels'))
    add('needs.open', 'needs.open', 'terminal.categoryWorkbench', Inbox, () => {
      setPage('channels')
      channelActions.openNeeds(true)
    })
    add('doing.open', 'unify.doing.open', 'terminal.categoryWorkbench', Zap, () => {
      setPage('channels')
      channelActions.openNeeds(true, 'doing')
    })
    // 跳到某个频道（docs/ui/channels-unify.md §2）：归档的不列
    // 挂在团队频道下面的「我的协作」不单独列
    for (const c of listedChannels(getChannels().channels)) {
      if (c.archivedAt) continue
      items.push({
        id: `channel:${c.id}`,
        label: `# ${c.name}`,
        keywords: [c.name, c.topic ?? ''].join(' '),
        category: tr('channels.title'),
        icon: Hash,
        run: () => {
          setPage('channels')
          channelActions.openNeeds(false)
          channelActions.select(c.id)
        },
      })
    }
    add('board.open', 'board.open', 'terminal.categoryWorkbench', SquareKanban, () => setPage('board'))
    add(
      'browser.open',
      'shortcuts.openBrowser',
      'terminal.categoryWorkbench',
      Globe,
      () => openRightTab('browser'),
      OPEN_BUILTIN_BROWSER.label,
    )
    add('inbox.open', 'projectTools.inbox.palette', 'terminal.categoryWorkbench', ListChecks, () =>
      openRightTab('tasks'),
    )
    add(
      'artifacts.open',
      'artifacts.palette',
      'terminal.categoryWorkbench',
      Package,
      () => openRightTab('artifacts'),
      undefined,
      hasProject,
      t('terminal.chooseProject'),
    )
    // Git（docs/ui/git-panel.md §6）
    add(
      'git.open',
      'git.palette.open',
      'terminal.categoryWorkbench',
      GitBranch,
      () => openRightTab('git'),
      undefined,
      hasProject,
      t('terminal.chooseProject'),
    )
    for (const [action, key] of [
      ['history', 'git.palette.history'],
      ['pull', 'git.palette.pull'],
      ['push', 'git.palette.push'],
      ['fetch', 'git.palette.fetch'],
      ['branch', 'git.palette.branch'],
    ] as const)
      add(
        'git.' + action,
        key,
        'terminal.categoryWorkbench',
        GitBranch,
        () => {
          openRightTab('git')
          requestGitAction(action)
        },
        undefined,
        hasProject,
        t('terminal.chooseProject'),
      )
    add('machines.switch', 'machines.switch', 'terminal.categoryWorkbench', TerminalSquare, openMachineManager)
    add('workspace.switch', 'machines.workspace', 'terminal.categoryWorkbench', FolderOpen, () => openWorkspacePicker())
    add('search.open', 'terminal.openSearch', 'terminal.categoryWorkbench', Search, openSearch, OPEN_SEARCH.label)
    // 对话查看模式（docs/ui/view-mode.md §6）
    add('viewMode.normal', 'viewMode.paletteNormal', 'terminal.categoryWorkbench', EyeIcon, () => setViewMode('normal'))
    add('viewMode.chat', 'viewMode.paletteChat', 'terminal.categoryWorkbench', ChatIcon, () => setViewMode('chat'))
    add('viewMode.detailed', 'viewMode.paletteDetailed', 'terminal.categoryWorkbench', ListTreeIcon, () =>
      setViewMode('detailed'),
    )
    add(
      'sidebar.toggle',
      'terminal.toggleSidebar',
      'terminal.categoryWorkbench',
      PanelLeft,
      () => {
        window.dispatchEvent(new CustomEvent('pixelsky:toggle-sidebar'))
      },
      TOGGLE_SIDEBAR.label,
    )
    add(
      'panel.toggle',
      'terminal.togglePanel',
      'terminal.categoryWorkbench',
      PanelRight,
      () => {
        window.dispatchEvent(new CustomEvent('pixelsky:toggle-panel'))
      },
      TOGGLE_PANEL.label,
    )
    add(
      'files.show',
      'palette.showFiles',
      'terminal.categoryWorkbench',
      FolderOpen,
      () => showFiles(ref!),
      undefined,
      hasProject,
      t('terminal.chooseProject'),
    )
    const size = () => {
      const r = document.querySelector('.pane-area')?.getBoundingClientRect()
      return { width: r?.width ?? 0, height: r?.height ?? 0 }
    }
    // 协作频道页时窗格不可见，窗格命令不可用（docs/ui/channels.md §2）
    const workbenchPane = () => getPage() === 'workbench' && samePane()
    add(
      'pane.right',
      'palette.splitRight',
      'palette.panes',
      Split,
      () => {
        const before = getPaneState().layout
        paneActions.split('row', size())
        return getPaneState().layout !== before
      },
      SPLIT_RIGHT.label,
      workbenchPane,
    )
    add(
      'pane.down',
      'palette.splitDown',
      'palette.panes',
      Split,
      () => {
        const before = getPaneState().layout
        paneActions.split('col', size())
        return getPaneState().layout !== before
      },
      SPLIT_DOWN.label,
      workbenchPane,
    )
    add(
      'pane.maximize',
      'palette.maximize',
      'palette.panes',
      Split,
      paneActions.toggleMaximize,
      ZOOM_PANE.label,
      workbenchPane,
    )
    add(
      'pane.close',
      'palette.closeTab',
      'palette.panes',
      X,
      async () => {
        if (tab) await paneActions.closeTab(pane, tab)
        return !findLeaf(getPaneState().layout.root, pane)?.tabs.includes(tab ?? '')
      },
      CLOSE_TAB.label,
      () => workbenchPane() && !!tab,
    )
    add(
      'pane.next',
      'palette.nextPane',
      'palette.panes',
      PanelRight,
      () => paneActions.cycleFocus(1),
      // 固定键（CYCLE_PANE 的「下一个」）：macOS ⌥⌘→
      formatBinding({ code: 'ArrowRight', mod: true, alt: true, shift: false }, isMac),
      workbenchPane,
    )
    add(
      'file.save',
      'palette.saveFile',
      'palette.files',
      File,
      () => saveFile(file!.id),
      // 编辑器自己的保存键，不能自定义：macOS ⌘S
      formatBinding({ code: 'KeyS', mod: true, alt: false, shift: false }, isMac),
      () => hasFile() && file?.document?.kind === 'text' && !file.document.readonly,
      t('palette.noFile'),
    )
    // 把选中的代码引用到对话（docs/ui/editor-quote.md）
    add(
      'file.quote',
      'editor.quote.palette',
      'palette.files',
      MessageSquareQuote,
      () => {
        const error = quoteSelection(file!.id)
        if (error) toast(error)
      },
      QUOTE_SELECTION.label,
      () => hasFile() && file?.document?.kind === 'text',
      t('palette.noFile'),
    )
    add(
      'file.external',
      'palette.external',
      'palette.files',
      FolderOpen,
      async () => {
        if (isDemo) return false
        await window.pixelsky!.editor.open(file?.ref ?? ref!, undefined, file?.path)
      },
      undefined,
      hasProject,
      t('terminal.chooseProject'),
    )
    add(
      'file.folder',
      'palette.openFolder',
      'palette.files',
      FolderOpen,
      async () => {
        if (isDemo) return false
        await window.pixelsky!.files.reveal(ref!)
      },
      undefined,
      hasProject,
      t('terminal.chooseProject'),
    )
    add(
      'file.copyPath',
      'palette.copyPath',
      'palette.files',
      File,
      async () => {
        if (isDemo) return false
        await window.pixelsky!.files.copyPath(file!.ref, file!.path)
      },
      undefined,
      hasFile,
      t('palette.noFile'),
    )
    add(
      'session.export',
      'export.command',
      'palette.sessions',
      Download,
      () => openExport({ sessionId: target!.id }),
      undefined,
      () => hasSession() && hasExportable(getEngineState().snapshots[target!.id]?.items),
      hasSession() ? t('export.command.empty') : t('palette.noSession'),
    )
    // 把整个会话发到频道（docs/ui/feature-gaps-batch4.md §3）
    add(
      'session.share',
      'share.command',
      'palette.sessions',
      Share2,
      () => openShare({ sessionId: target!.id }),
      undefined,
      () => hasSession() && hasExportable(getEngineState().snapshots[target!.id]?.items),
      hasSession() ? t('export.command.empty') : t('palette.noSession'),
    )
    add(
      'session.rename',
      'session.rename',
      'palette.sessions',
      File,
      () => sessions.requestResult('rename', sessionTarget(target!.id)!),
      undefined,
      hasSession,
      t('palette.noSession'),
    )
    add(
      'session.bottom',
      target?.bottomed ? 'session.unbottom' : 'session.bottom',
      'palette.sessions',
      File,
      () => sessions.requestResult('bottom', sessionTarget(target!.id)!),
      undefined,
      hasSession,
      t('palette.noSession'),
    )
    add(
      'session.archive',
      target?.archived ? 'session.restore' : 'session.archive',
      'palette.sessions',
      File,
      () => sessions.requestResult(target!.archived ? 'restore' : 'archive', sessionTarget(target!.id)!),
      undefined,
      hasSession,
      t('palette.noSession'),
    )
    add(
      'session.delete',
      'session.delete',
      'palette.sessions',
      X,
      () => sessions.requestResult('delete', sessionTarget(target!.id)!),
      undefined,
      hasSession,
      t('palette.noSession'),
    )
    add(
      'terminal.toggle',
      terminal.open ? 'terminal.collapse' : 'terminal.expand',
      'terminal.categoryTerminal',
      TerminalSquare,
      terminal.toggle,
      TOGGLE_TERMINAL.label,
    )
    add('terminal.focus', 'terminal.focus', 'terminal.categoryTerminal', TerminalSquare, terminal.focus)
    add(
      'terminal.new',
      'terminal.new',
      'terminal.categoryTerminal',
      TerminalSquare,
      () => terminal.create(ref),
      NEW_TERMINAL.label,
      hasProject,
      t('terminal.chooseProject'),
    )
    for (const action of ['rename', 'search', 'repair', 'clear', 'restart', 'close'] as const)
      add(
        'terminal.' + action,
        ('terminal.' + action) as TranslationKey,
        'terminal.categoryTerminal',
        TerminalSquare,
        () => terminal.request(action, terminalId!),
        undefined,
        () => !!terminalId && terminalState().terminals.some(r => r.id === terminalId),
        t('terminal.noTerminals'),
      )
    // 终端分屏（docs/ui/terminal-toolbar-status.md §5）
    for (const dir of ['right', 'down'] as const)
      add(
        'terminal.split.' + dir,
        dir === 'down' ? 'terminal.splitDown' : 'terminal.splitRight',
        'terminal.categoryTerminal',
        TerminalSquare,
        () => terminal.splitTo(dir),
        undefined,
        () => !!terminalId && terminalState().terminals.some(r => r.id === terminalId),
        t('terminal.noTerminals'),
      )
    add(
      'terminal.unsplit',
      'terminal.unsplit',
      'terminal.categoryTerminal',
      TerminalSquare,
      terminal.unsplit,
      undefined,
      () => !!terminal.split,
    )
    // 会话 TUI 终端嵌在会话里，终端面板选不到
    for (const r of terminalState().terminals.filter(t => !t.sessionId))
      items.push({
        id: 'terminal.select:' + r.id,
        label: t('palette.selectTerminal', { name: r.title }),
        keywords: r.title + ' ' + r.projectName + ' terminal 终端',
        category: t('terminal.title'),
        icon: TerminalSquare,
        valid: () => terminalState().terminals.some(v => v.id === r.id),
        run: () => terminal.select(r.id),
      })
    for (const [section, key] of [
      ['appearance', 'terminal.openAppearance'],
      ['plugins', 'terminal.openPlugins'],
      ['skills', 'plugins.manageSkills'],
      ['terminal', 'terminal.settings'],
      ['models', 'palette.models'],
      ['shortcuts', 'terminal.openShortcuts'],
      ['notifications', 'notifications.palette.open'],
      ['feedback', 'feedback.palette.open'],
    ] as const)
      add('settings.' + section, key, 'terminal.categorySettings', Settings, () =>
        settings.openSettings(section as SectionId),
      )
    // 扩展的命令（docs/ui/extension-commands-plan.md §5.2）
    for (const c of packCommands(getPackState(), getLocale())) {
      if (!c.where.includes('palette')) continue
      const label = tr('extCommands.label', { name: c.packName, title: c.title })
      const block = () => commandBlock(c, editorSnapshot())
      const blocked = block()
      items.push({
        id: `ext:${c.packKey}:${c.id}`,
        label,
        keywords: `${label} ${c.description ?? ''}`,
        category: tr('extCommands.category'),
        icon: Puzzle,
        shortcut: c.binding ? formatBinding(c.binding, isMac) : undefined,
        valid: () => !block(),
        reason: blocked
          ? tr(blocked === 'editor' ? 'extCommands.needsEditor' : 'extCommands.needsSelection')
          : undefined,
        run: () => runPackCommand(c),
      })
    }
    for (const c of extStoreCommands({ openSettings: s => settings.openSettings(s), checkUpdates: checkExtUpdates }))
      add(c.id, c.key, 'terminal.categorySettings', Settings, c.run)
    add(
      'help.shortcuts',
      'shortcuts.help.action',
      'terminal.categorySettings',
      Keyboard,
      () => void window.dispatchEvent(new Event(SHORTCUTS_HELP_EVENT)),
      SHORTCUTS_HELP.label,
    )
    // 重看第一次进工作台的分步引导（docs/ui/feature-gaps-batch4.md §2）
    add('help.tour', 'onboarding.tour.reopen', 'terminal.categorySettings', Signpost, openWorkbenchTour)
    add(
      'settings.open',
      'terminal.openSettings',
      'terminal.categorySettings',
      Settings,
      () => settings.openSettings(),
      OPEN_SETTINGS.label,
    )
    add(
      'privacy.toggle',
      getPrivacy().on ? 'privacy.turnOff' : 'privacy.turnOn',
      'terminal.categorySettings',
      getPrivacy().on ? EyeOff : Eye,
      togglePrivacy,
      TOGGLE_PRIVACY.label,
    )
    // 勿扰（docs/ui/notifications.md §2）
    add('notifications.dndHour', 'notifications.palette.dndHour', 'terminal.categorySettings', Bell, () =>
      setNotificationPrefs({ dndUntil: Date.now() + 3600_000 }),
    )
    add(
      'notifications.dndOff',
      'notifications.dnd.end',
      'terminal.categorySettings',
      BellOff,
      () => setNotificationPrefs({ dndUntil: null }),
      undefined,
      () => {
        const until = getNotificationPrefs().dndUntil
        return until !== null && until > Date.now()
      },
    )
    for (const [mode, key] of [
      ['light', 'palette.light'],
      ['dark', 'palette.dark'],
      ['system', 'palette.system'],
    ] as const)
      add('theme.' + mode, key, 'terminal.categorySettings', Palette, () => theme.setPreference(mode))
    // 代码模式（docs/ui/coding-mode-impl.md §7 W3a）
    const code = getAppMode() === 'code'
    add(
      'mode.switch',
      code ? 'coding.shell.cmd.modeChat' : 'coding.shell.cmd.modeCode',
      'terminal.categoryWorkbench',
      code ? MessageSquare : Code2,
      () => setAppMode(code ? 'chat' : 'code'),
    )
    if (code) {
      const cat = 'terminal.categoryWorkbench'
      add('coding.toggleLeft', 'coding.shell.cmd.toggleLeft', cat, PanelLeft, () => codingLayout.toggle('left'))
      add('coding.toggleRight', 'coding.shell.cmd.toggleRight', cat, PanelRight, () => codingLayout.toggle('right'))
      add(
        'coding.toggleBottom',
        'coding.shell.toggleBottomPanel',
        cat,
        TerminalSquare,
        () => codingLayout.toggle('bottom'),
        TOGGLE_BOTTOM_PANEL.label,
      )
      add('coding.viewFiles', 'coding.shell.cmd.viewFiles', cat, FolderOpen, () => codingLayout.showLeft('files'))
      // 打开项目外的本机文件（docs/ui/scratch-files.md §0；Ctrl+O 已是切换查看模式，不给默认快捷键）
      add('coding.openOutside', 'coding.files.openCommand', cat, FilePlus2, () => {
        void pickOutsideFiles(getActiveWorkspace().ref).then(error => error && toast(error))
      })
      add('coding.viewSearch', 'coding.shell.cmd.viewSearch', cat, Search, () => codingLayout.showLeft('search'))
      add('coding.viewGit', 'coding.shell.cmd.viewGit', cat, GitBranch, () => codingLayout.showLeft('git'))
      add('coding.viewConversations', 'coding.shell.cmd.viewConversations', cat, MessageSquare, () =>
        codingLayout.showLeft('conversations'),
      )
      add('coding.aiCommands', 'coding.shell.cmd.aiCommands', cat, TerminalSquare, () =>
        codingLayout.showBottom('aiCommands'),
      )
      // 代码模式没有窗格，分屏 / 缩放 / 关闭窗格的命令不显示
      return items.filter(item => !PANE_COMMANDS.has(item.id))
    }
    return items
  }
  const close = useCallback((restore = true): void => {
    setOpen(false)
    if (restore)
      requestAnimationFrame(() => {
        if (returnFocus.current?.isConnected) returnFocus.current.focus({ preventScroll: true })
      })
  }, [])
  const show = (): void => {
    if (
      executing.current ||
      document.querySelector('[aria-modal="true"]:not([data-global-search]):not([data-command-palette])')
    )
      return
    window.dispatchEvent(new Event('pixelsky:close-search-for-command'))
    returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setCommands(build())
    setQuery('')
    setSelected(0)
    setRecent(history())
    setOpen(true)
  }
  useEffect(() => {
    const key = (e: KeyboardEvent): void => {
      if (COMMAND_PALETTE.match(e) && !e.isComposing) {
        e.preventDefault()
        e.stopPropagation()
        show()
      }
    }
    const hide = () => close(false)
    window.addEventListener('keydown', key, true)
    window.addEventListener('pixelsky:close-command-for-search', hide)
    return () => {
      window.removeEventListener('keydown', key, true)
      window.removeEventListener('pixelsky:close-command-for-search', hide)
    }
  })
  useEffect(() => {
    if (open) input.current?.focus()
  }, [open])
  // 系统托盘菜单交给窗口的事（docs/ui/tray.md §2.2）：主进程已经把窗口带到前台
  const latestBuild = useRef(build)
  latestBuild.current = build
  useEffect(() => {
    const bridge = window.pixelsky
    if (!bridge?.tray) return
    const run = (id: string): void =>
      void latestBuild
        .current()
        .find(item => item.id === id)
        ?.run()
    return bridge.tray.onCommand(command => {
      if (command.kind === 'newTask') {
        run('nav.workbench')
        run('task.new')
      } else if (command.kind === 'openSession')
        window.dispatchEvent(new CustomEvent(OPEN_SESSION_EVENT, { detail: { sessionId: command.sessionId } }))
      else if (command.kind === 'dnd') setNotificationPrefs({ dndUntil: command.until })
      else if (command.kind === 'checkUpdate') {
        settings.openSettings('about')
        void bridge.update.check().catch(() => undefined)
      }
    })
  }, [settings])
  const groups = groupCommands(rankCommands(commands, query, recent), query, recent, t('terminal.recent'))
  const visible = groups.flatMap(group => group.items)
  const index = Math.min(selected, Math.max(0, visible.length - 1))
  useEffect(() => {
    const container = list.current,
      row = container?.querySelector<HTMLElement>('[aria-selected="true"]')
    if (!container || !row) return
    // 回到第一条时连分组标题一起露出来
    if (index === 0) {
      container.scrollTop = 0
      return
    }
    const a = container.getBoundingClientRect(),
      b = row.getBoundingClientRect()
    if (b.top < a.top) container.scrollTop += b.top - a.top
    else if (b.bottom > a.bottom) container.scrollTop += b.bottom - a.bottom
  }, [index, query, open])
  const execute = async (item: CommandItem | undefined): Promise<void> => {
    if (!item || item.reason || executing.current) return
    if (item.valid && !item.valid()) {
      toast(t('palette.changed'))
      return
    }
    executing.current = true
    flushSync(() => close(false))
    try {
      const result = await item.run()
      if (result !== false) {
        try {
          localStorage.setItem(
            HISTORY_KEY,
            JSON.stringify([item.id, ...history().filter(id => id !== item.id)].slice(0, 8)),
          )
        } catch {}
      }
    } catch (cause) {
      toast(translateMessage(cause instanceof Error ? cause.message : String(cause)))
    } finally {
      executing.current = false
    }
  }
  return (
    <Context.Provider value={{ open: show, isOpen: open }}>
      {children}
      {open &&
        createPortal(
          <div
            data-command-palette
            role="dialog"
            aria-modal="true"
            aria-label={t('terminal.commandPalette')}
            className="fixed inset-0 z-[75] flex items-start justify-center bg-scrim px-4 pt-[12vh]"
            onMouseDown={e => {
              if (e.target === e.currentTarget) close()
            }}
          >
            <div
              ref={popup}
              className="pop-in flex w-full max-w-[620px] flex-col overflow-hidden rounded-xl border border-line-card bg-popover text-fg shadow-popover"
              onKeyDown={e => {
                if (e.nativeEvent.isComposing) return
                if (e.key === 'Escape') {
                  e.preventDefault()
                  e.stopPropagation()
                  close()
                }
                if (e.key === 'Tab') {
                  const first = input.current,
                    last = popup.current?.querySelector<HTMLButtonElement>('[data-close]')
                  if (e.shiftKey && document.activeElement === first) {
                    e.preventDefault()
                    last?.focus()
                  } else if (!e.shiftKey && document.activeElement === last) {
                    e.preventDefault()
                    first?.focus()
                  }
                }
              }}
            >
              <label className="flex h-12 shrink-0 items-center gap-3 border-b border-line px-4">
                <Command size={17} className="shrink-0 text-fg-muted" />
                <input
                  ref={input}
                  role="combobox"
                  aria-expanded="true"
                  aria-controls="app-command-list"
                  aria-activedescendant={visible.length ? 'app-command-' + index : undefined}
                  value={query}
                  onChange={e => {
                    setQuery(e.target.value)
                    setSelected(0)
                  }}
                  onKeyDown={e => {
                    if (e.nativeEvent.isComposing || (e.repeat && e.key === 'Enter')) return
                    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
                      e.preventDefault()
                      setSelected(
                        e.key === 'Home'
                          ? 0
                          : e.key === 'End'
                            ? visible.length - 1
                            : visible.length
                              ? (index + (e.key === 'ArrowDown' ? 1 : -1) + visible.length) % visible.length
                              : 0,
                      )
                    } else if (e.key === 'Enter') {
                      e.preventDefault()
                      void execute(visible[index])
                    }
                  }}
                  aria-label={t('terminal.commandPalette')}
                  placeholder={t('terminal.commandPlaceholder')}
                  className="min-w-0 flex-1 bg-transparent text-ui outline-none placeholder:text-fg-faint"
                  autoComplete="off"
                  spellCheck={false}
                />
                <button data-close aria-label={t('terminal.cancel')} onClick={() => close()} className="text-fg-muted">
                  <X size={15} />
                </button>
              </label>
              <div
                ref={list}
                id="app-command-list"
                role="listbox"
                className="max-h-[min(60vh,420px)] overflow-y-auto overscroll-contain p-1"
              >
                {!visible.length && (
                  <p className="px-3 py-5 text-center text-meta text-fg-muted">{t('terminal.noCommands')}</p>
                )}
                {groups.map(group => (
                  <div key={group.title ?? ''} role="group" aria-label={group.title ?? undefined}>
                    {group.title && (
                      <div aria-hidden className="px-2.5 pt-2 pb-0.5 text-label text-fg-faint">
                        {group.title}
                      </div>
                    )}
                    {group.items.map(item => {
                      const Icon = item.icon
                      const i = visible.indexOf(item)
                      // 有分组标题时不再重复分类名；搜索结果没有标题，分类写在右边
                      const note = item.reason ?? (group.title ? null : item.category)
                      return (
                        <button
                          key={item.id}
                          id={'app-command-' + i}
                          tabIndex={-1}
                          role="option"
                          aria-selected={i === index}
                          aria-disabled={!!item.reason}
                          title={item.reason}
                          data-command-id={item.id}
                          onMouseEnter={() => setSelected(i)}
                          onMouseDown={e => e.preventDefault()}
                          onClick={() => void execute(item)}
                          className={cn(
                            'flex w-full items-center gap-2.5 rounded-md px-2.5 py-1 text-left',
                            i === index ? 'bg-selected' : 'hover:bg-hover',
                            item.reason && 'opacity-50',
                          )}
                        >
                          <Icon size={14} className="shrink-0 text-fg-muted" />
                          <span className="min-w-0 flex-1 truncate text-ui">{item.label}</span>
                          {note && (
                            <span className="max-w-[45%] shrink-0 truncate text-label text-fg-faint">{note}</span>
                          )}
                          {item.shortcut && <Kbd>{item.shortcut}</Kbd>}
                        </button>
                      )
                    })}
                  </div>
                ))}
              </div>
            </div>
          </div>,
          document.body,
        )}
    </Context.Provider>
  )
}
export function useCommandPalette(): { open(): void; isOpen: boolean } {
  const value = useContext(Context)
  if (!value) throw new Error('CommandPaletteProvider missing')
  return value
}
