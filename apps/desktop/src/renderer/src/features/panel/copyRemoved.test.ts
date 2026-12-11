import { describe, expect, it } from 'vitest'
import { copyRemovedText, defaultDeleteBranch } from './copyRemoved'

describe('删除副本后的提示', () => {
  it('报省了多少', () => {
    expect(copyRemovedText({ freedBytes: 1.3 * 1024 ** 3, branch: null }, 'feat/x')).toBe('副本已删除，省出 1.30 GB')
  })

  it('分支删了、没删掉', () => {
    expect(copyRemovedText({ freedBytes: 2048, branch: 'deleted' }, 'feat/x')).toBe(
      '副本已删除，省出 2.00 KB；分支 feat/x 已删',
    )
    expect(copyRemovedText({ freedBytes: 0, branch: 'failed' }, 'feat/x')).toBe(
      '副本已删除；分支 feat/x git 没让删（可能还有没合并的提交，或别处正在用），留着了',
    )
  })

  it('旧版远端没有返回值', () => {
    expect(copyRemovedText(undefined, 'feat/x')).toBe('副本已删除')
  })
})

describe('删除副本时默认勾不勾删分支', () => {
  it('提交过而且合并了才勾', () => {
    expect(defaultDeleteBranch({ merged: true, ahead: 2 })).toBe(true)
  })
  it('没提交过（可能是用户原来就有的分支）、没合并、旧版远端都不勾', () => {
    expect(defaultDeleteBranch({ merged: true, ahead: 0 })).toBe(false)
    expect(defaultDeleteBranch({ merged: false, ahead: 3 })).toBe(false)
    expect(defaultDeleteBranch({ ahead: 3 })).toBe(false)
  })
})
