// 打开智能体追踪面板（docs/engines.md §15.4）：对话流里的工具行、子智能体条、后台任务条都通过这个上下文打开
import { createContext, useContext } from 'react'

/** 打开后定位到哪里：某个智能体，或某次 Agent / Workflow 工具调用；都不给时打开总览 */
export interface TraceTarget {
  agentId?: string
  toolUseId?: string
}

export const TraceContext = createContext<((target?: TraceTarget) => void) | null>(null)

/** 没有追踪面板（例如演示模式）时返回 null */
export function useOpenTrace(): ((target?: TraceTarget) => void) | null {
  return useContext(TraceContext)
}

/**
 * 从会话视图外面（右栏概况 › 智能体）打开某个会话的追踪面板：显示这个会话的会话视图收到后打开。
 * 会话视图不在（会话没显示）时什么也不发生
 */
type TraceRequest = (sessionId: string, target?: TraceTarget) => void
const requests = new Set<TraceRequest>()

export function requestTrace(sessionId: string, target?: TraceTarget): void {
  for (const fn of requests) fn(sessionId, target)
}

/** 会话视图订阅：返回取消订阅 */
export function onTraceRequest(fn: TraceRequest): () => void {
  requests.add(fn)
  return () => void requests.delete(fn)
}
