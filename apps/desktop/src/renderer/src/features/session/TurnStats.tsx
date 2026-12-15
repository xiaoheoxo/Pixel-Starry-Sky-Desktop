import { useI18n } from '@/i18n/I18nProvider'
import { tr } from '../../i18n/core'
import { Fragment, type ReactNode } from 'react'
import type { TurnUsage } from '@pixelsky/protocol'
import { useReplyStats } from '@/features/settings/replyStats'
import { fullDateTime, shortDateTime } from '@/features/settings/messageTime'
import { replyStatParts } from './turnStatsData'

export type { TurnUsage } from '@pixelsky/protocol'

/** 每轮回复下方的可选统计；预览和真实会话共用同一套汇总及格式化规则。 */
export function TurnStats({
  usage,
  endedAt,
  className,
  leading,
  trailing,
  hideModel = false,
}: {
  usage: TurnUsage
  /** 这一轮结束的时间；勾了「日期时间」才显示，没有（算不出来的旧轮次）就不显示 */
  endedAt?: number | null
  className?: string
  leading?: ReactNode
  /** 排在统计后面的操作（平时透明的按钮放这里，不在复制和统计中间空一截；docs/ui/conversation-polish.md ⑤） */
  trailing?: ReactNode
  /** 模型和上一轮一样：不写（docs/ui/chat-transcript-polish.md A，会话第一轮、换了模型才写） */
  hideModel?: boolean
}) {
  useI18n()
  const selected = useReplyStats()
  const { parts: available, detail } = replyStatParts(usage)
  const parts = [
    ...(endedAt
      ? [{ key: 'time' as const, text: shortDateTime(endedAt), title: fullDateTime(endedAt), mono: false }]
      : []),
    ...available,
  ].filter(part => selected.includes(part.key) && !(hideModel && part.key === 'model'))
  // 统计全部关闭时只留回复操作；两者都没有时不产生 DOM
  if (!parts.length)
    return leading || trailing ? (
      <div data-turn-stats className={`group/message flex items-center ${className ?? ''}`}>
        {leading}
        {trailing}
      </div>
    ) : null
  return (
    <div
      data-turn-stats
      className={`group/message flex flex-wrap items-center gap-x-1.5 gap-y-1 text-meta text-fg-muted tabular-nums ${className ?? ''}`}
      title={detail}
      aria-label={tr('session.TurnStats.replyStatistics')}
    >
      {leading}
      {parts.map((part, index) => (
        <Fragment key={part.key}>
          {index > 0 && <span aria-hidden>·</span>}
          <span data-stat={part.key} className={part.mono ? 'font-mono' : undefined} title={`${part.title}\n${detail}`}>
            {part.text}
          </span>
        </Fragment>
      ))}
      {trailing}
    </div>
  )
}
