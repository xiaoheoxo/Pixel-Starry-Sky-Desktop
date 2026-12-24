// 像素星空记的「始终允许」规则（docs/ui/always-allow-scopes.md）：匹配从严、哪些会话不用、存和删
import { describe, expect, it, vi } from 'vitest'
import type { ApprovalDecision, ApprovalRequest, EngineEvent, SessionRecord } from '@pixelsky/protocol'
import { HostApprovalRules, ruleFor } from '../src/host/approval-rules'

const command = (cmd: string, extra: Partial<ApprovalRequest> = {}): ApprovalRequest => ({
  requestId: 'r1',
  itemId: 'i1',
  kind: 'command',
  title: 'Run command',
  command: cmd,
  alwaysScopes: ['session'],
  ...extra,
})

function setup(opts: { usable?: (r: SessionRecord) => boolean; saved?: unknown } = {}) {
  let saved: unknown = opts.saved ?? null
  const applied: EngineEvent[] = []
  const emitted: unknown[] = []
  const ctx = {
    store: { loadApprovalRules: () => saved, saveApprovalRules: (rules: unknown) => (saved = { rules }) },
    opts: { approvalRules: opts.usable ?? (() => true), emit: (e: unknown) => emitted.push(e) },
    m: { events: { apply: (_id: string, e: EngineEvent) => applied.push(e) } },
  }
  const rules = new HostApprovalRules(ctx as never)
  const answers: Array<[string, ApprovalDecision]> = []
  const runtime = (record: Partial<SessionRecord> = {}) => ({
    session: { answer: (id: string, d: ApprovalDecision) => answers.push([id, d]) },
    snapshot: {
      record: { id: 's1', engine: 'codex', projectId: 'p1', permissionMode: 'ask', ...record },
      items: [{ kind: 'command', id: 'i1', command: 'git status', output: '', status: 'in_progress' }],
    },
  })
  return {
    rules,
    answers,
    applied,
    emitted,
    runtime,
    saved: () => saved,
    reload: () => new HostApprovalRules(ctx as never),
  }
}

describe('能记成什么规则', () => {
  it('命令：完全相同的一条；有外壳时按原始整行', () => {
    expect(ruleFor(command(' git status '))).toEqual({ kind: 'command', value: 'git status' })
    expect(
      ruleFor(command('git status', { wrapper: { line: 'bash -lc "git status"', shell: 'bash', extra: [] } })),
    ).toEqual({
      kind: 'command',
      value: 'bash -lc "git status"',
    })
  })

  it('不记：空命令、太长、带网络访问上下文、引擎说不能允许、改文件、提问、计划', () => {
    expect(ruleFor(command('  '))).toBeNull()
    expect(ruleFor(command('x'.repeat(4001)))).toBeNull()
    expect(ruleFor(command('curl x', { input: { host: 'x' } }))).toBeNull()
    expect(ruleFor(command('git status', { canAllow: false }))).toBeNull()
    for (const kind of ['file_change', 'question', 'plan'] as const)
      expect(ruleFor({ ...command('x'), kind })).toBeNull()
  })

  it('工具：只有 MCP 工具按名字记，bash / 写文件这类不记', () => {
    const tool = (toolName: string) => ruleFor({ ...command(''), kind: 'tool', toolName })
    expect(tool('mcp__context7__get-library-docs')).toEqual({ kind: 'tool', value: 'mcp__context7__get-library-docs' })
    expect(tool('context7 / get-library-docs')).toEqual({ kind: 'tool', value: 'context7 / get-library-docs' })
    for (const name of ['bash', 'Bash', 'write', 'edit', 'web_fetch', 'run_command', '', 'mcp__x'])
      expect(tool(name)).toBeNull()
  })
})

