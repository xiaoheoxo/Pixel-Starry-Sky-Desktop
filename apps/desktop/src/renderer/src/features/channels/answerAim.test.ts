import { describe, expect, it } from 'vitest'
import { NO_AIM, settleAim, type AnswerAim } from './answerAim'

describe('settleAim', () => {
  it('没打字时对准最新的；打着字时新来的不抢，对着的没了就当普通消息', () => {
    const a = settleAim(NO_AIM, ['a'], false)
    expect(a.id).toBe('a')
    expect(settleAim(a, ['b', 'a'], false).id).toBe('b')
    expect(settleAim(a, ['b', 'a'], true)).toBe(a)
    expect(settleAim(a, ['b'], true).id).toBeNull()
    expect(settleAim(NO_AIM, ['a'], true)).toBe(NO_AIM)
  })

  it('自己换过来的不被新来的顶掉；点过「当普通消息发」的不再自动对准，新来的照样对准', () => {
    const picked: AnswerAim = { id: 'a', picked: true, skipped: [] }
    expect(settleAim(picked, ['b', 'a'], false)).toBe(picked)
    expect(settleAim(picked, ['b'], false).id).toBe('b')
    const plain: AnswerAim = { id: null, picked: false, skipped: ['a'] }
    expect(settleAim(plain, ['a'], false)).toBe(plain)
    expect(settleAim(plain, ['b', 'a'], false).id).toBe('b')
  })
})
