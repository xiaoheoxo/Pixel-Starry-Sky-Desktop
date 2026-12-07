// 新任务打开在：对话界面 / 终端（docs/ui/onboarding-guide.md §3）。本机设置，选终端时「新建任务」开的新标签直接在终端里打开引擎
import { useSyncExternalStore } from 'react'

export type NewTaskView = 'chat' | 'terminal'

const KEY = 'pixelsky.new-task-view'
const parse = (raw: string | null): NewTaskView => (raw === 'terminal' ? 'terminal' : 'chat')
function load(): NewTaskView {
  try {
    return parse(localStorage.getItem(KEY))
  } catch {
    return 'chat'
  }
}

let view = load()
const listeners = new Set<() => void>()
const emit = (): void => listeners.forEach(fn => fn())

if (typeof window !== 'undefined')
  window.addEventListener('storage', e => {
    if (e.storageArea !== localStorage || (e.key !== KEY && e.key !== null)) return
    view = load()
    emit()
  })

export function getNewTaskView(): NewTaskView {
  return view
}

export function setNewTaskView(next: NewTaskView): void {
  view = next
  try {
    if (!window.pixelsky?.demo) localStorage.setItem(KEY, next)
  } catch {
    /* 存不下也按这次选的用 */
  }
  emit()
}

const subscribe = (fn: () => void): (() => void) => {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

export function useNewTaskView(): NewTaskView {
  return useSyncExternalStore(subscribe, () => view)
}

// ---- 「新建任务」开的标签：等欢迎页接住后在终端里打开（只认一次）----

const pending = new Set<string>()

/** 新建任务开了这个新标签：选的是终端时记下，欢迎页（SessionView）接住 */
export function markTerminalStart(tab: string): void {
  if (view !== 'terminal') return
  pending.add(tab)
  emit()
}

/** 欢迎页取走标记：有就返回 true，只返回一次 */
export function takeTerminalStart(tab: string): boolean {
  const had = pending.delete(tab)
  if (had) emit()
  return had
}

/** 欢迎页订阅：已经显示着的新标签再按「新建任务」也能接住 */
export function useTerminalStartMark(tab: string | undefined): boolean {
  return useSyncExternalStore(subscribe, () => !!tab && pending.has(tab))
}
