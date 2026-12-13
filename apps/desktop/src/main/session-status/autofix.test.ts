import { describe, expect, it } from 'vitest'
import {
  isAutofixMessage,
  prChecksRequest,
  prChecksRequestUrl,
  type SessionPr,
} from '../../shared/types/session-status'
import {
  AUTOFIX_MAX_ROUNDS,
  AutofixRunner,
  EMPTY_AUTOFIX,
  applyPatch,
  parsePatch,
  planAutofix,
  readAutofix,
  type AutofixAction,
  type AutofixData,
  type AutofixRecords,
  type AutofixSighting,
} from './autofix'
import type { GhResult } from './gh'
import { mapGhPr } from './github'
import { SessionStatusService } from './service'

const URL = 'https://github.com/o/r/pull/7'
const A = 'a'.repeat(40)
const B = 'b'.repeat(40)

const pr = (ci: SessionPr['ci'], head = A, extra: Partial<SessionPr> = {}): SessionPr => ({
  repo: 'o/r',
  number: 7,
  url: URL,
  title: 'Fix',
  state: 'open',
  ci,
  ciFailed: ci === 'fail' ? 1 : 0,
  conflict: false,
  additions: 1,
  deletions: 0,
  head: 'feat',
  base: 'main',
  headOid: head,
  closedAt: null,
  checks: ci === 'fail' ? [{ name: 'test', state: 'fail', url: 'https://github.com/o/r/actions/runs/1' }] : [],
  ...extra,
})

const seen = (p: SessionPr, o: Partial<AutofixSighting> = {}): AutofixSighting => ({
  sessionId: 's1',
  pr: p,
  linked: true,
  updatedAt: 1,
  blocked: false,
  ...o,
})

let ids = 0
const newId = (): string => `m${++ids}`
const on: AutofixData = { ...EMPTY_AUTOFIX, enabled: true }

/** 依次喂几轮，返回最后的记录和每轮做的事 */
function run(data: AutofixData, ...rounds: AutofixSighting[][]): { data: AutofixData; actions: AutofixAction[][] } {
  const actions: AutofixAction[][] = []
  let now = 1_000
  for (const sightings of rounds) {
    const r = planAutofix(data, sightings, (now += 1_000), newId)
    data = r.data
    actions.push(r.actions)
  }
  return { data, actions }
}
const kinds = (actions: AutofixAction[][]): string[] => actions.map(a => a.map(x => x.kind).join(',') || '-')

