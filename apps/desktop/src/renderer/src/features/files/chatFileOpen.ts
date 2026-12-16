// 点对话里的文件用什么打开：设置的读写（docs/ui/panel-close-open-with.md ①，规则在 shared/systemOpen.ts）
import { useSyncExternalStore } from 'react'
import { parseChatFileOpen, type ChatFileOpen } from '../../../../shared/systemOpen'

export const CHAT_FILE_OPEN_KEY = 'pixelsky.chat-file-open.v1'

function read(): ChatFileOpen {
  try {
    return parseChatFileOpen(window.localStorage.getItem(CHAT_FILE_OPEN_KEY))
  } catch {
    return parseChatFileOpen(null)
  }
}

let choice: ChatFileOpen = typeof window === 'undefined' ? parseChatFileOpen(null) : read()
const listeners = new Set<() => void>()

export function setChatFileOpen(next: ChatFileOpen): void {
  choice = parseChatFileOpen(next)
  try {
    window.localStorage.setItem(CHAT_FILE_OPEN_KEY, choice)
  } catch {
    // 存储不可用时只在内存里生效
  }
  listeners.forEach(fn => fn())
}

export const getChatFileOpen = (): ChatFileOpen => choice

const subscribe = (fn: () => void): (() => void) => {
  listeners.add(fn)
  return () => void listeners.delete(fn)
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  // 设置窗口里改的：主窗口跟着变
  window.addEventListener('storage', e => {
    if (e.key !== CHAT_FILE_OPEN_KEY && e.key !== null) return
    choice = read()
    listeners.forEach(fn => fn())
  })
}

export const useChatFileOpen = (): ChatFileOpen =>
  useSyncExternalStore(
    subscribe,
    () => choice,
    () => parseChatFileOpen(null),
  )
