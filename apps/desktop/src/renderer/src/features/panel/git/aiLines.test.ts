import { describe, expect, it } from 'vitest'
import type { Item, SessionSnapshot } from '@pixelsky/protocol'
import { aiWrittenLines, markAiLines, sameBag } from './aiLines'

const snap = (projectId: string, items: Item[]) => ({ record: { projectId }, items }) as unknown as SessionSnapshot
const change = (path: string, diff: string, status = 'completed') =>
  ({
    kind: 'file_change',
    id: path + diff,
    status,
    changes: [{ path, kind: 'update', diff, added: 0, removed: 0 }],
  }) as unknown as Item

describe('认出 AI 写的行', () => {
  it('取完成的改动里 + 开头的行，路径按结尾对上，只看这个项目', () => {
    const bag = aiWrittenLines(
      [
        snap('p1', [
          change('D:\\Repo\\src\\A.ts', '@@ -1 +1,2 @@\n-old\n+  const a = 1\n+}\n context'),
          change('src/a.ts', '+const a = 1', 'running'),
          change('other/a.ts', '+nope'),
        ]),
        snap('p2', [change('src/a.ts', '+other project')]),
      ],
      'src/a.ts',
      'p1',
      true,
    )
    expect([...bag]).toEqual([
      ['const a = 1', 1],
      ['}', 1],
    ])
  })
  it('逐行对：同样的行写过几次认几次，空行不算谁的，改过的行算自己的', () => {
    const bag = new Map([
      ['x()', 1],
      ['}', 1],
    ])
    expect(markAiLines(['x()', '  x()', '', '}', 'x(1)'], bag)).toEqual([true, false, null, true, false])
  })
  it('内容一样才算同一份', () => {
    expect(sameBag(new Map([['a', 1]]), new Map([['a', 1]]))).toBe(true)
    expect(sameBag(new Map([['a', 1]]), new Map([['a', 2]]))).toBe(false)
    expect(
      sameBag(
        new Map([['a', 1]]),
        new Map([
          ['a', 1],
          ['b', 1],
        ]),
      ),
    ).toBe(false)
  })
})
