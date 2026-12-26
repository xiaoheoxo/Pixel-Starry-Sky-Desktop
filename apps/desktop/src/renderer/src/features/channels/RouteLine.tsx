// 输入框上方「交给：」（docs/ui/channels-simplify.md §5.1、§5.2）：没打字时是频道的「不 @ 时交给」选择器（主输入框），
// 打字时写明这条发出去交给谁（主进程按发送时同样的判断预演），能「改」的只改这一条
import { useEffect, useState } from 'react'
import { useI18n } from '@/i18n/I18nProvider'
import { tr, translateMessage } from '../../i18n/core'
import { cn, Select, useToast } from '@/ui'
import type { Channel, ChannelMember } from '@/data/types'
import type { ChannelReplyTo, ChannelRoute, ChannelRoutePick } from '../../../../shared/types/channels'
import { channelActions } from './store'
import { replyToValue, routePickable, routeText } from './routeModel'

/** 停这么久没打字再问主进程 */
const DEBOUNCE_MS = 200

const TONE: Record<ReturnType<typeof routeText>['tone'], string> = {
  lead: 'bg-accent-soft text-accent-fg',
  member: 'bg-subtle text-fg-secondary',
  none: 'bg-subtle text-fg-muted',
}

export function RouteLine({
  channel,
  members,
  text,
  replyToId,
  threadId,
  pick,
  onPick,
  planOn,
  onRoute,
}: {
  channel: Channel
  members: readonly ChannelMember[]
  text: string
  replyToId: string | null
  threadId: string | null
  /** 只改这一条（发出后清掉） */
  pick: ChannelRoutePick | null
  onPick: (pick: ChannelRoutePick | null) => void
  /** 「拟计划」开关现在开没开（输入框底栏的按钮）：hint 跟着它写 */
  planOn?: boolean
  /** 预演出来的交给谁（输入框据此决定显不显示「拟计划」开关） */
  onRoute?: (route: ChannelRoute | null) => void
}) {
  useI18n()
  const toast = useToast()
  const agents = members.filter(m => m.kind === 'agent')
  const nameOf = (id: string) => members.find(m => m.id === id)?.name ?? '?'
  const body = text.trim()
  const [route, setRoute] = useState<ChannelRoute | null>(null)
  // 预演结果交给输入框（底栏的「拟计划」开关看它）
  useEffect(() => onRoute?.(route), [route, onRoute])
  // 快照一推就是新数组、新对象（有活在跑时很频繁）：按内容比，不然防抖一直被重置、预演出不来
  const membersKey = members.map(m => m.id).join(',')
  const replyToKey = JSON.stringify(channel.replyTo ?? null)
  useEffect(() => {
    if (!body) {
      setRoute(null)
      return
    }
    let live = true
    const timer = setTimeout(() => {
      channelActions
        .route(channel.id, { text: body, replyToId, threadId, route: pick })
        .then(r => live && setRoute(r))
        .catch(() => live && setRoute(null))
    }, DEBOUNCE_MS)
    return () => {
      live = false
      clearTimeout(timer)
    }
    // 频道设置（牵头、默认谁接）、成员变了也重算
  }, [body, replyToId, threadId, pick, channel.id, channel.lead, replyToKey, membersKey])
  if (!agents.length) return null

  // 没打字：主输入框给频道的「不 @ 时交给」选择器；串里不写
  if (!body) {
    if (threadId) return null
    const lead = channel.lead ? agents.find(m => m.id === channel.lead) : undefined
    const options = [
      {
        value: 'lead',
        label: lead ? tr('channels.route.lead', { name: lead.name }) : tr('channels.route.defaultNoLead'),
      },
      { value: 'mention', label: tr('channels.route.defaultMention') },
      ...agents.filter(m => m.id !== lead?.id).map(m => ({ value: m.id, label: m.name })),
    ]
    const save = (v: string) => {
      const replyTo: ChannelReplyTo | null =
        v === 'lead' ? null : v === 'mention' ? { kind: 'mention' } : { kind: 'member', memberId: v }
      void channelActions
        .updateChannel(channel.id, { replyTo })
        .catch(e => toast(translateMessage((e as Error).message)))
    }
    return (
      <div
        data-route-default
        title={tr('channels.route.defaultLabel')}
        className="ml-1 flex min-w-0 items-center border-l border-line pl-2 text-meta text-fg-muted"
      >
        <Select<string>
          label={tr('channels.route.defaultLabel')}
          className="h-6! w-auto! min-w-0 text-meta"
          fitContent
          value={replyToValue(channel)}
          options={options}
          onChange={save}
          disabled={!!channel.archivedAt}
        />
      </div>
    )
  }
  if (!route) return threadId ? <div className="h-7 pb-1" aria-hidden /> : null
  const { chip, hint, tone } = routeText(route, nameOf, planOn)
  const pickOptions = [
    // 没改时这一项就是按钮上的字（「改这一条」），改过后是「按频道默认」（撤销）
    { value: '', label: tr(pick ? 'channels.route.pickDefault' : 'channels.route.pick') },
    { value: 'note', label: tr('channels.route.pickNote') },
    ...agents.map(m => ({ value: m.id, label: tr('channels.route.pickMember', { name: m.name }) })),
  ]
  return (
    <div data-route={route.kind} className="flex min-w-0 items-center gap-1.5 pb-1 text-meta">
      <span className="shrink-0 text-fg-faint">{tr('channels.route.label')}</span>
      <span className={cn('max-w-[50%] shrink-0 truncate rounded-full px-2 leading-5', TONE[tone])} title={chip}>
        {chip}
      </span>
      {hint && (
        <span className="min-w-0 truncate text-fg-faint" title={hint}>
          {hint}
        </span>
      )}
      {(routePickable(route) || pick) && (
        <Select<string>
          label={tr('channels.route.pick')}
          className="ml-auto h-6! w-auto! shrink-0 text-meta"
          fitContent
          value={pick ?? ''}
          options={pickOptions}
          onChange={v => onPick(v ? v : null)}
        />
      )}
    </div>
  )
}
