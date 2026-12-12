// 输入框里的 @ 引用文件（docs/ui/workbench-ux-3.md §2.6）
import { describe, expect, it } from 'vitest'
import type { FileEntry } from '../../../../shared/types/workspace'
import {
  applyMention,
  folderMention,
  insertAt,
  insertMention,
  mentionAt,
  rankEntries,
  rankSessions,
  splitQuery,
} from './mention'

const file = (path: string, kind: FileEntry['kind'] = 'file'): FileEntry => ({
  name: path.split('/').pop()!,
  path,
  kind,
})

describe('@ 引用文件', () => {
  it('光标前的 @ 词：开头、空白后算；邮箱、中间有空白、光标不在词尾不算', () => {
    expect(mentionAt('@', 1)).toEqual({ start: 0, query: '' })
    expect(mentionAt('看看 @src/ap', 10)).toEqual({ start: 3, query: 'src/ap' })
    expect(mentionAt('看看\n@app', 7)).toEqual({ start: 3, query: 'app' })
    expect(mentionAt('mail a@b.com', 12)).toBeNull()
    expect(mentionAt('@src app', 8)).toBeNull()
    expect(mentionAt('@src 后面', 3)).toEqual({ start: 0, query: 'sr' })
  })

  it('选文件换成 @路径 加空格，选目录补 / 接着选，路径有空格加引号', () => {
    const text = '看看 @ap 的登录'
    const m = mentionAt(text, 6)!
    expect(applyMention(text, m, 6, file('src/app.ts'))).toEqual({ text: '看看 @src/app.ts 的登录', caret: 15 })
    expect(applyMention('@sr', mentionAt('@sr', 3)!, 3, file('src', 'directory'))).toEqual({ text: '@src/', caret: 5 })
    expect(applyMention('@my', mentionAt('@my', 3)!, 3, file('docs/my notes.md')).text).toBe('@"docs/my notes.md" ')
  })

  it('菜单插入 @：前面不是空白时补空格', () => {
    expect(insertMention('', 0, 0)).toEqual({ text: '@', caret: 1 })
    expect(insertMention('看看', 2, 2)).toEqual({ text: '看看 @', caret: 4 })
    expect(insertMention('看看 ', 3, 3)).toEqual({ text: '看看 @', caret: 4 })
    expect(insertMention('ab', 1, 2)).toEqual({ text: 'a @', caret: 3 })
  })

  it('查询拆成目录和名字', () => {
    expect(splitQuery('')).toEqual({ dir: '', name: '' })
    expect(splitQuery('app')).toEqual({ dir: '', name: 'app' })
    expect(splitQuery('src/')).toEqual({ dir: 'src', name: '' })
    expect(splitQuery('src/feat/ap')).toEqual({ dir: 'src/feat', name: 'ap' })
  })

  it('按名字找到的：只留目录下的，名字开头对上的在前，再按路径短的在前', () => {
    const found = [file('test/app.test.ts'), file('src/mapper.ts'), file('src/app.ts'), file('src/deep/app.ts')]
    expect(rankEntries(found, '', 'app').map(e => e.path)).toEqual([
      'src/app.ts',
      'src/deep/app.ts',
      'test/app.test.ts',
      'src/mapper.ts',
    ])
    expect(rankEntries(found, 'SRC', 'app').map(e => e.path)).toEqual([
      'src/app.ts',
      'src/deep/app.ts',
      'src/mapper.ts',
    ])
  })
})

describe('拖进来的文件夹（GitHub #15）', () => {
  it('工作目录里的写相对路径（末尾带 /），外面的写绝对路径', () => {
    expect(folderMention('D:\\proj\\src\\utils', 'D:\\proj')).toBe('@src/utils/ ')
    expect(folderMention('d:\\PROJ\\src', 'D:\\proj\\')).toBe('@src/ ')
    expect(folderMention('D:\\other\\logs\\', 'D:\\proj')).toBe('@D:\\other\\logs ')
    expect(folderMention('D:\\project2', 'D:\\proj')).toBe('@D:\\project2 ')
    expect(folderMention('/home/me/proj/lib', '/home/me/proj')).toBe('@lib/ ')
    expect(folderMention('D:\\proj', 'D:\\proj')).toBe('@D:\\proj ')
  })

  it('路径有空格时加引号，引号前不留反斜杠；没有工作目录时写绝对路径', () => {
    expect(folderMention('D:\\My Docs\\notes', null)).toBe('@"D:\\My Docs\\notes" ')
    expect(folderMention('D:\\proj\\my dir', 'D:\\proj')).toBe('@"my dir/" ')
  })

  it('插在光标处，前面不是空白时补空格', () => {
    expect(insertAt('看下', 2, 2, '@src/ ')).toEqual({ text: '看下 @src/ ', caret: 9 })
    expect(insertAt('', 0, 0, '@src/ ')).toEqual({ text: '@src/ ', caret: 6 })
  })
})

describe('@ 引用对话（docs/ui/at-session.md）', () => {
  const row = (id: string, title: string, projectId: string, updatedAt: number, archivedAt: number | null = null) => ({
    id,
    title,
    projectId,
    updatedAt,
    archivedAt,
  })
  const all = [
    row('a', '登录页跳转', 'p1', 50),
    row('b', '登录接口压测', 'p2', 90),
    row('c', '支付回调', 'p1', 80),
    row('d', '旧的登录', 'p1', 99, 1),
    row('me', '登录当前', 'p1', 100),
    ...Array.from({ length: 6 }, (_, i) => row(`x${i}`, `别的 ${i}`, 'p1', i)),
  ]
  const ids = (list: { id: string }[]) => list.map(s => s.id)

  it('没写字：本项目最近 5 个，不含自己和归档的', () => {
    expect(ids(rankSessions(all, '', 'p1', ['me']))).toEqual(['c', 'a', 'x5', 'x4', 'x3'])
  })

  it('写了字：按标题找全部项目，本项目排前面；已引用的不再列；带 / 不列', () => {
    expect(ids(rankSessions(all, '登录', 'p1', ['me']))).toEqual(['a', 'b'])
    expect(ids(rankSessions(all, '登录', 'p1', ['me', 'a']))).toEqual(['b'])
    expect(rankSessions(all, 'src/登录', 'p1', [])).toEqual([])
  })
})
