import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { git, samePath, type ToolsHost } from './common'
import { Copies } from './copies'
import type { ToolsOpContext } from './ops'
import { checkoutBranch, checkoutInput, checkoutPr, copyInput, copyName, fetchRefspec, prOrigin } from './pr-checkout'
import type { ProjectTools } from './tools'

const PR = {
  number: 12,
  title: '导出支持 CSV',
  url: 'https://github.com/acme/web/pull/12',
  head: 'feat/csv',
  fork: false,
}

describe('检出 PR 的参数', () => {
  it('校验编号、地址、分支名；fork 的不看 head', () => {
    expect(checkoutInput(PR)).toEqual(PR)
    expect(checkoutInput({ ...PR, head: 'whatever', fork: true })).toMatchObject({ head: '', fork: true })
    expect(checkoutInput({ ...PR, title: undefined }).title).toBe('')
    expect(() => checkoutInput({ ...PR, number: 13 })).toThrow('PR 地址')
    expect(() => checkoutInput({ ...PR, number: 1.5 })).toThrow()
    expect(() => checkoutInput({ ...PR, url: 'https://example.com/acme/web/pull/12' })).toThrow('PR 地址')
    for (const head of ['-x', 'a:b', 'a b', 'a..b', 'a/', 'x.lock', 'a~1', 'a^', 'a\\b', 'a@{1}'])
      expect(() => checkoutInput({ ...PR, head }), head).toThrow('分支名')
    expect(() => checkoutInput(null)).toThrow()
  })
  it('同仓库的用同名分支，fork 的用 pr-<号>', () => {
    expect(checkoutBranch(checkoutInput(PR))).toBe('feat/csv')
    expect(checkoutBranch(checkoutInput({ ...PR, fork: true }))).toBe('pr-12')
  })
  it('refspec：同仓库的更新远端跟踪分支，fork 的只快进 pr-<号>', () => {
    expect(fetchRefspec(checkoutInput(PR))).toBe('+refs/heads/feat/csv:refs/remotes/origin/feat/csv')
    expect(fetchRefspec(checkoutInput({ ...PR, fork: true }))).toBe('refs/pull/12/head:refs/heads/pr-12')
  })
  it('建副本：本地没有分支从 origin/<head> 新建，有就用已有的；fork 的记上 fork', () => {
    const pr = checkoutInput(PR)
    expect(copyInput(pr, false, true)).toEqual({ branch: 'feat/csv', existingBranch: false, base: 'origin/feat/csv' })
    expect(copyInput(pr, true, true)).toEqual({ branch: 'feat/csv', existingBranch: true, base: 'origin/feat/csv' })
    expect(copyInput(pr, true, false)).toEqual({ branch: 'feat/csv', existingBranch: true, base: 'feat/csv' })
    expect(copyInput(checkoutInput({ ...PR, fork: true }), false, true)).toEqual({
      branch: 'pr-12',
      existingBranch: true,
      base: 'pr-12',
      fork: true,
    })
  })
  it('副本名重名时加序号', () => {
    expect([0, 1, 2].map(i => copyName(7, i))).toEqual(['pr-7', 'pr-7-2', 'pr-7-3'])
  })
})

