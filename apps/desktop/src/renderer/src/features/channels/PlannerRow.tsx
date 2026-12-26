// 拟计划的流程以拟计划的成员为作者，手写流程沿用消息的作者。
import { useI18n } from '@/i18n/I18nProvider'
import { tr } from '../../i18n/core'
import { useState, type ReactNode } from 'react'
import type { ChannelMember, ChannelTextMessage } from '@/data/types'
import { AuthorLine, isSelfAuthor, MemberAvatar } from './ChannelMessage'
import type { FlowPart } from './model'

/** 「软件已读取计划 · 原始回复」：点开看拟计划的成员原样的回复 */
function RawReplies({ raw }: { raw: readonly string[] }) {
  useI18n()
  const [open, setOpen] = useState(false)
  return (
    <div className="flex w-[620px] max-w-full flex-col gap-1 px-1 text-meta text-fg-faint" data-flow-raw>
      <span>
        {tr('channels.plan.parsed')} ·{' '}
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(v => !v)}
          className="font-medium text-accent-fg hover:underline"
        >
          {tr('channels.plan.raw')}
        </button>
      </span>
      {open && (
        <pre className="max-h-48 overflow-auto rounded-md border border-line-subtle bg-subtle px-2.5 py-2 font-mono text-[11.5px] leading-5 break-words whitespace-pre-wrap text-fg-muted">
          {raw.join('\n\n')}
        </pre>
      )}
    </div>
  )
}

/** 拟计划的成员的一行：头像、作者行、流程卡（children）、原始回复 */
export function PlannerRow({
  message,
  part,
  raw,
  membersById,
  selfId,
  leadId,
  children,
}: {
  message: ChannelTextMessage
  part: FlowPart
  raw?: readonly string[]
  membersById: ReadonlyMap<string, ChannelMember>
  selfId: string | null
  leadId?: string | null
  children: ReactNode
}) {
  useI18n()
  const authorId = message.flow?.planner?.memberId ?? message.authorId
  const author = membersById.get(authorId)
  const mine = !message.flow?.planner && isSelfAuthor(author, authorId, selfId)
  return (
    <div className="conversation-message channel-row flex gap-3" data-flow-row={part} data-mine={mine || undefined}>
      {!mine && <MemberAvatar member={author} size={32} className="mt-0.5 rounded-[10px]" />}
      <div className={`flex min-w-0 flex-1 flex-col ${mine ? 'items-end' : 'items-start'}`}>
        {!mine && <AuthorLine member={author} lead={leadId === authorId} at={message.at} />}
        {children}
        {!!raw?.length && <RawReplies raw={raw} />}
      </div>
    </div>
  )
}
