// 子智能体最后一次动作的时间、「N 分钟没动静」（docs/ui/subagent-list-nav.md §2.3）。
// lastAt 由 Claude、Codex、像素星空、oh-my-pi 的引擎填（docs/ui/subagent-all-engines.md）；没填、不在跑的不显示
import type { AgentRun } from '@pixelsky/protocol'
import { tr } from '@/i18n/core'
import { cn } from '@/ui'
import { agoText } from './agentActivity'
import { runState } from './agentTrace'

/** 在跑的子智能体这么久没动静就标橙（只提示，不停它） */
export const QUIET_MS = 2 * 60_000

/** 在跑、知道最后动作时间的：离现在多久；否则 null */
export function sinceLast(run: Pick<AgentRun, 'state' | 'lastAt'>, now: number): number | null {
  if (runState(run.state) !== 'running' || !run.lastAt) return null
  return Math.max(0, now - run.lastAt)
}

export const isQuiet = (ms: number | null): boolean => ms !== null && ms >= QUIET_MS

/** 「最后动作 12 秒前」或橙色的「3 分钟没动静」；bare 时不带「最后动作」几个字 */
export function LastActivity({
  run,
  now,
  bare,
  className,
}: {
  run: Pick<AgentRun, 'state' | 'lastAt'>
  now: number
  bare?: boolean
  className?: string
}) {
  const ms = sinceLast(run, now)
  if (ms === null) return null
  if (isQuiet(ms)) {
    const n = Math.floor(ms / 60_000)
    return (
      <span data-quiet className={cn('text-warn', className)} title={tr('subagentNav.quietTip', { n })}>
        {tr('subagentNav.quiet', { n })}
      </span>
    )
  }
  const ago = agoText(ms)
  return <span className={className}>{bare ? ago : tr('subagentNav.lastAt', { ago })}</span>
}
