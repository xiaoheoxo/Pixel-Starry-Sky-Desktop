// 成员整页有没保存的改动时离开先问（docs/ui/member-page.md §2.1）：切频道、关整页、切到别的页面都拦下，
// 「留下」不走，「放弃并离开」再走原来那一步（审查 2026-12-11：切页面原来直接丢改动、点频道会先切走）
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/data', () => ({
  isDemo: false,
  channels: [],
  channelMembers: [],
  channelMessages: {},
  channelTeams: [],
}))
vi.stubGlobal('window', {
  addEventListener: () => {},
  removeEventListener: () => {},
  dispatchEvent: () => true,
})

const { channelActions, getChannels } = await import('./store')
const { getPage, setPage } = await import('@/features/layout/page')

describe('成员整页离开前先问', () => {
  it('切到别的页面、关整页：有改动时拦下，留下不走，放弃后走', () => {
    setPage('channels')
    channelActions.openMember('a1')
    channelActions.setMemberDirty(true)

    setPage('workbench')
    expect(getPage()).toBe('channels')
    expect(getChannels().memberLeave).not.toBeNull()
    channelActions.answerMemberLeave(false)
    expect(getPage()).toBe('channels')
    expect(getChannels().memberLeave).toBeNull()

    channelActions.openNeeds(false)
    expect(getChannels().needsOpen).toBe(true)
    channelActions.answerMemberLeave(true)
    expect(getChannels().needsOpen).toBe(false)
    expect(getChannels().memberDirty).toBe(false)

    // 没改动直接走
    channelActions.openMember('a1')
    setPage('workbench')
    expect(getPage()).toBe('workbench')
  })

  it('有改动时 leaveMemberThen 等回答，放弃后才执行', () => {
    setPage('channels')
    channelActions.openMember('a1')
    channelActions.setMemberDirty(true)
    const go = vi.fn()
    channelActions.leaveMemberThen(go)
    expect(go).not.toHaveBeenCalled()
    channelActions.answerMemberLeave(true)
    expect(go).toHaveBeenCalledTimes(1)
  })
})
