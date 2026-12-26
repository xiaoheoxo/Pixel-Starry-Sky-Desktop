import { useEffect } from 'react'
import type { ContextWindow } from '@pixelsky/protocol'
import { bridge, useEngineState } from '@/features/engine'

// Codex 的记录只在弹窗或概况展开时读，重开旧会话也能补明细。用量通知可能先于文件落盘。
export function useCodexContext(sessionId: string | null, context: ContextWindow | null | undefined, visible: boolean) {
  const thread = useEngineState(s => {
    const record = sessionId ? s.snapshots[sessionId]?.record : null
    return record?.engine === 'codex' && record.engineSessionId
  })
  const available = !!thread && !!context?.used && !!context.window && !context.stale && !context.compacting
  useEffect(() => {
    if (!visible || !available || !sessionId || !bridge || (context?.diagnostic && !context.diagnosticStale)) return
    const timer = setTimeout(() => {
      // 尚未写入时保留原始计数。手动刷新才报告错误。
      void bridge?.context(sessionId, 'summary').catch(() => {})
    }, 120)
    return () => clearTimeout(timer)
  }, [visible, available, sessionId, context])
  return available
}

// 概况里的「明细」打开输入框旁的上下文弹窗（弹窗开关是 ContextWindowButton 自己的状态）。
// 只通知当下挂着的按钮，不留状态：留着的话按钮重新挂载时又弹一次
const listeners = new Set<(sessionId: string) => void>()

export function requestContextDetails(sessionId: string): void {
  for (const listener of listeners) listener(sessionId)
}

export function onContextDetails(listener: (sessionId: string) => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