describe('planAutofix', () => {
  it('检查从进行中 / 通过变成没过时发；一直没过不再发', () => {
    const r = run(on, [seen(pr('pending'))], [seen(pr('fail'))], [seen(pr('fail'))])
    expect(kinds(r.actions)).toEqual(['-', 'send', '-'])
    expect(r.actions[1][0]).toMatchObject({ kind: 'send', sessionId: 's1', head: A })
    expect(kinds(run(on, [seen(pr('pass'))], [seen(pr('fail'))]).actions)).toEqual(['-', 'send'])
  })

  it('同一个提交只发一次：重跑检查又没过不发；推了新提交又没过算新的一轮', () => {
    const r = run(on, [seen(pr('pending'))], [seen(pr('fail'))], [seen(pr('pending'))], [seen(pr('fail'))])
    expect(kinds(r.actions)).toEqual(['-', 'send', '-', '-'])
    const next = run(r.data, [seen(pr('pending', B))], [seen(pr('fail', B))])
    expect(kinds(next.actions)).toEqual(['-', 'send'])
    expect(next.data.prs[URL].sent).toEqual([A, B])
  })

  it('新提交第一次看到就已经没过（两轮之间检查就挂了）也发', () => {
    expect(kinds(run(on, [seen(pr('pass'))], [seen(pr('fail', B))]).actions)).toEqual(['-', 'send'])
  })

  it('第一次看到就没过只当起点：gh 刚登录、记录过期、轮询没轮到的老 PR 不会一下子发一串', () => {
    expect(kinds(run(on, [seen(pr('fail'))]).actions)).toEqual(['-'])
    // 没登录 gh 时查不到检查、什么也不记；登录后第一次看到已经没过了几周：不发，之后再变成没过才发
    const r = run(on, [seen(pr(null, A, { checks: undefined }))], [seen(pr('fail'))], [seen(pr('fail'))])
    expect(kinds(r.actions)).toEqual(['-', '-', '-'])
    expect(kinds(run(r.data, [seen(pr('pending', B))], [seen(pr('fail', B))]).actions)).toEqual(['-', 'send'])
  })

  it('只按分支找到的（别人的 PR 检出来看、同名分支的 fork PR）不发，也不吞掉建 PR 的对话那边的变化', () => {
    const branch = { linked: false }
    expect(kinds(run(on, [seen(pr('pending'), branch)], [seen(pr('fail'), branch)]).actions)).toEqual(['-', '-'])
    const r = run(on, [seen(pr('pending'))], [seen(pr('fail'), { ...branch, sessionId: 's2' })], [seen(pr('fail'))])
    expect(kinds(r.actions)).toEqual(['-', '-', 'send'])
    expect(r.actions[2][0]).toMatchObject({ sessionId: 's1' })
  })

  it(`同一个 PR 最多自动 ${AUTOFIX_MAX_ROUNDS} 轮，再没过只通知一次`, () => {
    const heads = ['1', '2', '3', '4', '5'].map(c => c.repeat(40))
    const rounds = heads.flatMap(h => [[seen(pr('pending', h))], [seen(pr('fail', h))]])
    const r = run(on, ...rounds)
    expect(kinds(r.actions).filter(k => k !== '-')).toEqual(['send', 'send', 'send', 'stop'])
    expect(r.actions.flat().find(a => a.kind === 'stop')).toMatchObject({ rounds: 3, sessionId: 's1' })
    expect(r.data.prs[URL]).toMatchObject({ stopped: true, sent: heads.slice(0, 3) })
  })

  it('开关关着不发，但记下看到的状态：打开时已经没过的不算「变成没过」', () => {
    const off = run(EMPTY_AUTOFIX, [seen(pr('pending'))], [seen(pr('fail'))])
    expect(kinds(off.actions)).toEqual(['-', '-'])
    const later = run({ ...off.data, enabled: true }, [seen(pr('fail'))])
    expect(kinds(later.actions)).toEqual(['-'])
  })

  it('这个 PR 单独关了不发', () => {
    const data = applyPatch(on, { url: URL, off: true }, 0)
    expect(kinds(run(data, [seen(pr('pending'))], [seen(pr('fail'))]).actions)).toEqual(['-', '-'])
    const back = applyPatch(data, { url: URL, off: false }, 0)
    expect(back.prs[URL.toLowerCase()].off).toBeUndefined()
  })

  it('已关闭、已合并、查不到检查的（公开接口回退、只知道链接）不发也不当作变化', () => {
    expect(kinds(run(on, [seen(pr('pending'))], [seen(pr('fail', A, { state: 'closed' }))]).actions)).toEqual([
      '-',
      '-',
    ])
    const rest = run(on, [seen(pr('fail'))], [seen(pr(null, A, { checks: undefined }))])
    expect(rest.data.prs[URL].seen).toEqual({ head: A, ci: 'fail' })
    expect(kinds(run(rest.data, [seen(pr('fail'))]).actions)).toEqual(['-'])
  })

  it('草稿 PR 也算开着', () => {
    const r = run(on, [seen(pr('pending', A, { state: 'draft' }))], [seen(pr('fail', A, { state: 'draft' }))])
    expect(kinds(r.actions)).toEqual(['-', 'send'])
  })

  it('已归档、文件夹没了、只读的对话不发；几个对话都记下了这个 PR 时发给发得了的里面最近的', () => {
    const blocked = run(on, [seen(pr('pending'))], [seen(pr('fail'), { blocked: true })])
    expect(kinds(blocked.actions)).toEqual(['-', '-'])
    const both = (s: Partial<AutofixSighting>[]) =>
      run(
        on,
        [seen(pr('pending'))],
        s.map(o => seen(pr('fail'), o)),
      ).actions[1][0]
    expect(
      both([
        { sessionId: 'new', linked: false, updatedAt: 9 },
        { sessionId: 'creator', updatedAt: 1 },
      ]),
    ).toMatchObject({ sessionId: 'creator' })
    expect(
      both([
        { sessionId: 'old', updatedAt: 1 },
        { sessionId: 'recent', updatedAt: 9 },
      ]),
    ).toMatchObject({ sessionId: 'recent' })
    expect(
      both([
        { sessionId: 'creator', blocked: true },
        { sessionId: 'other', linked: false },
      ]),
    ).toBeUndefined()
  })

  it('同一个 PR 在几个对话里出现，一轮只发一次', () => {
    const r = run(on, [seen(pr('pending'))], [seen(pr('fail')), seen(pr('fail'), { sessionId: 's2' })])
    expect(r.actions[1]).toHaveLength(1)
  })
})

