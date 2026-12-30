// 输入框里按 Esc 停止回复（docs/ui/conversation-ux.md §2.5）

import { isComposingKey } from './live/approvals/cardKeys'
export interface EscapeKey {
  keyCode?: number
  key: string
  /** 输入法正在选字 */
  isComposing: boolean
  /** 别处已经处理过这次按键（例如智能体活动面板在捕获阶段拿去关自己） */
  defaultPrevented: boolean
}

/** 斜杠菜单开着时调用方先处理（Esc 关菜单），这里只看其余条件 */
export const escapeStops = (e: EscapeKey, running: boolean): boolean =>
  e.key === 'Escape' && running && !isComposingKey(e) && !e.defaultPrevented

/**
 * 输入框里的回车（docs/ui/queue-ctrl-enter.md）：send 发送（运行中是加入队列）；jump 运行中按 Ctrl / ⌘+Enter，
 * 中断当前这一轮先做这条；null 不是发送（Shift+Enter 换行、输入法选字）
 */
export const enterKind = (
  e: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'ctrlKey' | 'metaKey' | 'isComposing'> &
    Partial<Pick<KeyboardEvent, 'keyCode' | 'repeat'>>,
  running: boolean,
): 'send' | 'jump' | null =>
  e.key !== 'Enter' || e.shiftKey || e.repeat || isComposingKey(e)
    ? null
    : running && (e.ctrlKey || e.metaKey)
      ? 'jump'
      : 'send'
