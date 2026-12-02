import { describe, expect, it } from 'vitest'
import type { ProjectRecord } from '@pixelsky/protocol'
import {
  addedSummary,
  defaultImportPicked,
  defaultPicked,
  importRows,
  mergeImportCandidates,
  selectedImportPaths,
} from './projectImportModel'

const project = (name: string): ProjectRecord => ({ id: name, name, path: `D:/${name}`, addedAt: 1 })

describe('addedSummary', () => {
  it('只加了一个新项目：不提示', () => {
    expect(addedSummary({ added: [project('a')], existing: [], failed: [] })).toBeNull()
    expect(addedSummary({ added: [], existing: [], failed: [] })).toBeNull()
  })
  it('加了几个、几个已在、几个加不上', () => {
    expect(
      addedSummary({
        added: [project('a'), project('b'), project('c')],
        existing: [project('d')],
        failed: [{ path: 'D:/x/', error: '目录不存在' }],
      }),
    ).toBe('已添加 3 个项目，1 个已在列表里，1 个加不上：x')
  })
  it('加不上的只写文件夹名（Windows 路径也一样）', () => {
    const failed = [{ path: 'D:\\work\\missing\\', error: '' }]
    expect(addedSummary({ added: [], existing: [], failed })).toBe('1 个加不上：missing')
  })
  it('只选了一个已经在列表里的：写名字', () => {
    expect(addedSummary({ added: [], existing: [project('a')], failed: [] })).toBe('「a」已在列表里')
  })
  it('加不上的超过 3 个只列 3 个名字', () => {
    const failed = ['a', 'b', 'c', 'd'].map(n => ({ path: `/x/${n}`, error: '' }))
    expect(addedSummary({ added: [], existing: [], failed })).toBe('4 个加不上：a、b、c、…')
  })
})

describe('defaultPicked', () => {
  it('只勾像项目、还没加的', () => {
    expect(
      defaultPicked([
        { path: 'a', project: true, added: false },
        { path: 'b', project: false, added: false },
        { path: 'c', project: true, added: true },
      ]),
    ).toEqual(['a'])
  })

  it('all：不像项目的也勾上，已添加的不勾', () => {
    expect(
      defaultPicked(
        [
          { path: 'a', project: false, added: false },
          { path: 'b', project: false, added: true },
        ],
        true,
      ),
    ).toEqual(['a'])
  })
})

describe('importRows', () => {
  const self = { name: 'p', path: '/p', project: false, added: false }
  const sub = { name: 'a', path: '/p/a', project: true, added: false }
  it('有子文件夹列子文件夹，没有就列文件夹本身', () => {
    expect(importRows({ parent: '/p', self, candidates: [sub], truncated: false })).toEqual([sub])
    expect(importRows({ parent: '/p', self, candidates: [], truncated: false })).toEqual([self])
  })
})

describe('defaultImportPicked & selectedImportPaths', () => {
  it('没有子文件夹时：即使没有 .git 也默认勾选所选文件夹本身', () => {
    const self = { name: 'plain', path: '/plain', project: false, added: false }
    expect(defaultImportPicked({ parent: '/plain', self, candidates: [], truncated: false })).toEqual(['/plain'])
  })

  it('有子文件夹时：默认只勾像项目的子文件夹；若子文件夹都不像项目但本身像项目，默认勾本身', () => {
    const self = { name: 'app', path: '/app', project: true, added: false }
    const subPlain = { name: 'src', path: '/app/src', project: false, added: false }
    const subProj = { name: 'sub', path: '/app/sub', project: true, added: false }
    expect(defaultImportPicked({ parent: '/app', self, candidates: [subPlain], truncated: false })).toEqual(['/app'])
    expect(defaultImportPicked({ parent: '/app', self, candidates: [subPlain, subProj], truncated: false })).toEqual([
      '/app/sub',
    ])
  })

  it('selectedImportPaths：有子文件夹时也可把所选文件夹本身一并提交，且忽略已添加的', () => {
    const data = {
      parent: '/p',
      self: { name: 'p', path: '/p', project: false, added: false },
      candidates: [
        { name: 'a', path: '/p/a', project: false, added: false },
        { name: 'b', path: '/p/b', project: true, added: true },
      ],
      truncated: false,
    }
    expect(selectedImportPaths(data, new Set(['/p', '/p/a', '/p/b']))).toEqual(['/p', '/p/a'])
  })
})

it('merges repeated candidates while preserving order and refreshing availability', () => {
  const row = (path: string) => ({ path, name: path, sources: ['Folders'], project: false, added: false })
  const result = mergeImportCandidates(
    [row('/a'), row('/b')],
    [{ ...row('/a'), sources: ['Z Code'], project: true, added: true }, row('/c')],
  )
  expect(result.map(c => c.path)).toEqual(['/a', '/b', '/c'])
  expect(result[0]).toMatchObject({ sources: ['Folders', 'Z Code'], project: true, added: true })
})
