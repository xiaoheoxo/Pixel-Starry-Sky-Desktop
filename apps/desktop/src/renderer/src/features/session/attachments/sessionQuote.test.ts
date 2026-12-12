import { describe, expect, it } from 'vitest'
import { validateFiles } from '@pixelsky/protocol'
import { quoteAttachment, quoteInfo, quoteTitle } from './sessionQuote'

describe('引用对话的附件（docs/ui/at-session.md §3）', () => {
  it('会话 id、轮数、时间存进附件 id 再解出来；远端会话 id 也能过附件校验', () => {
    const info = {
      sessionId: 'ssh-0f3a9c2e-1b2d-4e5f-8a9b-0c1d2e3f4a5b~7d1e2f3a-4b5c-6d7e-8f90-a1b2c3d4e5f6',
      count: 3,
      at: 1_765_500_000_000,
    }
    const file = quoteAttachment(info, { title: '登录/页 跳转', text: '引用的对话\n第 1 轮' })
    expect(quoteInfo(file.id)).toEqual(info)
    expect(validateFiles([file])).toHaveLength(1)
    expect(file).toMatchObject({ name: '对话-登录 页 跳转.md', lines: 2, encoding: 'utf-8' })
    expect(quoteTitle(file)).toBe('登录 页 跳转')
  })

  it('普通文件附件不当成引用', () => {
    expect(quoteInfo(crypto.randomUUID())).toBeNull()
    expect(quoteInfo('q3_abc_!!')).toBeNull()
  })
})