/** 内存里的记录，和 AutofixStore 一样：update 拿到的总是最新的 */
function memoryRecords(initial: AutofixData = on): AutofixRecords {
  let data = initial
  return {
    get: () => data,
    update: fn => {
      data = fn(data)
    },
  }
}

function runner(o: { send?: (sessionId: string, text: string, id: string) => Promise<unknown> } = {}) {
  const records = memoryRecords()
  const sent: { sessionId: string; text: string; clientMessageId: string }[] = []
  let changed = 0
  const r = new AutofixRunner({
    records,
    send: async (sessionId, input) => {
      sent.push({ sessionId, ...input })
      return o.send ? o.send(sessionId, input.text, input.clientMessageId) : { status: 'queued' }
    },
    changed: () => changed++,
    now: () => 5_000,
    newId,
  })
  return { r, records, sent, changed: () => changed }
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0))

describe('AutofixRunner', () => {
  it('对话在跑：照常按用户消息发（引擎宿主排进队列），消息记成自动发的', async () => {
    // 假引擎：在跑时收下排队
    const queue: string[] = []
    const t = runner({
      send: async (_s, _text, id) => {
        queue.push(id)
        return { queueId: id, status: 'queued' }
      },
    })
    t.r.sighted([seen(pr('pending'))])
    t.r.sighted([seen(pr('fail'))])
    await flush()
    expect(t.sent).toHaveLength(1)
    expect(t.sent[0].text).toBe(prChecksRequest(pr('fail')))
    expect(queue).toEqual([t.sent[0].clientMessageId])
    const view = t.r.view()
    expect(view.sent[URL]).toEqual([A])
    expect(isAutofixMessage(view, t.sent[0].clientMessageId)).toBe(true)
    expect(isAutofixMessage(view, `${t.sent[0].clientMessageId}-retry-x`)).toBe(true)
    expect(isAutofixMessage(view, 'someone-else')).toBe(false)
  })

  it('没发出去：这一轮撤回，不算轮数，推一次状态；下一轮还是没过时重新发', async () => {
    let fail = true
    const t = runner({ send: async () => (fail ? Promise.reject(new Error('工作目录正在维护，请稍后重试')) : {}) })
    t.r.sighted([seen(pr('pending'))])
    t.r.sighted([seen(pr('fail'))])
    await flush()
    expect(t.sent).toHaveLength(1)
    expect(t.r.view()).toMatchObject({ sent: {}, messages: [] })
    expect(t.changed()).toBe(1)
    fail = false
    t.r.sighted([seen(pr('fail'))])
    await flush()
    expect(t.sent).toHaveLength(2)
    expect(t.r.view().sent[URL]).toEqual([A])
    t.r.sighted([seen(pr('fail'))])
    await flush()
    expect(t.sent).toHaveLength(2)
  })

  it('用户已经手动点过同一个提交的不再自动发；自动发的那条进队列不算手动', async () => {
    const t = runner()
    t.r.sighted([seen(pr('pending'))])
    // 手动点的那条进了队列（窗口、手机都是 prChecksRequest 拼的）
    t.r.queued([{ id: 'manual-1', text: prChecksRequest(pr('fail')) }], () => [pr('fail')])
    t.r.sighted([seen(pr('fail'))])
    await flush()
    expect(t.sent).toHaveLength(0)
    expect(t.records.get().prs[URL].manual).toEqual([A])
    // 推了新提交又没过：自动发；它进队列时不记成手动
    t.r.sighted([seen(pr('pending', B))])
    t.r.sighted([seen(pr('fail', B))])
    await flush()
    expect(t.sent).toHaveLength(1)
    t.r.queued([{ id: t.sent[0].clientMessageId, text: t.sent[0].text }], () => [pr('fail', B)])
    expect(t.records.get().prs[URL].manual).toEqual([A])
  })

  it('手动点的那条一直留在队列里（发失败了）：以后的提交不算点过；没发出去、不确定的不算', async () => {
    const t = runner()
    const text = prChecksRequest(pr('fail'))
    t.r.queued([{ id: 'manual-1', text, status: 'queued' }], () => [pr('fail')])
    // AI 推了 B；用户发别的消息时队列又推了一次，那条失败的还在
    t.r.queued([{ id: 'manual-1', text, status: 'failed' }], () => [pr('fail', B)])
    t.r.queued([{ id: 'manual-1', text, status: 'queued' }], () => [pr('fail', B)])
    t.r.queued([{ id: 'old', text, status: 'failed' }], () => [pr('fail', B)])
    t.r.queued([{ id: 'unsure', text, status: 'uncertain' }], () => [pr('fail', B)])
    expect(t.records.get().prs[URL].manual).toEqual([A])
    t.r.sighted([seen(pr('pending', B))])
    t.r.sighted([seen(pr('fail', B))])
    await flush()
    expect(t.sent).toHaveLength(1)
  })

  it('到了上限：记成已停（界面按通知设置提醒），不发', async () => {
    const t = runner()
    for (const c of ['1', '2', '3', '4']) {
      t.r.sighted([seen(pr('pending', c.repeat(40)))])
      t.r.sighted([seen(pr('fail', c.repeat(40)))])
    }
    await flush()
    expect(t.sent).toHaveLength(3)
    expect(t.r.view().stopped).toEqual([URL])
  })

  it('开关：整体开关和单个 PR；参数不对报错', () => {
    const t = runner()
    expect(t.r.set({ enabled: false }).enabled).toBe(false)
    expect(t.r.set({ url: URL, off: true }).off).toEqual([URL])
    expect(t.changed()).toBe(2)
    expect(() => t.r.set({ url: 'https://example.com/x', off: true })).toThrow('参数错误')
    expect(() => t.r.set({ enabled: 'yes' })).toThrow('参数错误')
    expect(() => parsePatch(null)).toThrow('参数错误')
  })
})

