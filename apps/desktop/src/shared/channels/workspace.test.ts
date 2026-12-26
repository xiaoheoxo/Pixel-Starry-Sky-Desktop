// 频道工作区：清理文件夹和职责、派活提示词里的工作区一段
import { describe, expect, it } from 'vitest'
import { cleanFolders, cleanRoles, folderName, FOLDERS_MAX, samePath, withMainFolder, workspaceText } from './workspace'

describe('cleanFolders', () => {
  it('去掉空路径和重复的（不分大小写、斜杠方向、结尾斜杠），用途去空白，只读只认 true', () => {
    expect(
      cleanFolders([
        { path: ' F:\\a ', note: ' 前端 ', readOnly: true },
        { path: 'f:/A/' },
        { path: '' },
        { path: 'D:\\设计稿', readOnly: 'yes' },
        null,
      ]),
    ).toEqual([{ path: 'F:\\a', note: '前端', readOnly: true }, { path: 'D:\\设计稿' }])
  })

  it('不是数组时是空列表；最多 FOLDERS_MAX 个', () => {
    expect(cleanFolders('x')).toEqual([])
    expect(cleanFolders(Array.from({ length: 20 }, (_, i) => ({ path: `/p${i}` })))).toHaveLength(FOLDERS_MAX)
  })
})

describe('cleanRoles', () => {
  it('只留频道里的成员，空职责不存', () => {
    expect(cleanRoles({ a: { duty: ' 写测试 ' }, b: { duty: '  ' }, c: { duty: '审查' } }, ['a', 'b'])).toEqual({
      a: { duty: '写测试' },
    })
  })
})

describe('workspaceText', () => {
  const folders = [
    { path: 'F:\\app', note: '桌面端' },
    { path: 'F:\\cloud' },
    { path: 'D:\\design', note: '切图', readOnly: true },
  ]

  it('第一个标主目录，只读的写明不要改，成员所在的文件夹标出来', () => {
    const text = workspaceText(folders, 'f:/cloud/', false)
    expect(text).toContain('- F:\\app（主目录）：桌面端')
    expect(text).toContain('- F:\\cloud（你在这里干活）')
    expect(text).toContain('- D:\\design（只读，不要改这里的任何文件）：切图')
  })

  it('英文；没有文件夹时是空字符串', () => {
    expect(workspaceText(folders, 'F:\\app', true)).toContain('- F:\\app (main folder; you work here): 桌面端')
    expect(workspaceText([], null, false)).toBe('')
  })
  it('精简模式只省略已经设置的单个可写目录，保留只读约束、用途和外部位置', () => {
    const path = 'F:/app'
    expect(workspaceText([{ path }], path, false, true)).toBe('')
    expect(workspaceText([{ path, readOnly: true }], path, false, true)).toContain('只读')
    expect(workspaceText([folders[0]], path, false, true)).toContain('桌面端')
    expect(workspaceText([{ path }], 'D:/other', false, true)).toContain(path)
  })
})

it('withMainFolder：已有的挪到最前并改成可改，没有的加进来，原来的主目录留着', () => {
  const list = [{ path: 'F:/app' }, { path: 'F:/api', note: '接口', readOnly: true }]
  expect(cleanFolders(withMainFolder(list, 'f:\\api\\'))).toEqual([
    { path: 'F:/api', note: '接口' },
    { path: 'F:/app' },
  ])
  expect(cleanFolders(withMainFolder(list, 'F:/new')).map(f => f.path)).toEqual(['F:/new', 'F:/app', 'F:/api'])
})

it('folderName 取最后一段，samePath 忽略结尾斜杠', () => {
  expect(folderName('F:\\Pixel-Starry-Sky-Desktop\\')).toBe('Pixel-Starry-Sky-Desktop')
  expect(folderName('/home/me/docs')).toBe('docs')
  expect(samePath('/a/b/', '/a/b')).toBe(true)
})
