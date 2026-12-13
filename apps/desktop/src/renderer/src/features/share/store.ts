// 「发到频道」对话框的打开请求（docs/ui/feature-gaps-batch4.md §3）：对话区右键菜单、命令面板往这里放，ShareHost 接住显示
import { useSyncExternalStore } from 'react'

export interface ShareRequest {
  /** 每次打开请求不同（openShare 填）：请求变了就重建对话框 */
  key?: number
  sessionId: string
  /** 从对话里某条消息打开：范围默认「这一轮」；不传默认整个会话 */
  itemId?: string
}

let request: ShareRequest | null = null
let seq = 0
const listeners = new Set<() => void>()
const emit = (): void => listeners.forEach(l => l())

export function openShare(next: ShareRequest): void {
  request = { ...next, key: ++seq }
  emit()
}

export function closeShare(): void {
  request = null
  emit()
}

export function useShareRequest(): ShareRequest | null {
  return useSyncExternalStore(
    l => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => request,
  )
}
