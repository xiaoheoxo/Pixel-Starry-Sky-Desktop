import { describe, expect, it } from 'vitest'
import type { Item } from '@pixelsky/protocol'
import { buildDoc, selectDoc } from '@/features/export/model'
import { digestDoc, oneLineTools, plainText, shareContent, shareDoc } from './model'

const user = (id: string, text: string): Item => ({ kind: 'user', id, text, createdAt: 0 })
const reply = (id: string, text: string): Item => ({ kind: 'assistant', id, text, status: 'completed' })
const edit = (id: string, path: string, added: number, removed: number): Item => ({
  kind: 'file_change',
  id,
  status: 'completed',
  changes: [{ path, kind: 'update', diff: '+x', added, removed }],
})

const items: Item[] = [
  user('u1', '第一个问题'),
  {
    kind: 'command',
    id: 'c1',
    command: 'pnpm test',
    description: null,
    output: 'ok\n'.repeat(50),
    exitCode: 0,
    status: 'completed',
  },
  edit('f1', 'src/a.ts', 3, 1),
  reply('a1', '先看一下'),
  reply('a1b', '第一轮的结论'),
  user('u2', '第二个问题'),
  edit('f2', 'src/b.ts', 10, 2),
  edit('f3', 'src/a.ts', 1, 1),
  reply('a2', '改好了'),
]
const doc = buildDoc(items, { title: '修复登录页', engine: 'claude', model: 'm' }, 0)
const turn = (n: number) => selectDoc(doc, { tools: true, thinking: false, from: n, to: n })

describe('share model', () => {
  it('one turn keeps tools as one line, no output', () => {
    const tools = oneLineTools(turn(1)).turns[0].parts.filter(p => p.kind === 'tool')
    expect(tools.length).toBeGreaterThan(0)
    expect(tools.every(p => p.kind === 'tool' && p.detail === '')).toBe(true)
  })

  it('the whole session keeps only each question and the last answer', () => {
    expect(digestDoc(doc).turns.map(t => t.parts.map(p => p.id))).toEqual([
      ['u1', 'a1b'],
      ['u2', 'a2'],
    ])
  })

  it('a turn counts its own file changes and points at its first item', () => {
    const { snapshot, text, full } = shareContent(shareDoc(turn(2), 'turn'), items, {
      sessionId: 's1',
      scope: 'turn',
      redacted: 0,
    })
    expect(snapshot).toMatchObject({ turn: 2, turns: 2, files: 2, added: 11, removed: 3, itemId: 'u2' })
    expect(snapshot).toMatchObject({ question: '第二个问题', answer: '改好了', sessionId: 's1' })
    expect(text).toContain('第二个问题')
    expect(full).toContain('改好了')
    expect(full).not.toContain('第一个问题')
  })

  it('the whole session counts every change even though tools were dropped', () => {
    const { snapshot } = shareContent(shareDoc(doc, 'all'), items, { sessionId: 's1', scope: 'all', redacted: 0 })
    expect(snapshot).toMatchObject({ turn: null, turns: 2, files: 2, added: 14, removed: 4 })
    expect(snapshot.question).toBe('第一个问题')
    expect(snapshot.answer).toBe('改好了')
    expect(snapshot).not.toHaveProperty('itemId')
  })

  it('card text drops markdown marks', () => {
    expect(plainText('好的：\n- 先读了 **相关** 文件\n- 跑了 `pnpm test`\n\n```ts\nx\n```\n## 结论')).toBe(
      '好的： 先读了 相关 文件 跑了 pnpm test 结论',
    )
  })
})
