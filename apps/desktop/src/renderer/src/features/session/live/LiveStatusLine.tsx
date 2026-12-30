import { useI18n } from '@/i18n/I18nProvider'
import { tr } from '../../../i18n/core'
// 运行中的状态行：普通等待只显示文字，执行操作时保留图标和本轮用时。点一下展开 / 收起执行详情。
import { useMemo } from 'react'
import { ChevronRight } from 'lucide-react'
import type { EngineId, Item } from '@pixelsky/protocol'
import { RunIcon, cn } from '@/ui'
import { formatDuration } from './agentTrace'
import { visibleTurn } from './transcriptHistory'
import { clockText, liveIcon, liveStatus, turnElapsed } from './currentStep'
import { quietFor, useNow } from './stepClock'
import { QUIET_SHOW_MS, activityKey, quietReason, quietWarn } from './quietModel'

/** 只替换译文末尾的省略号，状态和回复进度仍由引擎决定。 */
export function WaitingText({ text }: { text: string }) {
  if (!text.endsWith('…')) return text
  return (
    <>
      {text.slice(0, -1)}
      <span className="conversation-wait-dots" aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
    </>
  )
}

export function LiveStatusLine({
  items,
  box,
  turnId,
  fold,
  engine = null,
}: {
  /** 对话里的全部条目（这里自己取最后一轮） */
  items: readonly Item[]
  box: boolean
  /** 正在进行的一轮（snapshot.turnId）：本轮用时按它对应的用户消息算 */
  turnId: string | null
  /** 这一轮有「执行」块时给出展开状态和切换；没有可展开的内容时为 null，行末不画 › */
  fold: { open: boolean; toggle: () => void } | null
  /** 并行操作的通用运行图标按会话引擎显示。 */
  engine?: EngineId | null
}) {
  useI18n()
  const turn = useMemo(() => visibleTurn(items, turnId, box), [items, turnId, box])
  const status = liveStatus(turn.items)
  const icon = liveIcon(turn.items)
  const simple = icon === 'think' && status.more === 0
  const now = useNow(true)
  const elapsed = turnElapsed(turn.startedAt, now)
  // 这一轮多久没动静了（docs/ui/session-stall.md §2）：30 秒起说在等什么
  const key = useMemo(() => activityKey(turn.items, turnId), [turn.items, turnId])
  const quietMs = quietFor(key, now)
  const quiet = quietMs >= QUIET_SHOW_MS ? quietReason(turn.items) : null
  const quietText = quiet
    ? `${tr('session.quiet.for', { time: clockText(quietMs, formatDuration) })} · ${tr(`session.quiet.${quiet}`)}`
    : null
  const text = [status.object ? `${status.verb} ${status.object}` : status.verb, quietText].filter(Boolean).join(' · ')
  const body = (
    <>
      {!simple && <RunIcon kind={icon} engine={engine} size={13} />}
      <span className={cn(!simple && 'text-fg-secondary', status.object ? 'shrink-0' : 'min-w-0 truncate')}>
        {simple ? <WaitingText text={status.verb} /> : status.verb}
      </span>
      {status.object && (
        <span className="min-w-0 truncate font-mono text-meta text-fg-secondary" title={status.object}>
          {status.object}
        </span>
      )}
      {status.more > 0 && <span className="shrink-0 text-fg-faint">{tr('session.step.more', { n: status.more })}</span>}
      {!simple && elapsed !== null && (
        <span className="shrink-0 text-meta text-fg-faint tabular-nums">
          <span aria-hidden className="mr-1.5">
            ·
          </span>
          {tr('session.live.elapsed', { time: clockText(elapsed, formatDuration) })}
        </span>
      )}
      {quiet && quietText && (
        <span
          data-quiet={quiet}
          className={cn(
            // 原因比前面的动作要紧：这段不截，窄时让动作文字去截
            'shrink-0 text-meta tabular-nums',
            quietWarn(quiet, quietMs) ? 'text-warn' : 'text-fg-faint',
          )}
        >
          <span aria-hidden className="mr-1.5 text-fg-faint">
            ·
          </span>
          {quietText}
        </span>
      )}
    </>
  )
  return (
    <div data-live-status className="min-w-0 overflow-hidden">
      {fold ? (
        <button
          type="button"
          aria-expanded={fold.open}
          title={tr(fold.open ? 'session.process.collapse' : 'session.process.expand')}
          onClick={fold.toggle}
          className="flex h-[30px] max-w-full min-w-0 items-center gap-2 rounded-md px-2 text-list text-fg-muted hover:bg-hover hover:text-fg-secondary"
        >
          {body}
          <ChevronRight
            size={15}
            strokeWidth={1.5}
            className={cn('shrink-0 transition-transform duration-(--dur-fast)', fold.open && 'rotate-90')}
          />
        </button>
      ) : (
        <div
          className={cn(
            'flex h-[30px] max-w-full min-w-0 items-center gap-2 text-list text-fg-muted',
            !simple && 'px-2',
          )}
          title={text}
        >
          {body}
        </div>
      )}
    </div>
  )
}
