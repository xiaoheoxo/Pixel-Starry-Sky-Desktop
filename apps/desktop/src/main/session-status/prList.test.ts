import { describe, expect, it } from 'vitest'
import type { GhResult, GhRunner } from './gh'
import {
  GH_PR_LIST_FIELDS,
  isPrFilter,
  listPrs,
  mapPrListItem,
  parsePrList,
  parseRunJobs,
  parseRunUrl,
  prListArgs,
  runState,
  runSteps,
} from './prList'

const ok = (stdout = ''): GhResult => ({ code: 0, stdout, stderr: '', missing: false, timedOut: false })
const failed = (stderr: string): GhResult => ({ code: 1, stdout: '', stderr, missing: false, timedOut: false })
const fake = (result: GhResult): GhRunner & { calls: string[][] } => {
  const calls: string[][] = []
  const run = (async (args: string[]) => {
    calls.push(args)
    return result
  }) as GhRunner & { calls: string[][] }
  run.calls = calls
  return run
}

const RAW = {
  number: 12,
  title: '导出支持 CSV',
  url: 'https://github.com/acme/web/pull/12',
  state: 'OPEN',
  isDraft: false,
  mergeable: 'CONFLICTING',
  additions: 30,
  deletions: 4,
  headRefName: 'feat/csv',
  baseRefName: 'main',
  statusCheckRollup: [{ name: 'test', status: 'COMPLETED', conclusion: 'FAILURE', detailsUrl: 'https://x/1' }],
  author: { login: 'octo', is_bot: false },
  updatedAt: '2026-12-12T08:00:00Z',
  reviewDecision: 'CHANGES_REQUESTED',
  isCrossRepository: true,
}

describe('PR 列表的参数', () => {
  it('只列开着的、最多 50 个；我的按作者，等我审按 review-requested 搜', () => {
    expect(prListArgs('acme/web', 'all')).toEqual([
      'pr',
      'list',
      '--repo',
      'acme/web',
      '--state',
      'open',
      '--limit',
      '50',
      '--json',
      GH_PR_LIST_FIELDS,
    ])
    expect(prListArgs('acme/web', 'mine')).toContain('@me')
    expect(prListArgs('acme/web', 'mine').join(' ')).toContain('--author @me')
    expect(prListArgs('acme/web', 'review').join(' ')).toContain('--search review-requested:@me')
    expect(GH_PR_LIST_FIELDS).toMatch(/author,updatedAt,reviewDecision,isCrossRepository$/)
  })
  it('筛选只认三种', () => {
    expect(['mine', 'review', 'all'].every(isPrFilter)).toBe(true)
    expect(isPrFilter('closed')).toBe(false)
    expect(isPrFilter(undefined)).toBe(false)
  })
})

describe('PR 列表的解析', () => {
  it('带上作者、更新时间、审查结论、fork', () => {
    const pr = mapPrListItem(RAW, 'acme/web')!
    expect(pr).toMatchObject({
      repo: 'acme/web',
      number: 12,
      head: 'feat/csv',
      base: 'main',
      ci: 'fail',
      conflict: true,
      author: 'octo',
      updatedAt: '2026-12-12T08:00:00Z',
      reviewDecision: 'changes',
      fork: true,
    })
    expect(pr.checks).toEqual([{ name: 'test', state: 'fail', url: 'https://x/1' }])
  })
  it('缺字段时给空值；审查结论不认识的为 null', () => {
    const pr = mapPrListItem(
      { number: 3, url: 'https://github.com/acme/web/pull/3', reviewDecision: '', updatedAt: 'nope' },
      'acme/web',
    )!
    expect(pr).toMatchObject({ author: '', updatedAt: null, reviewDecision: null, fork: false })
    expect(mapPrListItem({ number: 3 }, 'acme/web')).toBeNull()
    expect(mapPrListItem({ ...RAW, reviewDecision: 'approved' }, 'acme/web')!.reviewDecision).toBe('approved')
    expect(mapPrListItem({ ...RAW, reviewDecision: 'REVIEW_REQUIRED' }, 'acme/web')!.reviewDecision).toBe('required')
  })
  it('按更新时间新的在前，坏的项跳过', () => {
    const list = [
      { ...RAW, number: 1, url: 'https://github.com/acme/web/pull/1', updatedAt: '2026-12-01T00:00:00Z' },
      { title: 'no number' },
      { ...RAW, number: 2, url: 'https://github.com/acme/web/pull/2', updatedAt: '2026-12-10T00:00:00Z' },
    ]
    const r = parsePrList(ok(JSON.stringify(list)), 'acme/web')
    expect(r.status).toBe('ok')
    expect(r.prs.map(p => p.number)).toEqual([2, 1])
  })
  it('没装 gh、没登录、其它失败分开', () => {
    expect(parsePrList({ code: null, stdout: '', stderr: '', missing: true, timedOut: false }, 'a/b').status).toBe(
      'gh-missing',
    )
    expect(parsePrList(failed('To get started with GitHub CLI, please run:  gh auth login'), 'a/b').status).toBe(
      'signed-out',
    )
    const other = parsePrList(failed('GraphQL: Could not resolve to a Repository'), 'a/b')
    expect(other).toMatchObject({ status: 'error', repo: 'a/b', prs: [] })
    expect(other.message).toContain('Could not resolve')
    expect(parsePrList(ok('not json'), 'a/b').status).toBe('error')
    expect(parsePrList(ok('{}'), 'a/b').status).toBe('error')
  })
})