describe('问的时候', () => {
  it('没有规则：多给「本项目 / 所有项目」，写出会记住的命令；不能记的原样', () => {
    const { rules, runtime } = setup()
    const shown = rules.intercept('s1', runtime() as never, command('git status'))
    expect(shown?.alwaysScopes).toEqual(['session', 'project', 'user'])
    expect(shown?.alwaysRule).toBe('git status')
    const file = { ...command('x'), kind: 'file_change' as const }
    expect(rules.intercept('s1', runtime() as never, file)).toBe(file)
  })

  it('选「本项目」：存规则，交给引擎的是只允许这一次（不回它的「本会话」，那可能比这一条宽）；之后同项目同一条直接允许并打标记，差一点的照常问', async () => {
    const { rules, answers, applied, runtime, saved } = setup()
    const rt = runtime()
    const shown = rules.intercept('s1', rt as never, command('git status'))!
    expect(rules.resolve('s1', rt as never, shown, { type: 'allow_always', scope: 'project' })).toEqual({
      type: 'allow',
    })
    expect((saved() as { rules: unknown[] }).rules).toMatchObject([
      { engine: 'codex', scope: 'project', projectId: 'p1', kind: 'command', value: 'git status' },
    ])

    expect(rules.intercept('s2', rt as never, command('git status', { requestId: 'r2' }))).toBeNull()
    await Promise.resolve()
    expect(answers).toEqual([['r2', { type: 'allow' }]])
    expect(applied).toMatchObject([
      { type: 'item_started', item: { id: 'i1', autoAllowed: { scope: 'project', rule: 'git status' } } },
    ])
    // 适配器之后重发这个条目：标记还在
    const again = rules.decorate('s2', { type: 'item_completed', item: rt.snapshot.items[0] } as never)
    expect(again).toMatchObject({ item: { autoAllowed: { scope: 'project' } } })

    for (const other of ['git status -s', 'git status; rm -rf x', 'git  status'])
      expect(rules.intercept('s2', rt as never, command(other, { requestId: 'r3' }))).not.toBeNull()
    // 别的项目、别的引擎不算
    expect(rules.intercept('s3', runtime({ projectId: 'p2' }) as never, command('git status'))).not.toBeNull()
    expect(rules.intercept('s4', runtime({ engine: 'antigravity' }) as never, command('git status'))).not.toBeNull()
    expect(answers).toHaveLength(1)
  })

  it('发送失败后重试：再换一次，不把「本项目」原样交给引擎，规则也不存两条', () => {
    const t = setup()
    const rt = t.runtime()
    const shown = t.rules.intercept('s1', rt as never, command('git status'))!
    const pick: ApprovalDecision = { type: 'allow_always', scope: 'project' }
    expect(t.rules.resolve('s1', rt as never, shown, pick)).toEqual({ type: 'allow' })
    expect(t.rules.resolve('s1', rt as never, shown, pick)).toEqual({ type: 'allow' })
    expect(t.rules.list()).toHaveLength(1)
    // 引擎说处理完之后才清记录
    t.rules.decorate('s1', { type: 'approval_resolved', requestId: 'r1' })
    expect(t.rules.resolve('s1', rt as never, shown, pick)).toEqual(pick)
  })

  it('引擎自己没有「本会话」也给这两项；「所有项目」各项目都算，并收掉同一条的项目规则', () => {
    const { rules, runtime } = setup()
    const rt = runtime()
    const first = rules.intercept('s1', rt as never, command('git status'))!
    rules.resolve('s1', rt as never, first, { type: 'allow_always', scope: 'project' })
    const shown = rules.intercept('s1', rt as never, command('npm test', { alwaysScopes: [] }))!
    expect(shown.alwaysScopes).toEqual(['project', 'user'])
    expect(rules.resolve('s1', rt as never, shown, { type: 'allow_always', scope: 'user' })).toEqual({ type: 'allow' })
    expect(rules.intercept('s9', runtime({ projectId: 'p9' }) as never, command('npm test'))).toBeNull()

    const other = runtime({ projectId: 'p2' })
    const again = rules.intercept('s5', other as never, command('git status'))!
    rules.resolve('s5', other as never, again, { type: 'allow_always', scope: 'user' })
    expect(rules.list().filter(r => r.value === 'git status')).toMatchObject([{ scope: 'user', projectId: null }])
  })

  it('不用项目的对话：只给「所有项目」；硬选「本项目」也不存', () => {
    const { rules, runtime } = setup()
    const rt = runtime({ projectId: 'chat' })
    const shown = rules.intercept('s1', rt as never, command('git status'))!
    expect(shown.alwaysScopes).toEqual(['session', 'user'])
    expect(rules.resolve('s1', rt as never, shown, { type: 'allow_always', scope: 'project' })).toEqual({
      type: 'allow',
    })
    expect(rules.list()).toEqual([])
  })

  it('不用规则的会话：使用方说不行（频道里的会话）、没传、计划档、Claude Code / Dot；已有规则也照常问', () => {
    const saved = {
      rules: [
        {
          id: 'a',
          engine: 'codex',
          scope: 'user',
          projectId: null,
          kind: 'command',
          value: 'git status',
          createdAt: 1,
        },
        {
          id: 'b',
          engine: 'claude',
          scope: 'user',
          projectId: null,
          kind: 'command',
          value: 'git status',
          createdAt: 1,
        },
      ],
    }
    const blocked = setup({ usable: () => false, saved })
    const request = command('git status')
    expect(blocked.rules.intercept('s1', blocked.runtime() as never, request)).toBe(request)

    const ok = setup({ saved })
    // 读盘时不认的引擎丢掉
    expect(ok.rules.list().map(r => r.id)).toEqual(['a'])
    expect(ok.rules.intercept('s1', ok.runtime({ permissionMode: 'plan' }) as never, request)).toBe(request)
    for (const engine of ['claude', 'dot'] as const)
      expect(ok.rules.intercept('s1', ok.runtime({ engine }) as never, request)).toBe(request)
    expect(ok.answers).toEqual([])

    const missing = new HostApprovalRules({
      store: { loadApprovalRules: () => saved, saveApprovalRules: vi.fn() },
      opts: { emit: vi.fn() },
      m: { events: { apply: vi.fn() } },
    } as never)
    expect(missing.intercept('s1', ok.runtime() as never, request)).toBe(request)
  })

  it('没给过这两项的请求、期间变得不能用的：不存规则', () => {
    const { rules, runtime, saved } = setup()
    const rt = runtime()
    const never = command('git status')
    // 没经过 intercept（比如别的引擎）的原样交回
    expect(rules.resolve('s1', rt as never, never, { type: 'allow_always', scope: 'project' })).toEqual({
      type: 'allow_always',
      scope: 'project',
    })
    const shown = rules.intercept('s1', rt as never, never)!
    rt.snapshot.record.permissionMode = 'plan'
    expect(rules.resolve('s1', rt as never, shown, { type: 'allow_always', scope: 'user' })).toEqual({ type: 'allow' })
    expect(saved()).toBeNull()
  })
})