describe('记录文件和消息', () => {
  it('readAutofix 丢掉坏的记录，默认关', () => {
    expect(readAutofix(null)).toEqual(EMPTY_AUTOFIX)
    const data = readAutofix({
      enabled: true,
      prs: {
        x: { url: URL, seen: { head: A, ci: 'fail' }, sent: [A, 3], manual: [], off: true, at: 5 },
        y: { url: 'not a pr' },
        z: { url: 'https://github.com/o/r/pull/8', seen: { head: A, ci: 'weird' }, at: 'x' },
      },
      messages: ['m1', 4],
    })
    expect(data).toEqual({
      enabled: true,
      prs: {
        [URL]: { url: URL, seen: { head: A, ci: 'fail' }, sent: [A], manual: [], off: true, at: 5 },
        'https://github.com/o/r/pull/8': { url: 'https://github.com/o/r/pull/8', sent: [], manual: [], at: 0 },
      },
      messages: ['m1'],
    })
  })

  it('认得出手动点的「让 AI 修检查」', () => {
    expect(prChecksRequestUrl(prChecksRequest(pr('fail')))).toBe(URL)
    expect(prChecksRequestUrl('随便说点什么 ' + URL)).toBeNull()
  })

  it('gh 的 headRefOid 进 SessionPr.headOid', () => {
    const raw = { number: 7, url: URL, state: 'OPEN', headRefName: 'feat', headRefOid: A.toUpperCase() }
    expect(mapGhPr(raw)?.headOid).toBe(A)
    expect(mapGhPr({ ...raw, headRefOid: 'nope' })?.headOid).toBeUndefined()
  })
})