describe('按 origin 列 PR', () => {
  it('没有 origin、不是 GitHub 时不跑 gh', async () => {
    const gh = fake(ok('[]'))
    expect(await listPrs(gh, null, 'all')).toEqual({ status: 'no-origin', repo: null, prs: [] })
    expect(await listPrs(gh, 'https://gitlab.com/acme/web.git', 'all')).toEqual({
      status: 'not-github',
      repo: null,
      prs: [],
    })
    expect(gh.calls).toEqual([])
  })
  it('ssh 写法的 origin 也认，用 owner/repo 跑', async () => {
    const gh = fake(ok(JSON.stringify([RAW])))
    const r = await listPrs(gh, 'git@github.com:acme/web.git', 'review')
    expect(r).toMatchObject({ status: 'ok', repo: 'acme/web' })
    expect(r.prs).toHaveLength(1)
    expect(gh.calls[0].slice(0, 4)).toEqual(['pr', 'list', '--repo', 'acme/web'])
  })
})

describe('GitHub Actions 的步骤', () => {
  it('从检查地址认出仓库、运行和 job', () => {
    expect(parseRunUrl('https://github.com/acme/web/actions/runs/123/job/456')).toEqual({
      repo: 'acme/web',
      run: '123',
      job: '456',
    })
    expect(parseRunUrl('https://github.com/acme/web/actions/runs/123?check_suite_focus=true')).toEqual({
      repo: 'acme/web',
      run: '123',
      job: null,
    })
    expect(parseRunUrl('https://github.com/acme/web/pull/12')).toBeNull()
    expect(parseRunUrl('https://ci.example.com/acme/web/actions/runs/1')).toBeNull()
    expect(parseRunUrl('https://github.com/acme/../actions/runs/1')).toBeNull()
  })
  it('状态：没跑完算进行中，失败 / 取消 / 超时算没过，跳过单独算', () => {
    expect(runState('in_progress', '')).toBe('pending')
    expect(runState('queued', null)).toBe('pending')
    expect(runState('completed', 'success')).toBe('pass')
    expect(runState('COMPLETED', 'FAILURE')).toBe('fail')
    expect(runState('completed', 'cancelled')).toBe('fail')
    expect(runState('completed', 'timed_out')).toBe('fail')
    expect(runState('completed', 'skipped')).toBe('skipped')
    expect(runState('completed', 'neutral')).toBe('skipped')
  })
  const JOBS = JSON.stringify({
    jobs: [
      {
        databaseId: 456,
        name: 'test',
        status: 'completed',
        conclusion: 'failure',
        url: 'https://github.com/acme/web/actions/runs/123/job/456',
        steps: [
          { number: 1, name: 'Set up job', status: 'completed', conclusion: 'success' },
          { number: 4, name: 'Run pnpm test', status: 'completed', conclusion: 'failure' },
          { number: 5, name: 'Post', status: 'completed', conclusion: 'skipped' },
          { name: 'no number' },
        ],
      },
      { databaseId: 457, name: 'lint', status: 'completed', conclusion: 'success', url: '', steps: [] },
    ],
  })
  it('地址带 job id 时只留那个 job；步骤链接指到那一步的日志', () => {
    const jobs = parseRunJobs(JOBS, { repo: 'acme/web', run: '123', job: '456' })
    expect(jobs).toHaveLength(1)
    expect(jobs[0]).toMatchObject({ name: 'test', state: 'fail' })
    expect(jobs[0].steps).toEqual([
      {
        number: 1,
        name: 'Set up job',
        state: 'pass',
        url: 'https://github.com/acme/web/actions/runs/123/job/456#step:1:1',
      },
      {
        number: 4,
        name: 'Run pnpm test',
        state: 'fail',
        url: 'https://github.com/acme/web/actions/runs/123/job/456#step:4:1',
      },
      {
        number: 5,
        name: 'Post',
        state: 'skipped',
        url: 'https://github.com/acme/web/actions/runs/123/job/456#step:5:1',
      },
    ])
  })
  it('只有运行 id 时列全部 job，没过的在前；job 没给网址时自己拼', () => {
    const jobs = parseRunJobs(JOBS, { repo: 'acme/web', run: '123', job: null })
    expect(jobs.map(j => j.name)).toEqual(['test', 'lint'])
    expect(jobs[1].url).toBe('https://github.com/acme/web/actions/runs/123/job/457')
    expect(parseRunJobs('oops', { repo: 'a/b', run: '1', job: null })).toEqual([])
    expect(parseRunJobs('{"jobs":3}', { repo: 'a/b', run: '1', job: null })).toEqual([])
  })
  it('跑 gh run view；地址不对、gh 失败时报给用户看的话', async () => {
    const gh = fake(ok(JOBS))
    const jobs = await runSteps(gh, 'https://github.com/acme/web/actions/runs/123/job/456')
    expect(jobs).toHaveLength(1)
    expect(gh.calls).toEqual([['run', 'view', '123', '--repo', 'acme/web', '--json', 'jobs']])
    await expect(runSteps(gh, 'https://example.com')).rejects.toThrow('GitHub Actions')
    await expect(runSteps(gh, 42)).rejects.toThrow('GitHub Actions')
    await expect(runSteps(fake(failed('not logged in')), 'https://github.com/acme/web/actions/runs/1')).rejects.toThrow(
      'gh auth login',
    )
  })
})