describe('存和删', () => {
  it('删一条、删项目带走它的规则、重新读盘还在、坏数据丢掉', () => {
    const { rules, runtime, reload, emitted } = setup()
    const rt = runtime()
    for (const [cmd, scope] of [
      ['git status', 'project'],
      ['npm test', 'user'],
    ] as const) {
      const shown = rules.intercept('s1', rt as never, command(cmd))!
      rules.resolve('s1', rt as never, shown, { type: 'allow_always', scope })
    }
    expect(
      reload()
        .list()
        .map(r => r.value),
    ).toEqual(['git status', 'npm test'])
    expect(emitted).toHaveLength(2)
    rules.dropProjects(new Set(['p1']))
    expect(rules.list().map(r => r.value)).toEqual(['npm test'])
    expect(rules.remove(rules.list()[0].id)).toEqual([])
    expect(reload().list()).toEqual([])

    const bad = setup({
      saved: {
        rules: [
          null,
          { id: 'x', engine: 'codex', scope: 'project', projectId: null, kind: 'command', value: 'a' },
          { id: 'y', engine: 'codex', scope: 'user', kind: 'tool', value: 'bash' },
          { id: 'z', engine: 'codex', scope: 'user', kind: 'file_change', value: 'a' },
          { id: 'ok', engine: 'omp', scope: 'user', kind: 'command', value: 'ls' },
        ],
      },
    })
    expect(bad.rules.list().map(r => r.id)).toEqual(['ok'])
  })
})
