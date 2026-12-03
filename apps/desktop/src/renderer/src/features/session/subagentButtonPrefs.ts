// 输入框上方的「子代理」按钮显示不显示（设置 › 子智能体 › 对话里的子代理、外观里的图标位置都能改），保存在本机。
// 藏起来只是不出按钮，选好的模型照旧生效
import { useSyncExternalStore } from 'react'

export const SUBAGENT_BUTTON_KEY = 'pixelsky.subagent-button'
/** 跳到设置时记一笔：设置 › 子智能体 打开后直接停在要的那张入口卡 */
const TAB_KEY = 'pixelsky.subagents.open-place'
/** 设置 › 子智能体的三张入口卡 */
export type SubagentsPlace = 'chat' | 'omp' | 'pixel'
const PLACES: readonly SubagentsPlace[] = ['chat', 'omp', 'pixel']
/** 同一个窗口里要求切卡（storage 事件只发给别的窗口） */
export const SUBAGENTS_PLACE_EVENT = 'pixelsky:subagents-place'

function read(): boolean {
  try {
    return localStorage.getItem(SUBAGENT_BUTTON_KEY) !== 'off'
  } catch {
    return true
  }
}

let shown = typeof window === 'undefined' ? true : read()
const listeners = new Set<() => void>()

export function setSubagentButtonShown(next: boolean): void {
  if (next === shown) return
  shown = next
  try {
    localStorage.setItem(SUBAGENT_BUTTON_KEY, next ? 'on' : 'off')
  } catch {
    /* 存储不可用时，本次仍然生效 */
  }
  listeners.forEach(listener => listener())
}

function onStorage(event: StorageEvent): void {
  if (event.storageArea !== localStorage || (event.key !== SUBAGENT_BUTTON_KEY && event.key !== null)) return
  const next = read()
  if (next === shown) return
  shown = next
  listeners.forEach(listener => listener())
}

function subscribe(listener: () => void): () => void {
  if (!listeners.size) window.addEventListener('storage', onStorage)
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (!listeners.size) window.removeEventListener('storage', onStorage)
  }
}

export function useSubagentButtonShown(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => shown,
    () => true,
  )
}

/** 设置可能开在另一个窗口里，用 localStorage 带过去 */
export function requestSubagentsPlace(place: SubagentsPlace): void {
  try {
    localStorage.setItem(TAB_KEY, place)
  } catch {
    /* 带不过去就停在默认的那一栏 */
  }
  window.dispatchEvent(new Event(SUBAGENTS_PLACE_EVENT))
}

export const requestChatSubagentsTab = (): void => requestSubagentsPlace('chat')

/** 读一次就清掉 */
export function takeSubagentsPlace(): SubagentsPlace | null {
  try {
    const asked = localStorage.getItem(TAB_KEY)
    if (asked === null) return null
    localStorage.removeItem(TAB_KEY)
    return PLACES.find(p => p === asked) ?? null
  } catch {
    return null
  }
}
