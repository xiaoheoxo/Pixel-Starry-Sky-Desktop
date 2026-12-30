// 每个子智能体花掉的量（键是子智能体 id）：智能体追踪和概况 › 智能体共用（docs/ui/agent-trace-usage.md）
import { useEffect, useState } from 'react'
import type { SubagentUsage } from '@pixelsky/protocol'
import { bridge } from '@/features/engine'
import { isDemo } from '@/data'
import { demo } from '@/data/demo'
import { useSessionVisible } from '../visibility'

/** 引擎读不出时是空的，花费就不显示 */
export type UsageMap = Readonly<Record<string, SubagentUsage>>
export const NO_USAGE: UsageMap = {}
export const hasUsage = (usage: UsageMap): boolean => Object.keys(usage).length > 0

/** 打开时取一次，子智能体数目变了再取；有在跑的每 5 秒取一次（窗口在后台不取）。enabled 为 false 时不取 */
export function useSubagentUsage(sessionId: string, running: boolean, stamp: string, enabled = true): UsageMap {
  const [usage, setUsage] = useState<UsageMap>(NO_USAGE)
  const visible = useSessionVisible()
  useEffect(() => {
    if (!enabled || !visible) return
    let cancelled = false
    let pending = false
    const load = (): void => {
      if (pending || document.visibilityState !== 'visible') return
      const request = isDemo
        ? Promise.resolve().then(() => demo().conversations.subagentUsage(sessionId))
        : bridge?.subagentUsage(sessionId)
      if (!request) return
      pending = true
      request
        .then(next => {
          if (!cancelled) setUsage(next)
        })
        // 读不到就不显示花费，别的照常
        .catch(() => {})
        .finally(() => {
          pending = false
        })
    }
    load()
    document.addEventListener('visibilitychange', load)
    const timer = running ? window.setInterval(load, 5000) : undefined
    return () => {
      cancelled = true
      document.removeEventListener('visibilitychange', load)
      window.clearInterval(timer)
    }
  }, [sessionId, running, stamp, enabled, visible])
  return usage
}