describe('检出 PR 为副本开会话（真 git）', () => {
  let root: string, upstream: string, project: string
  let sessions: { id: string; cwd: string; archived?: boolean; updatedAt?: number }[]
  let paths: Record<string, string>
  let c: ToolsOpContext
  beforeEach(async () => {
    const scratch = resolve('../../scratch')
    await mkdir(scratch, { recursive: true })
    root = await mkdtemp(join(scratch, 'pr-checkout-'))
    upstream = join(root, 'upstream')
    project = join(root, 'project')
    await mkdir(upstream)
    const g = (cwd: string, args: string[]) => git(cwd, args)
    await g(upstream, ['init', '-b', 'main'])
    await g(upstream, ['config', 'user.email', 'pr@example.invalid'])
    await g(upstream, ['config', 'user.name', 'PR test'])
    await writeFile(join(upstream, 'a.txt'), 'base')
    await g(upstream, ['add', '.'])
    await g(upstream, ['commit', '-m', 'base'])
    await g(upstream, ['switch', '-c', 'feat/csv'])
    await writeFile(join(upstream, 'a.txt'), 'csv')
    await g(upstream, ['commit', '-am', 'csv'])
    // fork 来的 PR：上游只有 refs/pull/<号>/head
    await g(upstream, ['switch', '-c', 'fork-work', 'main'])
    await writeFile(join(upstream, 'a.txt'), 'fork')
    await g(upstream, ['commit', '-am', 'fork'])
    await g(upstream, ['update-ref', 'refs/pull/7/head', 'HEAD'])
    await g(upstream, ['switch', 'main'])
    await g(upstream, ['branch', '-D', 'fork-work'])
    await git(root, ['clone', '--quiet', upstream, project])
    sessions = []
    paths = { p: project }
    const host: ToolsHost = {
      resolve(ref) {
        const path = paths[ref.projectId ?? '']
        if (!path) throw new Error('unknown')
        return { projectId: ref.projectId!, name: 'test', path }
      },
      plans: () => [],
      sessions: path => sessions.filter(s => samePath(s.cwd, path)).map(s => ({ ...s, title: '', state: 'idle' })),
      create: (projectId, cwd) => {
        const record = { id: `s${sessions.length + 1}`, projectId, cwd }
        sessions.push(record)
        return record as ReturnType<ToolsHost['create']>
      },
      withStopped: async (_path, action) => action(),
    }
    const copies = new Copies(
      join(root, 'tools'),
      host,
      () => {},
      async () => {},
    )
    await copies.init()
    c = { host, tools: { copies } as unknown as ProjectTools }
  })
  afterEach(async () => {
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 })
  })

  it('读 origin；没有 origin 算没有，git 读失败报原话（不当成没有 origin）', async () => {
    expect(await prOrigin(c, 'p')).toBe(upstream)
    paths.q = join(root, 'missing')
    await expect(prOrigin(c, 'q')).rejects.toThrow('读取 origin 失败')
    await git(project, ['remote', 'remove', 'origin'])
    expect(await prOrigin(c, 'p')).toBeNull()
  })

  it('本地已有同名分支、落后于 PR：先快进再建副本', async () => {
    await git(project, ['branch', 'feat/csv', 'main'])
    const result = await checkoutPr(c, 'p', PR)
    expect(result.mismatch).toBeUndefined()
    expect(await readFile(join(c.tools.copies.get(result.copyId!).path, 'a.txt'), 'utf8')).toBe('csv')
  }, 60_000)

  it('本地已有的分支有 PR 里没有的提交、fork 的 PR 被强推过：照用本地的，标 mismatch', async () => {
    await git(project, ['config', 'user.email', 'pr@example.invalid'])
    await git(project, ['config', 'user.name', 'PR test'])
    await git(project, ['switch', '-c', 'feat/csv', 'main'])
    await writeFile(join(project, 'a.txt'), 'mine')
    await git(project, ['commit', '-am', 'mine'])
    await git(project, ['switch', 'main'])
    const same = await checkoutPr(c, 'p', PR)
    expect(same.mismatch).toBe(true)
    expect(await readFile(join(c.tools.copies.get(same.copyId!).path, 'a.txt'), 'utf8')).toBe('mine')
    // 本地 pr-7 不是 PR 最新提交的祖先（PR 被强推过）：拉取被拒，副本用本地的
    await git(project, ['branch', 'pr-7', 'origin/feat/csv'])
    const fork = await checkoutPr(c, 'p', { ...PR, number: 7, url: 'https://github.com/acme/web/pull/7', fork: true })
    expect(fork.mismatch).toBe(true)
    expect(await readFile(join(c.tools.copies.get(fork.copyId!).path, 'a.txt'), 'utf8')).toBe('csv')
  }, 60_000)

  it('副本里的会话都归档了：开新会话；有几个时用最近用过的', async () => {
    const first = await checkoutPr(c, 'p', PR)
    sessions[0].archived = true
    expect(await checkoutPr(c, 'p', PR)).toEqual({ sessionId: 's2', copyId: first.copyId, existing: false })
    sessions.push({ id: 's3', cwd: sessions[1].cwd, updatedAt: 5 })
    sessions[1].updatedAt = 9
    expect(await checkoutPr(c, 'p', PR)).toMatchObject({ sessionId: 's2', existing: true })
    sessions[1].updatedAt = 1
    expect(await checkoutPr(c, 'p', PR)).toMatchObject({ sessionId: 's3', existing: true })
  }, 60_000)

  it('同仓库的 PR：建同名分支的副本、设上游、开会话；再点一次打开同一个会话', async () => {
    const first = await checkoutPr(c, 'p', PR)
    expect(first).toMatchObject({ sessionId: 's1', existing: false })
    const copy = c.tools.copies.get(first.copyId!)
    expect(copy).toMatchObject({ name: 'pr-12', branch: 'feat/csv' })
    expect(copy.fork).toBeUndefined()
    expect(await readFile(join(copy.path, 'a.txt'), 'utf8')).toBe('csv')
    expect(await git(copy.path, ['rev-parse', '--abbrev-ref', '@{upstream}'])).toBe('origin/feat/csv')
    expect(sessions[0].cwd).toBe(copy.path)
    const again = await checkoutPr(c, 'p', PR)
    expect(again).toEqual({ sessionId: 's1', copyId: first.copyId, existing: true })
  }, 60_000)

  it('fork 的 PR：拉到 pr-<号>，副本记上 fork', async () => {
    const result = await checkoutPr(c, 'p', {
      ...PR,
      number: 7,
      url: 'https://github.com/acme/web/pull/7',
      fork: true,
    })
    const copy = c.tools.copies.get(result.copyId!)
    expect(copy).toMatchObject({ name: 'pr-7', branch: 'pr-7', fork: true })
    expect(await readFile(join(copy.path, 'a.txt'), 'utf8')).toBe('fork')
  }, 60_000)

  it('分支就在项目主目录上：主目录开新会话，不建副本', async () => {
    await git(project, ['switch', 'feat/csv'])
    const result = await checkoutPr(c, 'p', PR)
    expect(result).toEqual({ sessionId: 's1', copyId: null, existing: false })
    expect(sessions[0].cwd).toBe(project)
    expect(c.tools.copies.store.data.copies).toEqual([])
  }, 60_000)

  it('拉不到 PR 的分支、本地也没有：报错，不建副本', async () => {
    await expect(checkoutPr(c, 'p', { ...PR, head: 'gone' })).rejects.toThrow('拉取 PR #12 失败')
    expect(c.tools.copies.store.data.copies).toEqual([])
  }, 60_000)
})
