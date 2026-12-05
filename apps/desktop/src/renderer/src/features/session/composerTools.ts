// 输入框上方的几个按钮的先后和显示不显示（设置 › 外观 › 图标位置，docs/ui/layout-v2.md §20），保存在本机。
// 子智能体显示不显示沿用 subagentButtonPrefs 的开关（设置 › 子智能体里也能改），这里只记它的位置
import { useSyncExternalStore } from 'react'
import { onStoredChange, readStoredJson } from '@/features/settings/storedValue'
import { setSubagentButtonShown, useSubagentButtonShown } from './subagentButtonPrefs'

export const COMPOSER_TOOLS = ['subagent', 'usage', 'checkpoint', 'viewMode', 'side'] as const
export type ComposerTool = (typeof COMPOSER_TOOLS)[number]
export const COMPOSER_TOOLS_KEY = 'pixelsky.composer-tools'

/** order：全部五个的先后（藏起来的也记位置）；hidden：藏起来的，不含子智能体 */
export interface ComposerToolsPrefs {
  order: ComposerTool[]
  hidden: ComposerTool[]
}

const isTool = (value: unknown): value is ComposerTool => COMPOSER_TOOLS.includes(value as ComposerTool)
const unique = (list: unknown): ComposerTool[] => (Array.isArray(list) ? [...new Set(list.filter(isTool))] : [])

/** 读保存的值：不认识的丢掉，缺的按默认顺序补在后面 */
export function parseComposerTools(value: unknown): ComposerToolsPrefs {
  const saved = value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
  const order = unique(saved.order)
  return {
    order: [...order, ...COMPOSER_TOOLS.filter(t => !order.includes(t))],
    hidden: unique(saved.hidden).filter(t => t !== 'subagent'),
  }
}

/** 按偏好和子智能体开关分成显示的、不显示的两排，各自按 order 的先后 */
export function composerRows(
  prefs: ComposerToolsPrefs,
  subagentShown: boolean,
): { shown: ComposerTool[]; hidden: ComposerTool[] } {
  const visible = (t: ComposerTool): boolean => (t === 'subagent' ? subagentShown : !prefs.hidden.includes(t))
  return { shown: prefs.order.filter(visible), hidden: prefs.order.filter(t => !visible(t)) }
}

/** 把一个按钮放进显示的那排第 index 个，或藏起来；返回新偏好（子智能体的开关由调用方改） */
export function placeComposerTool(
  prefs: ComposerToolsPrefs,
  subagentShown: boolean,
  tool: ComposerTool,
  target: 'shown' | 'hidden',
  index: number,
): ComposerToolsPrefs {
  const { shown } = composerRows(prefs, subagentShown)
  const hidden = prefs.hidden.filter(t => t !== tool)
  if (target === 'hidden') {
    return { order: prefs.order, hidden: tool === 'subagent' ? hidden : [...hidden, tool] }
  }
  const row = shown.filter(t => t !== tool)
  row.splice(Math.max(0, Math.min(index, row.length)), 0, tool)
  return { order: [...row, ...prefs.order.filter(t => !row.includes(t))], hidden }
}

let prefs = typeof window === 'undefined' ? parseComposerTools(null) : read()
const listeners = new Set<() => void>()
const notify = (): void => listeners.forEach(listener => listener())

function read(): ComposerToolsPrefs {
  return parseComposerTools(readStoredJson(COMPOSER_TOOLS_KEY, null))
}

function save(next: ComposerToolsPrefs): void {
  prefs = next
  try {
    localStorage.setItem(COMPOSER_TOOLS_KEY, JSON.stringify(next))
  } catch {
    /* 存储不可用时，本次仍然生效 */
  }
  notify()
}

/** 移动一个按钮；子智能体顺带改它的显示开关 */
export function moveComposerTool(
  tool: ComposerTool,
  target: 'shown' | 'hidden',
  index: number,
  subagentShown: boolean,
): void {
  save(placeComposerTool(prefs, subagentShown, tool, target, index))
  if (tool === 'subagent') setSubagentButtonShown(target === 'shown')
}

/** 恢复默认：默认顺序、全部显示 */
export function resetComposerTools(): void {
  save(parseComposerTools(null))
  setSubagentButtonShown(true)
}

let stop: (() => void) | null = null
function subscribe(listener: () => void): () => void {
  stop ??= onStoredChange(COMPOSER_TOOLS_KEY, () => {
    prefs = read()
    notify()
  })
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size) return
    stop?.()
    stop = null
  }
}

export function useComposerToolsPrefs(): ComposerToolsPrefs {
  return useSyncExternalStore(
    subscribe,
    () => prefs,
    () => prefs,
  )
}

/** 输入框上方两排：显示的、不显示的 */
export function useComposerTools(): { shown: ComposerTool[]; hidden: ComposerTool[] } {
  const current = useComposerToolsPrefs()
  return composerRows(current, useSubagentButtonShown())
}
