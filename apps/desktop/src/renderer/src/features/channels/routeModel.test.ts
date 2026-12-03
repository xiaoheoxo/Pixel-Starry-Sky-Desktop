import { describe, expect, it } from 'vitest'
import type { ChannelMember } from '@/data/types'
import { demoRoute, replyToValue, routePickable, routePlan, routeText } from './routeModel'

const members = [
  { id: 'me', kind: 'human', name: '林夏' },
  { id: 'lead', kind: 'agent', name: '小林' },
  { id: 'fe', kind: 'agent', name: '阿码' },
] as unknown as ChannelMember[]
const nameOf = (id: string) => members.find(m => m.id === id)?.name ?? '?'

describe('输入框上方「交给：」（docs/ui/channels-simplify.md §5.1）', () => {
  it('写法：牵头、默认成员、没人接带原因', () => {
    expect(routeText({ kind: 'lead', memberId: 'lead' }, nameOf)).toMatchObject({ chip: '牵头 小林', tone: 'lead' })
    expect(routeText({ kind: 'member', memberId: 'fe', plan: { on: true } }, nameOf)).toMatchObject({
      chip: '阿码（频道默认）',
      hint: '先出计划，你点开工才动手',
    })
    expect(routeText({ kind: 'none', why: 'short' }, nameOf)).toMatchObject({ chip: '没人接', tone: 'none' })
    expect(routeText({ kind: 'members', memberIds: ['lead', 'fe'] }, nameOf).chip).toBe('小林、阿码')
  })

  it('「拟计划」开关：开着写先出计划；关着写接着哪一件、在做就是追加；你点过的盖过默认', () => {
    const last = { title: '统一入口', running: false }
    const lead = { kind: 'lead', memberId: 'lead', plan: { on: false, last } } as const
    expect(routeText(lead, nameOf).hint).toBe('接着「统一入口」，在它的对话里直接做')
    expect(routeText(lead, nameOf, true).hint).toBe('先出计划，你点开工才动手')
    expect(
      routeText({ kind: 'lead', memberId: 'lead', plan: { on: false, last: { ...last, running: true } } }, nameOf).hint,
    ).toBe('追加到正在做的「统一入口」')
    // 第一次、没有上一件：关掉后写牵头的说明
    expect(routeText({ kind: 'lead', memberId: 'lead', plan: { on: true } }, nameOf, false).hint).toContain(
      '派给合适的人',
    )
    // @ 它时在做：排在后面另开，不追加
    expect(
      routeText({ kind: 'members', memberIds: ['lead'], plan: { on: false, last: { ...last, running: true } } }, nameOf)
        .hint,
    ).toBe('排在正在做的「统一入口」后面')
    expect(routePlan({ kind: 'members', memberIds: ['fe'], plan: { on: true } })).toEqual({ on: true })
    expect(routePlan({ kind: 'members', memberIds: ['fe', 'lead'] })).toBeNull()
    expect(routePlan({ kind: 'refine', memberId: 'lead', title: 't' })).toBeNull()
  })

  it('能改的：交给牵头 / 默认成员 / 提案、太短 / 只接 @ / 没设牵头没人接、改过的；@ 到的、斜杠、串里不能改', () => {
    expect(routePickable({ kind: 'lead', memberId: 'lead' })).toBe(true)
    expect(routePickable({ kind: 'none', why: 'short' })).toBe(true)
    expect(routePickable({ kind: 'none', why: 'slash' })).toBe(false)
    expect(routePickable({ kind: 'none', why: 'thread' })).toBe(false)
    expect(routePickable({ kind: 'members', memberIds: ['fe'] })).toBe(false)
    expect(routePickable({ kind: 'members', memberIds: ['fe'], picked: true })).toBe(true)
  })

  it('演示模式粗算；默认谁接的选择器值', () => {
    const ch = { lead: 'lead', replyTo: null }
    expect(demoRoute(ch, members, '登录页加一个记住我的选项', null, false)).toEqual({ kind: 'lead', memberId: 'lead' })
    expect(demoRoute(ch, members, '好的', null, false)).toEqual({ kind: 'none', why: 'short' })
    expect(demoRoute(ch, members, '@阿码 改按钮', null, false)).toMatchObject({ kind: 'members', memberIds: ['fe'] })
    expect(demoRoute(ch, members, '好的', 'fe', false)).toMatchObject({ kind: 'members', picked: true })
    expect(demoRoute({ lead: null, replyTo: { kind: 'mention' } }, members, '登录页加一个记住我', null, false)).toEqual(
      {
        kind: 'none',
        why: 'mention',
      },
    )
    expect(replyToValue({ replyTo: null })).toBe('lead')
    expect(replyToValue({ replyTo: { kind: 'member', memberId: 'fe' } })).toBe('fe')
  })
})
