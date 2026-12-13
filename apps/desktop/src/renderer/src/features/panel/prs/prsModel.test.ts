import { describe, expect, it } from 'vitest'
import { allMessages } from '../../../../../shared/i18n/translate'
import type { PrListItem } from '../../../../../shared/types/prs'
import { blockedView, checkoutInputOf, existingSessions, hasSteps, PR_FILTERS, prBranch, samePath } from './prsModel'

const pr = (over: Partial<PrListItem> = {}): PrListItem => ({
  repo: 'acme/web',
  number: 12,
  url: 'https://github.com/acme/web/pull/12',
  title: '导出支持 CSV',
  state: 'open',
  ci: 'pass',
  ciFailed: 0,
  conflict: false,
  additions: 1,
  deletions: 0,
  head: 'feat/csv',
  base: 'main',
  closedAt: null,
  author: 'octo',
  updatedAt: null,
  reviewDecision: null,
  fork: false,
  ...over,
})

const ws = (path: string, branch: string | null, copyId: string | null = 'c1', error: string | null = null) => ({
  projectId: 'p',
  name: 'x',
  path,
  copyId,
  branch,
  error,
})

describe('PR 页的状态提示', () => {
  it('列不出来的几种都有标题和说明，没装 gh 的带「怎么装」', () => {
    for (const status of ['no-origin', 'not-github', 'gh-missing', 'signed-out'] as const) {
      const view = blockedView(status)!
      expect(allMessages).toHaveProperty([view.title])
      expect(allMessages).toHaveProperty([view.hint])
    }
    expect(blockedView('gh-missing')!.install).toBe(true)
    expect(blockedView('signed-out')!.install).toBeUndefined()
    expect(blockedView('ok')).toBeNull()
    expect(blockedView('error')).toBeNull()
  })
  it('筛选的文案都在词典里', () => {
    for (const f of PR_FILTERS) {
      expect(allMessages).toHaveProperty([f.label])
      expect(allMessages).toHaveProperty([f.empty])
    }
  })
})

describe('检出的分支', () => {
  it('同仓库的用 head，fork 的用 pr-<号>', () => {
    expect(prBranch(pr())).toBe('feat/csv')
    expect(prBranch(pr({ fork: true }))).toBe('pr-12')
    expect(checkoutInputOf(pr({ fork: true }))).toEqual({
      number: 12,
      title: '导出支持 CSV',
      url: 'https://github.com/acme/web/pull/12',
      head: 'feat/csv',
      fork: true,
    })
  })
})

describe('已经有会话的 PR', () => {
  it('副本在 PR 分支上、里面有没归档的会话：取最近的那个', () => {
    const map = existingSessions(
      [pr(), pr({ number: 13, url: 'https://github.com/acme/web/pull/13', head: 'other' })],
      [ws('D:\\w\\pr-12', 'feat/csv'), ws('D:\\w\\other', 'other')],
      [
        { id: 'old', cwd: 'd:/w/pr-12/', archived: false, updatedAt: 1 },
        { id: 'new', cwd: 'D:\\w\\pr-12', archived: false, updatedAt: 5 },
        { id: 'gone', cwd: 'D:\\w\\pr-12', archived: true, updatedAt: 9 },
      ],
    )
    expect([...map]).toEqual([['https://github.com/acme/web/pull/12', 'new']])
  })
  it('项目主目录、出错的副本、只有归档会话的都不算；fork 的按 pr-<号> 找', () => {
    const sessions = [{ id: 's', cwd: '/repo', archived: false, updatedAt: 1 }]
    expect(existingSessions([pr()], [ws('/repo', 'feat/csv', null)], sessions).size).toBe(0)
    expect(existingSessions([pr()], [ws('/repo', 'feat/csv', 'c', '工作树不存在')], sessions).size).toBe(0)
    expect(existingSessions([pr()], [ws('/repo', 'feat/csv')], [{ ...sessions[0], archived: true }]).size).toBe(0)
    expect(existingSessions([pr({ fork: true })], [ws('/repo', 'pr-12')], sessions).get(pr().url)).toBe('s')
  })
  it('路径比较：Windows 不分大小写、斜杠和结尾斜杠不管；其它系统分大小写', () => {
    expect(samePath('C:\\A\\b\\', 'c:/a/B')).toBe(true)
    expect(samePath('/home/A', '/home/a')).toBe(false)
    expect(samePath('/home/a/', '/home/a')).toBe(true)
  })
})

describe('能看步骤的检查', () => {
  it('只认 GitHub Actions 的运行地址', () => {
    expect(hasSteps('https://github.com/acme/web/actions/runs/1/job/2')).toBe(true)
    expect(hasSteps('https://github.com/acme/web/runs/1')).toBe(false)
    expect(hasSteps('https://ci.example.com/x')).toBe(false)
    expect(hasSteps('')).toBe(false)
  })
})
