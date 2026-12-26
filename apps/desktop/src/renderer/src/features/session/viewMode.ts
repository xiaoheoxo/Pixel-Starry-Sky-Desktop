// 对话查看模式（docs/ui/view-mode.md，D237）：普通 / 聊天 / 详细（D281），全局一份存本机，多窗口同步；只改显示，不碰 thinkingSummaries
import { createContext, useContext, useSyncExternalStore } from 'react'
import { useLightweight } from '@/features/recovery/lightweight'
import { readStoredFlag } from '@/features/settings/storedValue'

import { nextViewMode, parseViewMode, type ViewMode } from './viewModeModel'

export * from './viewModeModel'
export const VIEW_MODE_KEY = 'pixelsky.view-mode'
export const PROCESS_STYLE_KEY = 'pixelsky.process-style'
const FOLD_FAILURES_KEY = 'pixelsky.fold-failures'

export type ProcessStyle = 'default' | 'claude' | 'antigravity'
export const PROCESS_STYLES: readonly ProcessStyle[] = ['default', 'claude', 'antigravity']

export const parseProcessStyle = (v: unknown): ProcessStyle =>
  PROCESS_STYLES.includes(v as ProcessStyle) ? (v as ProcessStyle) : 'default'

function readProcessStyle(): ProcessStyle {
  try {
    return parseProcessStyle(localStorage.getItem(PROCESS_STYLE_KEY))
  } catch {
    return 'default'
  }
}

let processStyle: ProcessStyle = typeof window === 'undefined' ? 'default' : readProcessStyle()
const styleListeners = new Set<() => void>()

function syncStyleAttr(s: ProcessStyle): void {
  if (typeof document !== 'undefined') {
    if (s === 'default') delete document.documentElement.dataset.processStyle
    else document.documentElement.dataset.processStyle = s
  }
}
syncStyleAttr(processStyle)

export function setProcessStyle(next: ProcessStyle): void {
  if (next === processStyle) return
  processStyle = next
  try {
    localStorage.setItem(PROCESS_STYLE_KEY, next)
  } catch {
    /* ignore */
  }
  syncStyleAttr(next)
  styleListeners.forEach(l => l())
}

function onStyleStorage(e: StorageEvent): void {
  if (e.storageArea === localStorage && (e.key === PROCESS_STYLE_KEY || e.key === null)) {
    const next = readProcessStyle()
    if (next !== processStyle) {
      processStyle = next
      syncStyleAttr(next)
      styleListeners.forEach(fn => fn())
    }
  }
}

function subscribeStyle(l: () => void): () => void {
  if (!styleListeners.size) window.addEventListener('storage', onStyleStorage)
  styleListeners.add(l)
  return () => {
    styleListeners.delete(l)
    if (!styleListeners.size) window.removeEventListener('storage', onStyleStorage)
  }
}

export function useProcessStyle(): ProcessStyle {
  return useSyncExternalStore(
    subscribeStyle,
    () => processStyle,
    () => 'default',
  )
}

function read(): ViewMode {
  try {
    return parseViewMode(localStorage.getItem(VIEW_MODE_KEY))
  } catch {
    return 'normal'
  }
}

/** 只在切换模式时递增 gen，调整失败项显示时保留手动展开的内容。 */
interface RowMode {
  mode: ViewMode
  gen: number
  foldFailures: boolean
}
const defaults: RowMode = { mode: 'normal', gen: 0, foldFailures: true }
let state: RowMode =
  typeof window === 'undefined'
    ? defaults
    : { mode: read(), gen: 0, foldFailures: readStoredFlag(FOLD_FAILURES_KEY, true) }
const listeners = new Set<() => void>()
/** 切换前同步通知：各对话区记下屏幕最上面那条（§4 第 3 条） */
const before = new Set<() => void>()

function apply(mode: ViewMode, foldFailures: boolean): void {
  if (mode === state.mode && foldFailures === state.foldFailures) return
  before.forEach(l => l())
  state = { mode, foldFailures, gen: mode === state.mode ? state.gen : state.gen + 1 }
  listeners.forEach(l => l())
}

export function setViewMode(mode: ViewMode): void {
  if (mode === state.mode) return
  try {
    localStorage.setItem(VIEW_MODE_KEY, mode)
  } catch {
    /* 存储不可用时本次仍然生效 */
  }
  apply(mode, state.foldFailures)
}

export function setFoldFailures(foldFailures: boolean): void {
  if (foldFailures === state.foldFailures) return
  try {
    localStorage.setItem(FOLD_FAILURES_KEY, String(foldFailures))
  } catch {
    /* 存储不可用时本次仍然生效 */
  }
  apply(state.mode, foldFailures)
}

export const cycleViewMode = (): ViewMode => {
  setViewMode(nextViewMode(state.mode))
  return state.mode
}

function onStorage(e: StorageEvent): void {
  if (e.storageArea !== localStorage) return
  if (e.key === VIEW_MODE_KEY || e.key === FOLD_FAILURES_KEY || e.key === null)
    apply(read(), readStoredFlag(FOLD_FAILURES_KEY, true))
}

function subscribe(l: () => void): () => void {
  if (!listeners.size) window.addEventListener('storage', onStorage)
  listeners.add(l)
  return () => {
    listeners.delete(l)
    if (!listeners.size) window.removeEventListener('storage', onStorage)
  }
}

export function onBeforeViewModeChange(l: () => void): () => void {
  before.add(l)
  return () => void before.delete(l)
}

const getState = (): RowMode => state

/** 菜单显示保存的偏好，不受崩溃恢复时的临时查看模式影响。 */
export function useViewPreferences(): RowMode {
  return useSyncExternalStore(subscribe, getState, getState)
}

export function useStoredViewMode(): ViewMode {
  return useViewPreferences().mode
}

/** 对话里实际按哪个模式显示：崩溃恢复后的轻量模式一律普通（不改存的值）；gen 见上 */
export function useViewMode(): RowMode {
  const s = useViewPreferences()
  return useLightweight() ? { ...s, mode: 'normal' } : s
}

/** 主对话和智能体追踪共用。离开对话上下文的独立条目使用默认值。 */
export const RowModeContext = createContext<RowMode>(defaults)
export const useRowMode = (): RowMode => useContext(RowModeContext)
