// 输入框上方「交给：」（docs/ui/channels-simplify.md §5.1）：主进程预演出的 ChannelRoute 怎么写、能不能「改」；
// 演示模式没有主进程，按同样的规则粗算一份
import { tr } from '../../i18n/core'
import type { Channel, ChannelMember } from '@/data/types'
import type { ChannelRoute, ChannelRoutePick } from '../../../../shared/types/channels'
import { parseMentions } from '../../../../shared/channels/mentions'

/** 不带 @ 的话至少这么长才交给牵头 / 默认成员（和主进程 LEAD_MIN_CHARS 一致） */
const MIN_CHARS = 8

export type RouteTone = 'lead' | 'member' | 'none'

/** 一行要写的：交给谁（chip）、补一句（hint，可空）、颜色 */
export function routeText(
  route: ChannelRoute,
  nameOf: (id: string) => string,
): {
  chip: string
  hint: string
  tone: RouteTone
} {
  switch (route.kind) {
    case 'follow':
      return route.answer
        ? { chip: tr('channels.route.answer', { name: nameOf(route.memberId) }), hint: '', tone: 'member' }
        : {
            chip: tr('channels.route.follow', { name: nameOf(route.memberId) }),
            hint: tr('channels.route.followHint', { title: route.title }),
            tone: 'member',
          }
    case 'members':
      return {
        chip: route.memberIds.map(nameOf).join(tr('channels.composer.nameSep')),
        hint: route.plan ? tr('channels.route.planHint') : '',
        tone: 'member',
      }
    case 'refine':
      return {
        chip: tr('channels.route.refine', { title: route.title }),
        hint: tr('channels.route.refineHint', { name: nameOf(route.memberId) }),
        tone: 'member',
      }
    case 'lead':
      return {
        chip: tr('channels.route.lead', { name: nameOf(route.memberId) }),
        hint: route.follow
          ? tr('channels.route.leadFollowHint', { title: route.follow.title })
          : route.fresh
            ? tr('channels.route.planHint')
            : tr('channels.route.leadHint'),
        tone: 'lead',
      }
    case 'member':
      return {
        chip: tr('channels.route.member', { name: nameOf(route.memberId) }),
        hint: route.plan ? tr('channels.route.planHint') : '',
        tone: 'member',
      }
    default:
      return { chip: tr('channels.route.none'), hint: tr(`channels.route.why.${route.why}`), tone: 'none' }
  }
}

/** 这一条能不能「改」交给谁：不 @ 时交给牵头 / 默认成员 / 提案、没人接（太短、只接 @、没设牵头）、已经改过的 */
export function routePickable(route: ChannelRoute): boolean {
  if (route.kind === 'lead' || route.kind === 'member' || route.kind === 'refine') return true
  if (route.kind === 'members') return !!route.picked
  return route.kind === 'none' && ['short', 'mention', 'noLead', 'note'].includes(route.why)
}

/** 频道默认谁接，选择器的值：lead（牵头；没设牵头时就是没人接）/ mention / 成员 id */
export function replyToValue(channel: Pick<Channel, 'replyTo'>): string {
  const to = channel.replyTo
  return !to ? 'lead' : to.kind === 'mention' ? 'mention' : to.memberId
}

/** 演示模式：没有主进程，按 @、斜杠、长度、默认谁接粗算（不管提案、卡片） */
export function demoRoute(
  channel: Pick<Channel, 'lead' | 'replyTo'>,
  members: readonly ChannelMember[],
  text: string,
  pick: ChannelRoutePick | null,
  inThread: boolean,
): ChannelRoute {
  const t = text.trim()
  const isAgent = (id: string) => members.some(m => m.id === id && m.kind === 'agent')
  // 正文里明写了 @ 哪个 AI 成员就按正文的，不按「改」选的（和主进程一样）
  const parsed = parseMentions(t, members).filter(isAgent)
  const picked = !!pick && pick !== 'note' && !parsed.length
  const agents = picked ? [pick!].filter(isAgent) : parsed
  if (agents.length) return { kind: 'members', memberIds: agents, plan: false, ...(picked ? { picked: true } : {}) }
  if (pick === 'note') return { kind: 'none', why: 'note' }
  if (inThread) return { kind: 'none', why: 'thread' }
  if (t.startsWith('/')) return { kind: 'none', why: 'slash' }
  const to = channel.replyTo
  if (to?.kind === 'mention') return { kind: 'none', why: 'mention' }
  const target = to?.kind === 'member' ? to.memberId : channel.lead
  if (!target) return { kind: 'none', why: 'noLead' }
  if (t.length < MIN_CHARS) return { kind: 'none', why: 'short' }
  return to?.kind === 'member' ? { kind: 'member', memberId: target, plan: false } : { kind: 'lead', memberId: target }
}
