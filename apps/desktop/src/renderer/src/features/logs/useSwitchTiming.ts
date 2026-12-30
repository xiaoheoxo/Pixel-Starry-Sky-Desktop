import { useLayoutEffect, useRef } from 'react'
import type { AppMode } from '@/features/coding/types'
import { getEngineState, useEngineState } from '@/features/engine/store'
import { noteSessionSwitch, leaveSessionSwitch } from './switchTiming'

/** 两种布局统一以目标视图和快照实际提交为准。流式追加不改变 ready。 */
export function useSwitchTiming(id: string | null, mode: AppMode, visible: boolean): void {
  const ready = useEngineState(s => !!(visible && id && s.snapshots[id]))
  const mounted = useRef<string | null>(null)
  const stamp = useRef({ revision: 0 })
  useLayoutEffect(() => {
    const cold = mounted.current !== id
    mounted.current = id
    const view = stamp.current
    const n = ++view.revision
    if (!id) return
    if (!visible) return leaveSessionSwitch(id, mode)
    noteSessionSwitch(id, mode, cold, ready ? getEngineState().snapshots[id]?.items.length : undefined)
    return () => {
      // StrictMode 重挂与快照到达会立刻再执行 effect。
      queueMicrotask(() => {
        if (n === view.revision) leaveSessionSwitch(id, mode)
      })
    }
  }, [id, mode, ready, visible])
}
