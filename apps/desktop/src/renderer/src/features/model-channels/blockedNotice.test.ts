import { describe, expect, it } from 'vitest'
import { blockedNoticeText } from './blockedNotice'

describe('没换成账号的提示（docs/ui/feature-gaps-batch3.md §1）', () => {
  it('每个账号写为什么不行；恢复时间过了不写', () => {
    const now = new Date(2026, 11, 13, 12, 0).getTime()
    const text = blockedNoticeText(
      {
        engine: 'claude',
        accounts: [
          { id: 'a', name: 'personal@x', reason: 'expired', resetsAt: null },
          { id: 'b', name: 'alt@x', reason: 'used', resetsAt: new Date(2026, 11, 13, 14, 20).getTime() },
          { id: 'c', name: 'old@x', reason: 'used', resetsAt: now - 1 },
        ],
      },
      now,
    )
    expect(text).toBe('没换成账号：另外 3 个账号：personal@x 已登出、alt@x 也用完了（14:20 恢复）、old@x 也用完了')
  })
})
