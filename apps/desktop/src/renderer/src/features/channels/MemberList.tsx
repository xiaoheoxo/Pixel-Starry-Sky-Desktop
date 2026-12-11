// 频道页左栏的「AI 成员」组（docs/ui/member-page.md §2.1）：本机所有 AI 成员，点一行在中间打开它的整页
import { useState } from 'react'
import { ChevronDown, Plus, Search } from 'lucide-react'
import { useI18n } from '@/i18n/I18nProvider'
import { tr, type TranslationKey } from '@/i18n/core'
import { IconButton } from '@/ui'
import { cn } from '@/ui/cn'
import type { AgentMember, ChannelAgentStatus, ChannelMember } from '../../../../shared/types/channels'
import { MemberAvatar } from './ChannelMessage'
import { channelActions, useChannels } from './store'
import { capOf } from './MemberLimits'

/** 成员多于这么多个时组里出搜索框 */
const SEARCH_MIN = 8

const STATUS: Record<ChannelAgentStatus, TranslationKey> = {
  idle: 'channels.status.idle',
  running: 'channels.status.running',
  waiting: 'channels.status.waiting',
  offline: 'channels.status.offline',
}

/** 空闲、今天的花费到了每天上限：列表上写「到上限」 */
const capped = (a: AgentMember) => a.status === 'idle' && !!capOf(a.config, a.usage?.today.costUsd)?.hit

/** 本机自己的成员（团队里别人的成员、团队登记的副本不算），和「管理 AI 成员」同一个范围 */
export function ownAgents(members: readonly ChannelMember[]): AgentMember[] {
  return members.filter((m): m is AgentMember => m.kind === 'agent' && !!m.config && !m.teamAgentId)
}

export function MemberList({
  collapsed,
  onToggle,
  onNew,
}: {
  collapsed: boolean
  onToggle: () => void
  /** 新建成员（没有就不显示 ＋） */
  onNew: (() => void) | null
}) {
  useI18n()
  const members = useChannels(s => s.members)
  const openId = useChannels(s => (s.needsOpen && s.overview === 'member' ? s.memberPage : null))
  const [query, setQuery] = useState('')
  const agents = ownAgents(members)
  if (!agents.length && !onNew) return null
  const q = query.trim().toLowerCase()
  const shown = q ? agents.filter(a => a.name.toLowerCase().includes(q)) : agents
  return (
    <section className="mt-2 flex shrink-0 flex-col" data-member-list="">
      <div className="flex h-7 shrink-0 items-center gap-1 pr-1 pl-1">
        <button
          type="button"
          aria-expanded={!collapsed}
          aria-label={tr('channels.memberList.toggle')}
          onClick={onToggle}
          className="flex min-w-0 flex-1 items-center gap-1 rounded-md px-1 text-left text-label font-medium text-fg-muted hover:text-fg-secondary"
        >
          <ChevronDown
            size={12}
            strokeWidth={1.75}
            className={cn('shrink-0 transition-transform', collapsed && '-rotate-90')}
          />
          <h3 className="min-w-0 truncate">{tr('channels.memberList.title')}</h3>
          <span className="shrink-0 font-normal text-fg-faint">{agents.length}</span>
        </button>
        {onNew && (
          <IconButton icon={Plus} label={tr('channels.memberList.new')} size={22} iconSize={14} onClick={onNew} />
        )}
      </div>
      {!collapsed && (
        <div className="flex flex-col gap-px">
          {agents.length > SEARCH_MIN && (
            <label className="mx-1 mb-1 flex h-7 items-center gap-1.5 rounded-md bg-subtle px-2 text-fg-muted">
              <Search size={13} strokeWidth={1.5} className="shrink-0" />
              <input
                type="search"
                value={query}
                onChange={e => setQuery(e.target.value)}
                aria-label={tr('channels.memberList.search')}
                placeholder={tr('channels.memberList.search')}
                className="min-w-0 flex-1 bg-transparent text-meta text-fg outline-none placeholder:text-fg-faint"
              />
            </label>
          )}
          {shown.length === 0 && q && (
            <p className="px-3 py-1 text-meta text-fg-faint">{tr('channels.memberList.empty')}</p>
          )}
          {shown.map(a => (
            <button
              key={a.id}
              type="button"
              data-member-row={a.id}
              aria-current={openId === a.id ? 'page' : undefined}
              onClick={() => channelActions.openMember(a.id)}
              className={cn(
                'flex h-8 w-full min-w-0 items-center gap-2 rounded-md px-2.5 text-list',
                openId === a.id ? 'bg-selected font-medium text-fg' : 'text-fg-secondary hover:bg-hover hover:text-fg',
              )}
            >
              <MemberAvatar member={a} size={18} />
              <span className="min-w-0 flex-1 truncate text-left">{a.name}</span>
              <span
                className={cn(
                  'shrink-0 text-label font-normal',
                  capped(a)
                    ? 'text-danger'
                    : a.status === 'running'
                      ? 'text-accent-fg'
                      : a.status === 'waiting'
                        ? 'text-warn'
                        : 'text-fg-faint',
                )}
              >
                {capped(a)
                  ? tr('channels.limits.hit')
                  : a.status === 'idle' && a.queued
                    ? tr('channels.memberList.queued', { n: a.queued })
                    : tr(STATUS[a.status])}
              </span>
            </button>
          ))}
        </div>
      )}
    </section>
  )
}
