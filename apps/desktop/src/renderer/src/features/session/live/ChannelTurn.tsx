import { ChevronRight, Hash } from 'lucide-react'
import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react'
import type { ChannelOrigin } from '@pixelsky/protocol'
import { tr } from '@/i18n/core'
import { useI18n } from '@/i18n/I18nProvider'
import { freshRequest, useExpandRequest } from '@/features/search/expand'
import { StepNumber, StepText } from '@/features/channels/StepReferences'
import { channelActions, useChannels } from '@/features/channels/store'
import { setPage } from '@/features/layout/page'

const ChannelTurnDetails = lazy(() => import('./ChannelTurnDetails'))

type Source = ChannelOrigin['sources'][number]

export function sourceLabel(source: Source): string {
  return tr(`channels.turn.${source.kind}`, { name: source.authorName })
}

/** 排队期间可能汇合多位成员的结果。按宿主记录的边界分段，不解析用户写下的 Markdown。 */
export function ChannelTurn({
  origin,
  text,
  id,
  children,
}: {
  origin: ChannelOrigin
  text: string
  id: string
  children: (text: string, renderText?: (text: string) => ReactNode) => ReactNode
}) {
  useI18n()
  const [open, setOpen] = useState(false)
  const request = useExpandRequest(id)
  const group = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (freshRequest(request))
      group.current?.querySelectorAll('details').forEach(row => {
        row.open = true
      })
  }, [request])
  const { sources, channelName, flow, channelId } = origin
  const missing = useChannels(s => !!flow?.stepId && s.ready && !s.channels.some(c => c.id === channelId))
  const openTask = (stepId?: string) => {
    setOpen(false)
    setPage('channels')
    channelActions.select(channelId)
    void channelActions.focusMessage(channelId, flow?.messageId ?? origin.taskId, flow?.at ?? origin.taskAt, stepId)
  }
  const body = (source: Source, part: string, detail = false) => {
    // 只有宿主生成的分派首轮带编号前缀。旧卡没有快照时也能画出标题，不猜上游。
    const prefix = source.kind === 'step' && flow?.stepId && /^([①-⑨]) /.exec(part)
    if (!prefix) return detail ? part : children(part)
    const assignment = flow.assignment
    const n = assignment?.number ?? prefix[1].charCodeAt(0) - 0x245f
    const raw = part.slice(prefix[0].length)
    const title = raw.slice(0, assignment?.titleLength ?? raw.split('\n', 1)[0].length)
    const goal = raw.slice(title.length).replace(/^\n/, '')
    const deps = missing ? [] : (assignment?.deps ?? [])
    const renderText = (value: string) => <StepText text={value} deps={deps} onOpen={openTask} />
    return (
      <div className="flow-assignment">
        <span className="flow-marker">
          <StepNumber n={n} />
        </span>
        <div className="font-semibold leading-[1.6]">{renderText(title)}</div>
        {goal && <div className="flow-goal mt-[3px] text-fg-body">{children(goal, renderText)}</div>}
      </div>
    )
  }
  const replies = sources.every(row => row.kind === 'result')
  const label =
    sources.length === 1
      ? sourceLabel(sources[0])
      : tr(replies ? 'channels.turn.results' : 'channels.turn.group', { count: sources.length })
  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        className="no-drag mb-1.5 flex w-full min-w-0 items-center gap-1.5 rounded-md text-meta whitespace-nowrap text-accent-fg hover:bg-accent/5"
        title={`#${channelName} · ${label}`}
        onClick={() => setOpen(true)}
      >
        <span className="flex min-w-0 items-center gap-0.5 font-semibold">
          <Hash aria-hidden size={14} strokeWidth={2} className="shrink-0" />
          <span className="truncate">{channelName}</span>
        </span>
        <span aria-hidden className="opacity-60">
          ·
        </span>
        <span className="min-w-0 truncate">{label}</span>
        <span className="ml-auto flex shrink-0 items-center gap-0.5 pl-2 text-label">
          {tr('channels.receipt.details')}
          <ChevronRight size={13} aria-hidden />
        </span>
      </button>
      {sources.length < 2 ? (
        sources.length ? (
          body(sources[0], text)
        ) : (
          children(text)
        )
      ) : (
        <div ref={group} className="divide-y divide-line-card">
          {sources.map((source, index) => {
            const part = text.slice(sources[index - 1]?.end ?? 0, source.end).trim()
            return (
              <details key={index} className="group/source py-1.5" open={source.kind !== 'result'}>
                <summary className="flex cursor-pointer list-none items-center gap-2 text-list whitespace-normal">
                  <span className="shrink-0 font-medium text-accent-fg">{sourceLabel(source)}</span>
                  <span className="min-w-0 truncate text-fg-secondary" title={source.title}>
                    {source.title || part.slice(0, 100)}
                  </span>
                  <ChevronRight
                    size={14}
                    aria-hidden
                    className="ml-auto shrink-0 text-fg-muted group-open/source:rotate-90"
                  />
                </summary>
                <div className="pt-1">{body(source, part)}</div>
              </details>
            )
          })}
        </div>
      )}
      {open && (
        <Suspense fallback={null}>
          <ChannelTurnDetails
            origin={origin}
            text={text}
            renderBody={body}
            onOpenTask={() => openTask()}
            onClose={() => setOpen(false)}
          />
        </Suspense>
      )}
    </>
  )
}
