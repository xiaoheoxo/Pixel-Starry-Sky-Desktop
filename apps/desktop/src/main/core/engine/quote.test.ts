import { describe, expect, it } from 'vitest'
import type { Item, ProjectRecord, SessionRecord } from '@pixelsky/protocol'
import { quoteSession } from './quote'

const turn = (n: number): Item[] =>
  [
    { kind: 'user', id: `u${n}`, text: `问题 ${n}` },
    { kind: 'assistant', id: `a${n}`, text: `回答 ${n}`, status: 'completed' },
  ] as unknown as Item[]

function host(items: Item[], title = '登录页跳转') {
  const record = { id: 's1', title, engine: 'claude', projectId: 'p1' } as unknown as SessionRecord
  return {
    record: (id: string) => (id === 's1' ? record : null),
    historyItems: async () => items,
    projects: () => [{ id: 'p1', name: 'pixel-web' } as ProjectRecord],
  }
}

describe('quoteSession', () => {
  it('读最后几轮，头一行写标题、引擎、项目和轮次范围', async () => {
    const q = await quoteSession(host([1, 2, 3, 4].flatMap(turn)), 's1', 3)
    expect(q.turns).toBe(4)
    expect(q.text.split('\n')[0]).toBe(
      '引用的对话「登录页跳转」（Claude Code，项目 pixel-web）共 4 轮，下面是第 2–4 轮。',
    )
    expect(q.text).toContain('问题 2')
    expect(q.text).toContain('回答 4')
    expect(q.text).not.toContain('问题 1')
  })

  it('轮数不够时从第一轮开始，超过 5 轮按 5 轮算', async () => {
    expect((await quoteSession(host(turn(1)), 's1', 3)).text).toContain('下面是第 1 轮。')
    const many = await quoteSession(host([1, 2, 3, 4, 5, 6, 7].flatMap(turn)), 's1', 9)
    expect(many.text).toContain('下面是第 3–7 轮。')
  })

  it('没内容返回 0 轮，不存在的会话报错', async () => {
    expect(await quoteSession(host([]), 's1', 3)).toEqual({ title: '登录页跳转', turns: 0, text: '' })
    await expect(quoteSession(host([]), 'nope', 3)).rejects.toThrow('对话不存在')
  })
})
