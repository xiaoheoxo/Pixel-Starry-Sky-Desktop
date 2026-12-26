// 输入框上方「交给：」（docs/ui/channels-simplify.md §5.1）：主进程预演出的 ChannelRoute 怎么写、能不能「改」；
// 演示模式没有主进程，按同样的规则粗算一份
import { tr } from '../../i18n/core'
import type { Channel, ChannelMember } from '@/data/types'
import type { ChannelRoute, ChannelRoutePick, RoutePlan } from '../../../../shared/types/channels'
import { parseMentions } from '../../../../shared/channels/mentions'

/** 不带 @ 的话至少这么长才交给指定的默认成员，主 Agent 除外（和主进程 LEAD_MIN_CHARS 一致） */
const MIN_CHARS = 8

export type RouteTone = 'lead' | 'member' | 'none'

/** 这条的「拟计划」开关：交给一个本机 AI 时有；pick 是你点过的值，没点按默认 */
export function routePlan(route: ChannelRoute | null): RoutePlan | null {
  return route && (route.kind === 'lead' || route.kind === 'member' || route.kind === 'members')
    ? (route.plan ?? null)
    : null
}

/**
 * 开关开着写「先出计划」，关着写接着哪一件：在做时不 @ 是追加进那一轮，@ 它（mention）是排在后面另开一张；没有上一件时不写
 */
function planHint(plan: RoutePlan, on: boolean, mention = false): string {
  if (on) return tr('channels.route.planHint')
  if (!plan.last) return ''
  const key = !plan.last.running
    ? 'channels.route.continueHint'
    : mention
      ? 'channels.route.queueHint'
      : 'channels.route.appendHint'
  return tr(key, { title: plan.last.title })
}

/** 一行要写的：交给谁（chip）、补一句（hint，可空）、颜色。planOn：「拟计划」开关现在开没开（你点过的或默认） */
export function routeText(
  route: ChannelRoute,
  nameOf: (id: string) => string,
  planOn?: boolean,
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
        hint: route.plan ? planHint(route.plan, planOn ?? route.plan.on, true) : '',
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
        hint: (route.plan && planHint(route.plan, planOn ?? route.plan.on)) || tr('channels.route.leadHint'),
        tone: 'lead',
      }
    case 'member':
      return {
        chip: tr('channels.route.member', { name: nameOf(route.memberId) }),
        hint: route.plan ? planHint(route.plan, planOn ?? route.plan.on) : '',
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
  if (agents.length) return { kind: 'members', memberIds: agents, ...(picked ? { picked: true } : {}) }
  if (pick === 'note') return { kind: 'none', why: 'note' }
  if (inThread) return { kind: 'none', why: 'thread' }
  if (t.startsWith('/')) return { kind: 'none', why: 'slash' }
  const to = channel.replyTo
  if (to?.kind === 'mention') return { kind: 'none', why: 'mention' }
  const target = to?.kind === 'member' ? to.memberId : channel.lead
  if (!target) return { kind: 'none', why: 'noLead' }
  if (!t || (to?.kind === 'member' && t.length < MIN_CHARS)) return { kind: 'none', why: 'short' }
  return to?.kind === 'member' ? { kind: 'member', memberId: target } : { kind: 'lead', memberId: target }
}
