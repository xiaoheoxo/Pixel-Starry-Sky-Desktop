// 设置云同步的白名单（docs/ui/settings-sync.md §3）：只同步这里列出的键，不把 localStorage 整个传上去。
// localStorage 里的设置按原样的文本同步（值是字符串），写回本机后由各设置模块自己的读取函数校验，不合法的回到默认值；
// 引擎设置和外部编辑器的窗口方式在主进程，经 settingsSync / editor 桥接读写。
import { mergeThemeLists } from '@/features/appearance/customThemeCore'

export type SyncCategory = 'appearance' | 'display' | 'notifications' | 'keybindings' | 'platform' | 'engine'
export const SYNC_CATEGORIES: readonly SyncCategory[] = [
  'appearance',
  'display',
  'notifications',
  'keybindings',
  'platform',
  'engine',
]

export interface SyncEntry {
  key: string
  category: SyncCategory
  /** localStorage 里的键（这类设置的写入由 engine.ts 监听，2 秒后触发同步） */
  storage?: string
  /** 读本机现在的值；undefined 表示没有（默认值） */
  read(): Promise<unknown>
  /** 写回本机；null 表示恢复默认 */
  write(value: unknown): Promise<void>
  /** 本机和云端都改了时怎么合并（merge.ts）；默认本机覆盖云端 */
  conflict?(mine: unknown, theirs: unknown): unknown
}

/** 一个值最多 64 KB（和云端的防护一致） */
const MAX = 64 * 1024

function storageEntry(
  key: string,
  category: SyncCategory,
  storage: string,
  transform?: { out(raw: string): string | null; in(raw: string, current: string | null): string | null },
): SyncEntry {
  return {
    key,
    category,
    storage,
    read: async () => {
      const raw = localStorage.getItem(storage)
      if (raw === null) return undefined
      return (transform ? transform.out(raw) : raw) ?? undefined
    },
    write: async value => {
      const old = localStorage.getItem(storage)
      let next: string | null = null
      if (typeof value === 'string' && value.length <= MAX) next = transform ? transform.in(value, old) : value
      else if (value !== null) return // 不是这台电脑认得的格式：保留本机的
      if (next === old) return
      if (next === null) localStorage.removeItem(storage)
      else localStorage.setItem(storage, next)
      // 本窗口的设置模块靠 storage 事件重新读取（其他窗口浏览器会自己发）
      const event = new StorageEvent('storage', {
        key: storage,
        oldValue: old,
        newValue: next,
        storageArea: localStorage,
      })
      if (held) held.push(event)
      else window.dispatchEvent(event)
    },
  }
}

let held: StorageEvent[] | null = null
/**
 * 一轮写回本机期间先攒着 storage 事件，写完再一起发：同一个任务里发完，React 合成一次渲染，
 * 配色、强调色、自定义主题一次换好，不会一项一项地闪
 */
export async function holdStorageEvents<T>(fn: () => Promise<T>): Promise<T> {
  // 已经在攒了（同步写回时点了「撤销」）：并进外层这一轮一起发，不然外层发完置空、这一轮收尾时拿到 null
  if (held) return fn()
  held = []
  try {
    return await fn()
  } finally {
    const events = held
    held = null
    for (const event of events) window.dispatchEvent(event)
  }
}

/** 通知：不同步一次性的「勿扰到某时」（dndUntil），写回时保留本机的 */
const withoutDnd = {
  out(raw: string): string | null {
    try {
      const v = JSON.parse(raw) as Record<string, unknown>
      return JSON.stringify({ ...v, dndUntil: null })
    } catch {
      return null
    }
  },
  in(raw: string, current: string | null): string | null {
    try {
      const mine = current ? (JSON.parse(current) as { dndUntil?: unknown }) : {}
      return JSON.stringify({ ...(JSON.parse(raw) as object), dndUntil: mine.dndUntil ?? null })
    } catch {
      return null
    }
  },
}

/** 引擎设置一次读三项：同一轮同步里只调一次主进程 */
let engineRead: Promise<Record<string, unknown> | null> | null = null
export function resetEngineRead(): void {
  engineRead = null
}
function engineEntry(key: string): SyncEntry {
  return {
    key,
    category: 'engine',
    read: async () => {
      engineRead ??= window.pixelsky?.settingsSync.engine() ?? Promise.resolve(null)
      const all = await engineRead
      return all ? all[key] : undefined
    },
    write: async value => {
      await window.pixelsky?.settingsSync.applyEngine(key, value)
      engineRead = null
    },
  }
}

