import { createContext, useContext } from 'react'

// 每个分屏的当前标签都可见。独立对话、代码栏及非标签内使用状态组件的地方默认可见。
function enabled(key: string): boolean {
  try {
    return window.localStorage.getItem(key) !== '1'
  } catch {
    return true
  }
}
// 短期回退开关，重载窗口生效。
export const reuseHistory = enabled('pixelsky.transcript.full')
export const pauseHidden = enabled('pixelsky.transcript.background')

export const SessionVisible = createContext(true)
export const useSessionVisible = (): boolean => useContext(SessionVisible)