describe('SessionStatusService → 自动修', () => {
  const ok = (stdout: string): GhResult => ({ code: 0, stdout, stderr: '', missing: false, timedOut: false })
  const ghPr = (ci: 'IN_PROGRESS' | 'FAILURE', number = 7) => ({
    number,
    title: 'Fix',
    url: `https://github.com/o/r/pull/${number}`,
    state: 'OPEN',
    headRefName: 'feat',
    headRefOid: A,
    baseRefName: 'main',
    statusCheckRollup: [
      ci === 'FAILURE' ? { status: 'COMPLETED', conclusion: 'FAILURE', name: 't' } : { status: ci, name: 't' },
    ],
  })

  it('每轮查完交出这一轮看到的 PR：建 PR 时记下的算 linked，只读、文件夹没了的算 blocked；状态里带上开关', async () => {
    let ci: 'IN_PROGRESS' | 'FAILURE' = 'IN_PROGRESS'
    const got: AutofixSighting[][] = []
    let clock = 1_000_000
    const service = new SessionStatusService({
      sessions: () => [
        { id: 'creator', cwd: '/repo', archived: false, updatedAt: 1 },
        { id: 'readonly', cwd: '/gone', archived: false, copyRemoved: true },
      ],
      folderExists: async p => p === '/repo',
      git: async (cwd, args) =>
        cwd !== '/repo'
          ? null
          : ({
              'branch --show-current': 'feat',
              'remote get-url origin': 'git@github.com:o/r.git',
              'symbolic-ref --short refs/remotes/origin/HEAD': 'origin/main',
            }[args.join(' ')] ?? null),
      runGh: async args =>
        args[0] === 'auth' ? ok('') : ok(args[1] === 'view' ? JSON.stringify(ghPr(ci)) : JSON.stringify([ghPr(ci)])),
      fetchJson: async () => null,
      links: {
        get: id => (id === 'creator' || id === 'readonly' ? [URL] : []),
        mentioned: () => [],
        add: () => false,
        retain: () => undefined,
      },
      broadcast: () => undefined,
      now: () => (clock += 60_000),
      checked: s => got.push(s),
      autofix: () => ({ enabled: true, off: [], sent: {}, stopped: [], messages: [] }),
    })
    await service.refreshFolders()
    await service.refreshPrs()
    expect(got[0].map(s => [s.sessionId, s.linked, s.blocked, s.pr.headOid])).toEqual([
      ['creator', true, false, A],
      ['readonly', true, true, A],
    ])
    expect(service.state().autofix?.enabled).toBe(true)
    // 接上真正的判断：进行中 → 没过，发给建 PR、发得了的那个
    const records = memoryRecords()
    const sends: string[] = []
    const r = new AutofixRunner({
      records,
      send: async id => sends.push(id),
      changed: () => undefined,
      now: () => 1,
      newId,
    })
    r.sighted(got[0])
    ci = 'FAILURE'
    await service.refreshPrs(undefined, true)
    r.sighted(got[1])
    await flush()
    expect(sends).toEqual(['creator'])
  })

  it('等 gh 的时候对话被归档了：按最新的对话列表算发不了（engine:send 会把它取消归档）', async () => {
    const list = [{ id: 's1', cwd: '/repo', archived: false, updatedAt: 1 }]
    const got: AutofixSighting[][] = []
    const service = new SessionStatusService({
      sessions: () => list,
      folderExists: async () => true,
      git: async () => null,
      runGh: async args => {
        if (args[0] === 'auth') return ok('')
        list[0] = { ...list[0], archived: true }
        return ok(JSON.stringify(ghPr('FAILURE')))
      },
      fetchJson: async () => null,
      links: { get: () => [URL], mentioned: () => [], add: () => false, retain: () => undefined },
      broadcast: () => undefined,
      now: () => 1_000_000,
      checked: s => got.push(s),
    })
    await service.refreshPrs()
    expect(got[0].map(s => [s.sessionId, s.linked, s.blocked])).toEqual([['s1', true, true]])
  })
})