export const SYNC_ENTRIES: readonly SyncEntry[] = [
  // 外观
  // 浅色 / 深色 / 跟随系统（pixelsky.theme）和动画（pixelsky.motion）不同步：看这台电脑的屏幕、光线和系统设置，
  // 同步过来会把本机选的覆盖掉（切回窗口时突然变成跟随系统）。云端旧版留下的 desktop.theme / desktop.motion 不再读
  storageEntry('desktop.palette', 'appearance', 'pixelsky.palette'),
  // 自定义主题：颜色同步，贴图只在本机（docs/ui/custom-theme.md）
  { ...storageEntry('desktop.customThemes', 'appearance', 'pixelsky.customThemes'), conflict: mergeThemeLists },
  storageEntry('desktop.customTheme', 'appearance', 'pixelsky.customTheme'),
  storageEntry('desktop.accent', 'appearance', 'pixelsky.accent'),
  storageEntry('desktop.paneFocusMotion', 'appearance', 'pixelsky.paneFocusMotion'),
  storageEntry('desktop.minimal', 'appearance', 'pixelsky.minimal'),
  storageEntry('desktop.workbenchFrame', 'appearance', 'pixelsky.workbenchFrame'),
  storageEntry('desktop.modeTransition', 'appearance', 'pixelsky.mode-transition'),
  storageEntry('desktop.gitOpenStyle', 'appearance', 'pixelsky.coding.git-open'),
  storageEntry('desktop.locale', 'appearance', 'pixelsky.locale'),
  storageEntry('desktop.fonts', 'appearance', 'pixelsky.fonts'),
  storageEntry('desktop.sidebar', 'appearance', 'pixelsky.sidebar'),
  storageEntry('desktop.composerTools', 'appearance', 'pixelsky.composer-tools'),
  // 对话显示
  storageEntry('desktop.composerStyle', 'display', 'pixelsky.composer-style'),
  storageEntry('desktop.composerAutoHeight', 'display', 'pixelsky.composer-auto-height'),
  storageEntry('desktop.quotaDisplay', 'display', 'pixelsky.quota-display'),
  storageEntry('desktop.replyStats', 'display', 'pixelsky.reply-stats'),
  storageEntry('desktop.turnRail', 'display', 'pixelsky.turn-rail'),
  storageEntry('desktop.chatFileOpen', 'display', 'pixelsky.chat-file-open.v1'),
  storageEntry('desktop.longConversation', 'display', 'pixelsky.long-conversation'),
  storageEntry('desktop.terminalScrollback', 'display', 'pixelsky.terminal.scrollback'),
  storageEntry('desktop.terminalScreenReader', 'display', 'pixelsky.terminal.screenReader'),
  storageEntry('desktop.subagentView', 'display', 'pixelsky.subagent-view'),
  storageEntry('desktop.stopBackgroundSubagents', 'display', 'pixelsky.stop-background-subagents'),
  storageEntry('desktop.messageActions', 'display', 'pixelsky.message-actions'),
  storageEntry('desktop.messageTime', 'display', 'pixelsky.message-time'),
  storageEntry('desktop.cacheMissAlert', 'display', 'pixelsky.cache-miss-alert'),
  storageEntry('desktop.rewindConfirmSkip', 'display', 'pixelsky.rewind-confirm-skip'),
  storageEntry('desktop.editorWrap', 'display', 'pixelsky.editor.wrap'),
  storageEntry('desktop.editorAutoSave', 'display', 'pixelsky.editor.autoSave'),
  storageEntry('desktop.editorWordComplete', 'display', 'pixelsky.editor.wordComplete'),
  storageEntry('desktop.diffMode', 'display', 'pixelsky.git.diffMode'),
  storageEntry('desktop.usageChart', 'display', 'pixelsky.usage-chart'),
  {
    key: 'desktop.editor.window',
    category: 'display',
    read: async () => (await window.pixelsky?.editor.state())?.window,
    write: async value => {
      if (value === 'reuse' || value === 'new' || value === null)
        await window.pixelsky?.editor.preferences({ window: value ?? 'reuse' })
    },
  },
  // 通知
  storageEntry('desktop.notifications', 'notifications', 'pixelsky.notifications.v1', withoutDnd),
  // 快捷键
  storageEntry('desktop.keybindings', 'keybindings', 'pixelsky.keybindings'),
  // 模型与线路（线路随账号走；线路不再公开时沿用「不可用就回到默认」）
  storageEntry('desktop.platform.claude', 'platform', 'pixelsky.platform.preference.v1'),
  storageEntry('desktop.platform.codex', 'platform', 'pixelsky.sources.v2'),
  storageEntry('desktop.platform.hiddenModels', 'platform', 'pixelsky.platform.hiddenModels'),
  // 扣费用的 Key（docs/ui/platform-key-mode.md）：存在主进程
  {
    key: 'desktop.platform.keyMode',
    category: 'platform',
    // 默认的自动不传（和其他设置一样，undefined 表示默认值）
    read: async () => ((await window.pixelsky?.platformCatalog.keyMode()) === 'own' ? 'own' : undefined),
    write: async value => {
      if (value === 'auto' || value === 'own' || value === null)
        await window.pixelsky?.platformCatalog.setKeyMode(value ?? 'auto')
    },
  },
  storageEntry('desktop.channels.executor', 'platform', 'pixelsky.channels.executor.v1'),
  storageEntry('desktop.channels.newTask', 'platform', 'pixelsky.channels.newTask.v1'),
  storageEntry('desktop.channels.menuLayout', 'platform', 'pixelsky.channels.menuLayout.v1'),
  // AI 写提交信息的写法（docs/ui/ai-commit-codex-warnings-history.md §2.3）；用哪里的模型只在本机
  storageEntry('desktop.aiCommit.writing', 'platform', 'pixelsky.aiCommit.writing'),
  // 引擎（只读写本机的引擎设置；命令路径、参数、环境变量出不去，见主进程 settings:engine）
  engineEntry('desktop.engine.defaults'),
  engineEntry('desktop.engine.options'),
  engineEntry('desktop.engine.retries'),
]

/** localStorage 键 → 白名单里的设置（engine.ts 监听写入用） */
export const STORAGE_KEYS = new Set(SYNC_ENTRIES.flatMap(e => (e.storage ? [e.storage] : [])))
