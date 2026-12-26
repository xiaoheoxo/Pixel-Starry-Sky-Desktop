import { ArrowUpRight, ChevronRight, Folder, Hash, X } from 'lucide-react'
import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { ChannelOrigin } from '@pixelsky/protocol'
import { useI18n } from '@/i18n/I18nProvider'
import { tr } from '@/i18n/core'
import { CopyButton, IconButton } from '@/ui'
import { MemberAvatar } from '@/features/channels/ChannelMessage'
import { PERMISSION_INFO } from '@/features/engine'
import { useChannels } from '@/features/channels/store'
import { StepNamesToggle } from '@/features/channels/StepReferences'
import { sourceLabel } from './ChannelTurn'

function Tools({ lead, flow }: Pick<ChannelOrigin, 'lead' | 'flow'>) {
  const tools = [
    ['channel_read', tr('channels.turn.discussion')],
    ['thread_read', tr('channels.turn.thread')],
    ['member_list', tr('channels.turn.roster')],
  ]
  if (flow) {
    tools.push(['task_done', tr(flow.stepId ? 'channels.turn.deliver' : 'channels.turn.plan')])
    if (flow.stepId)
      tools.push(['member_ask', tr('channels.turn.askMember')], ['user_ask', tr('channels.turn.askUser')])
  } else if (lead) {
    tools.push(['assign_task', tr('channels.turn.assign')], ['get_status', tr('channels.turn.status')])
  } else tools.push(['task_propose', tr('channels.turn.suggest')])
  const row = ([tool, label]: string[]) => (
    <div key={tool} className="mt-2 flex flex-wrap items-center gap-2 text-meta text-fg-secondary">
      <code className="w-25 rounded-sm bg-subtle px-1.5 py-0.5 text-accent-fg">{tool}</code>
      {label}
    </div>
  )
  const toggle = (name: string) => (
    <summary className="flex cursor-pointer list-none items-center justify-between font-medium">
      {name}
      <ChevronRight size={14} className="text-fg-muted group-open:rotate-90" aria-hidden />
    </summary>
  )
  return (
    <>
      <details open className="group py-4">
        {toggle(tr('channels.turn.tools'))}
        {tools.map(row)}
      </details>
      {lead && !flow && (
        <details className="group py-4">
          {toggle(tr('channels.turn.secondary'))}
          {row(['get_quota', tr('channels.turn.quota')])}
        </details>
      )}
    </>
  )
}

/** 来源按发送时显示，成员与职责仅在展开时从当前频道读取。 */
export default function ChannelTurnDetails({
  origin,
  text,
  renderBody,
  onOpenTask,
  onClose,
}: {
  origin: ChannelOrigin
  text: string
  renderBody: (source: ChannelOrigin['sources'][number], text: string, detail: boolean) => ReactNode
  onOpenTask: () => void
  onClose: () => void
}) {
  useI18n()
  const dialog = useRef<HTMLDialogElement>(null)
  const channel = useChannels(s => s.channels.find(c => c.id === origin.channelId))
  const members = useChannels(s => s.members)
  const ready = useChannels(s => s.ready)
  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  const title = tr('channels.turn.details')
  return createPortal(
    <dialog
      ref={dialog}
      aria-modal="true"
      aria-label={title}
      onCancel={onClose}
      onClick={event => {
        if (event.target === event.currentTarget) onClose()
      }}
      className="no-drag fixed inset-y-0 right-0 left-auto m-0 h-dvh max-h-none w-96 max-w-full border-l border-line-card bg-surface p-0 text-ui text-fg shadow-popover backdrop:bg-scrim"
    >
      <div className="flex h-full flex-col">
        <div className="flex shrink-0 items-center justify-between border-b border-line-card px-5 py-3">
          <h2 className="font-semibold">{title}</h2>
          <IconButton label={tr('channels.canvas.close')} icon={X} onClick={onClose} />
        </div>
        <div className="min-h-0 flex-1 divide-y divide-line-card overflow-y-auto px-5 pb-6">
          <section className="py-4">
            <div className="flex items-center gap-1 text-accent-fg">
              <Hash size={16} aria-hidden className="shrink-0" />
              <span className="truncate font-semibold">{origin.channelName}</span>
              <span className="shrink-0 text-meta">· {tr('channels.turn.round', { n: origin.round })}</span>
              <span className="ml-auto flex items-center gap-1">
                {!!origin.flow?.assignment?.deps.length && <StepNamesToggle />}
                {text && <CopyButton text={text} label={tr('session.message.copy')} iconOnly />}
              </span>
            </div>
            {origin.sources.map((source, i) => (
              <div key={i} className="mt-3 [overflow-wrap:anywhere]">
                <div className="mb-1 text-meta font-medium text-accent-fg">{sourceLabel(source)}</div>
                <div className="max-h-48 overflow-y-auto text-prose whitespace-pre-wrap">
                  {renderBody(source, text.slice(origin.sources[i - 1]?.end ?? 0, source.end).trim(), true)}
                </div>
              </div>
            ))}
          </section>
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 py-4 text-list">
            {origin.flow && (
              <>
                <dt className="text-fg-muted">{tr('channels.turn.flow')}</dt>
                <dd className="[overflow-wrap:anywhere]">{origin.flow.title}</dd>
              </>
            )}
            <dt className="text-fg-muted">{tr('channels.turn.recipient')}</dt>
            <dd className="[overflow-wrap:anywhere]">
              {origin.assigneeName}
              {origin.lead && <span className="text-fg-muted"> · {tr('channels.turn.lead')}</span>}
            </dd>
            {origin.cwd && (
              <>
                <dt className="text-fg-muted">{tr('channels.turn.cwd')}</dt>
                <dd className="flex items-start gap-1.5 font-mono text-meta [overflow-wrap:anywhere]">
                  <Folder size={14} className="mt-0.5 shrink-0" aria-hidden />
                  {origin.cwd}
                </dd>
              </>
            )}
          </dl>
          {channel ? (
            <section className="py-4">
              <h3 className="font-medium">{tr('channels.turn.members')}</h3>
              {channel.memberIds.map(id => {
                const member = members.find(m => m.id === id)
                if (!member || member.kind !== 'agent') return null
                const duty = channel.roles?.[id]?.duty || member.config?.instructions.trim()
                const permission = member.config?.settings.permissionMode
                const settings = [member.model || member.engine, permission && PERMISSION_INFO[permission].label]
                  .filter(Boolean)
                  .join(' · ')
                return (
                  <div className="mt-3 flex items-center gap-2 text-list" key={id}>
                    <MemberAvatar member={member} size={23} />
                    <span className="max-w-1/2 shrink-0 truncate" title={member.name}>
                      {member.name}
                    </span>
                    <span
                      className="ml-auto min-w-0 truncate text-meta text-fg-muted"
                      title={[duty, settings].filter(Boolean).join('\n')}
                    >
                      {duty || settings}
                    </span>
                  </div>
                )
              })}
            </section>
          ) : (
            ready && <p className="py-4 text-list text-fg-muted">{tr('channels.turn.missing')}</p>
          )}
          {origin.tools && <Tools lead={origin.lead} flow={origin.flow} />}
        </div>
        {channel && (
          <div className="border-t border-line-card p-3">
            <button
              type="button"
              onClick={onOpenTask}
              className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-accent-soft px-3 py-2 font-medium text-accent-fg hover:bg-accent/15"
            >
              {tr('channels.turn.open')}
              <ArrowUpRight size={15} aria-hidden />
            </button>
          </div>
        )}
      </div>
    </dialog>,
    document.body,
  )
}
