import { AdvisorIsolationError } from '../src/oneshot'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CodexAdapter, EngineHost } from '../src'
import { connectionKind } from '../src/retry'
import {
  AUTO_REVIEW_TEXT,
  GOAL_NO_PROCESS,
  codedError,
  parseCodedError,
  type AgentRun,
  type Effort,
  type EngineEvent,
  type EngineInfo,
  type HostEvent,
  type ImageAttachment,
} from '@pixelsky/protocol'
import type { EngineAdapter, EngineSession, SessionContext } from '../src/adapter'
import { ENGINES } from '../src/registry'
import { FIREWALL_BLOCKED } from '../src/retry'
import {
  codexPermission,
  codexRerouteNotice,
  codexRetryState,
  defaultModeAskSupported,
  turnErrorDetail,
  withoutOwnFeatures,
  type CodexLaunchOptions,
  cleanPrediction,
  resumeRetry,
} from '../src/codex/session'
import { CODEX_MIN_VERSION, codexVersionStatus } from '../src/codex/discover'
import { CodexTranslator, tokenCounts } from '../src/codex/translate'
import {
  codexChildUsage,
  codexDispatches,
  loadCodexRuns,
  loadCodexRunsAsync,
  loadCodexSubagentUsage,
  loadCodexSubagentUsageAsync,
} from '../src/codex/runs'
import { codexScanStats } from '../src'
import { codexSubagentItems } from '../src/codex/native'
import { Store } from '../src/store'
import { makeTmp, removeTmp } from './helpers/tmp'
import { NATIVE_TEXT } from '../src/native/text'
import { desktopResponsePrompt, IMAGES_PROMPT } from '../src/visualAnswers'
let root: string, host: EngineHost | undefined
const RESUME_RETRY = resumeRetry.delaysMs
beforeEach(() => {
  root = makeTmp('codex-test')
  // 撞上 active writer 的重试间隔改短，不然一直占着的用例要等 5 秒
  resumeRetry.delaysMs = [30, 30]
})
afterEach(async () => {
  resumeRetry.delaysMs = RESUME_RETRY
  await host?.shutdown()
  host = undefined
  removeTmp(root)
})
const wait = async (fn: () => boolean): Promise<void> => {
  for (let i = 0; i < 300; i++) {
    if (fn()) return
    await new Promise(r => setTimeout(r, 10))
  }
  throw new Error('Codex test timed out')
}
/** 换一个全新的会话环境：关掉上一个宿主，清掉 RPC / 启动参数记录，不然新旧记录混在一起 */
const fresh = async () => {
  await host!.shutdown()
  rmSync(join(root, 'rpc.jsonl'), { force: true })
  rmSync(join(root, 'argv.jsonl'), { force: true })
}
function setup(
  idleMs = 50,
  opts: {
    env?: Record<string, string>
    permissionMode?: 'ask' | 'plan' | 'auto'
    askQuestions?: boolean
    /** 会话记录里的模型 / 推理强度；null 是跟随引擎默认，不写就用 fake-codex / high */
    model?: string | null
    effort?: Effort | null
    /** 追加的启动选项（版本、启动参数等） */
    launch?: Partial<CodexLaunchOptions>
  } = {},
) {
  const log = join(root, 'rpc.jsonl'),
    argv = join(root, 'argv.jsonl'),
    events: HostEvent[] = [],
    launcher = { command: process.execPath, args: [fileURLToPath(new URL('./fakes/fake-codex.mjs', import.meta.url))] }
  const adapter = new CodexAdapter({
    launcher,
    env: {
      ...process.env,
      FAKE_CODEX_LOG: log,
      FAKE_CODEX_ARGV: argv,
      FAKE_CODEX_RESUME_FAIL_FILE: join(root, 'resume-fail'),
      ...opts.env,
    },
    launchOptions: () => ({ askQuestions: opts.askQuestions ?? true, steeringValidated: true, ...opts.launch }),
  })
  host = new EngineHost({
    dataDir: join(root, 'engine'),
    adapters: { codex: adapter },
    emit: e => events.push(e),
    idleMs,
  })
  const session = host.createSession({
    projectId: host.addProject(root).id,
    engine: 'codex',
    model: opts.model !== undefined ? opts.model : 'fake-codex',
    effort: opts.effort !== undefined ? opts.effort : 'high',
    permissionMode: opts.permissionMode ?? 'ask',
  })
  const messages = () =>
    readFileSync(log, 'utf8')
      .trim()
      .split('\n')
      .map(line => JSON.parse(line))
  const launches = (): string[][] =>
    existsSync(argv)
      ? readFileSync(argv, 'utf8')
          .trim()
          .split('\n')
          .map(line => JSON.parse(line))
      : []
  return { adapter, session, log, events, messages, launches }
}
describe('Codex app-server adapter', () => {
  it('检测时分清授权来源：ChatGPT 登录、API Key、config.toml 里自己的接口、没登录', async () => {
    const info = async (account: unknown, provider = 'openai') => {
      const { adapter } = setup(50, {
        env: { FAKE_CODEX_ACCOUNT: JSON.stringify(account), FAKE_CODEX_PROVIDER: provider },
      })
      const result = await adapter.info()
      await host?.shutdown()
      host = undefined
      return result
    }
    const chatgpt = await info({
      account: { type: 'chatgpt', email: 'a@example.com', planType: 'plus' },
      requiresOpenaiAuth: true,
    })
    expect(chatgpt).toMatchObject({
      status: 'ready',
      auth: { kind: 'login' },
      account: { email: 'a@example.com', plan: 'plus' },
    })
    expect(await info({ account: { type: 'apiKey' }, requiresOpenaiAuth: true })).toMatchObject({
      status: 'ready',
      auth: { kind: 'apiKey' },
    })
    const relay = await info({ account: null, requiresOpenaiAuth: false }, 'relay')
    expect(relay).toMatchObject({ status: 'ready', auth: { kind: 'provider', provider: 'relay' } })
    expect(relay.account).toBeUndefined()
    const none = await info({ account: null, requiresOpenaiAuth: true })
    expect(none.status).toBe('unauthenticated')
    expect(none.auth).toBeUndefined()
  })
  it('Codex 自己重连时显示「正在重试 n/m」状态条，不再每次一条报错；最后失败的报错带附加说明、错误类型和 HTTP 状态码', async () => {
    const { session, events } = setup()
    await host!.send(session.id, '重连')
    await wait(
      () =>
        host!.open(session.id).state === 'idle' &&
        host!.open(session.id).items.some(i => i.kind === 'notice' && i.level === 'error'),
    )
    const retries = events.flatMap(e =>
      e.kind === 'session' && e.sessionId === session.id && e.event.type === 'request_retry' ? [e.event.retry] : [],
    )
    expect(retries).toEqual([
      { turnId: expect.any(String), attempt: 1, maxRetries: 2, retryAt: null, reason: 'HTTP 502' },
      { turnId: expect.any(String), attempt: 2, maxRetries: 2, retryAt: null, reason: 'HTTP 502' },
    ])
    const snapshot = host!.open(session.id)
    expect(snapshot.retry).toBeNull()
    const notices = snapshot.items.filter(i => i.kind === 'notice')
    expect(notices).toHaveLength(1)
    expect(notices[0]).toMatchObject({
      level: 'error',
      text: 'exceeded retry limit, last status: 502 Bad Gateway',
      detail: ['upstream connect error', 'type: responseTooManyFailedAttempts', 'HTTP status: 502'].join('\n'),
    })
    const page = await host!.usageDetails({
      detail: 'requests',
      range: 'today',
      filter: { session: session.id },
      now: Date.now(),
      offset: 0,
      limit: 10,
    })
    expect(page.records.map(r => r.httpStatus)).toEqual([502, 502, 502])
    expect(page.summary?.totals.output).toBe(0)
  })
  it('被 Cloudflare 拦截：第一次重连就让 Codex 停手，报一句能看懂的（HTML 不进对话），宿主隔一会儿自动重发', async () => {
    const { session, events } = setup()
    await host!.send(session.id, '被拦截')
    await wait(() => !!host!.open(session.id).queue[0]?.reconnect)
    expect(host!.open(session.id).queue[0].reconnect).toMatchObject({ attempt: 1, blocked: true })
    const notices = host!.open(session.id).items.filter(i => i.kind === 'notice')
    expect(notices).toEqual([
      expect.objectContaining({
        level: 'error',
        text: FIREWALL_BLOCKED,
        detail: ['HTTP status: 403', 'cf-ray: abc123-HKG', 'url: https://chatgpt.com/backend-api/codex/responses'].join(
          '\n',
        ),
        error: { kind: 'busy', code: 'firewallBlocked', status: 403 },
      }),
    ])
    // 没有显示「正在重试 n/5」：Codex 后面那 4 次没发出去
    expect(
      events.some(e => e.kind === 'session' && e.sessionId === session.id && e.event.type === 'request_retry'),
    ).toBe(false)
    await host!.interrupt(session.id)
  })
  it('换了模型：对话里一条提示，用量记在实际用的模型上；重连后接上了就收起状态条', async () => {
    const { session, events } = setup()
    await host!.send(session.id, '换模型')
    await wait(
      () => host!.open(session.id).state === 'idle' && host!.open(session.id).items.some(i => i.kind === 'notice'),
    )
    const notices = host!.open(session.id).items.filter(i => i.kind === 'notice')
    expect(notices).toEqual([
      expect.objectContaining({
        level: 'warn',
        text: 'Codex switched the model from fake-codex to fake-codex-safe: the request was flagged as high-risk cybersecurity activity',
      }),
    ])
    const retries = events.flatMap(e =>
      e.kind === 'session' && e.sessionId === session.id && e.event.type === 'request_retry' ? [e.event.retry] : [],
    )
    expect(retries).toEqual([
      expect.objectContaining({
        attempt: 1,
        maxRetries: 5,
        reason: 'stream disconnected before completion: error decoding response body',
      }),
      null,
    ])
    const done = events.flatMap(e =>
      e.kind === 'session' && e.sessionId === session.id && e.event.type === 'turn_completed' ? [e.event] : [],
    )
    expect(Object.keys(done.at(-1)!.usage!.models)).toEqual(['fake-codex-safe'])
  })
  it('子智能体线程的用量算进这一轮，记在它的模型上；一轮结束后才到的记进下一轮（docs/ui/usage.md §14）', async () => {
    const { session, events } = setup(10_000, { env: { FAKE_CODEX_CHILD: '1' } })
    const done = () =>
      events.flatMap(e =>
        e.kind === 'session' && e.sessionId === session.id && e.event.type === 'turn_completed' ? [e.event] : [],
      )
    await host!.send(session.id, '派个子智能体')
    await wait(() => done().length === 1)
    const first = done()[0].usage!.models
    expect(first['gpt-sub']).toMatchObject({ input: 1000, output: 200 })
    expect(first['fake-codex']).toBeDefined()
    await new Promise(r => setTimeout(r, 100))
    await host!.send(session.id, '再来')
    await wait(() => done().length === 2)
    // 上一轮结束后又报的 500 + 100，加上这一轮新派的 1000 + 200
    expect(done()[1].usage!.models['gpt-sub']).toMatchObject({ input: 1500, output: 300 })
  })
  it('重连状态和换模型提示的拼法', () => {
    expect(codexRetryState({ message: 'Reconnecting... waiting for network' }, 't1')).toEqual({
      turnId: 't1',
      attempt: null,
      maxRetries: null,
      retryAt: null,
      reason: 'waiting for network',
    })
    expect(
      codexRetryState(
        { message: 'Reconnecting... 3/5', additionalDetails: 'first line\nsecond', codexErrorInfo: 'other' },
        't1',
      ),
    ).toMatchObject({ attempt: 3, maxRetries: 5, reason: 'first line' })
    expect(codexRetryState(null, 't1').reason).toBe('Connection lost')
    expect(codexRerouteNotice({ fromModel: 'a', toModel: 'b', reason: 'somethingNew' })).toEqual({
      text: 'Codex switched the model from a to b',
      detail: 'reason: somethingNew',
    })
    expect(codexRerouteNotice({ fromModel: 'a', toModel: 'a' })).toBeNull()
    expect(codexRerouteNotice({ toModel: '' })).toBeNull()
  })
  it('报错详情：只有 message 时为空，字符串错误类型照样列出', () => {
    expect(turnErrorDetail({ message: 'boom' })).toBeNull()
    expect(turnErrorDetail(null)).toBeNull()
    expect(turnErrorDetail({ message: 'x', codexErrorInfo: 'usageLimitExceeded' }, false)).toBe(
      ['type: usageLimitExceeded', 'will retry: no'].join('\n'),
    )
  })
  it('相同累计通知只记一次，单次用量相同的两个请求分别列出，整轮只算一次', async () => {
    const { session } = setup(10_000, { env: { FAKE_CODEX_REPEATED_USAGE: '1' } })
    await host!.send(session.id, 'two requests')
    await wait(() => host!.open(session.id).items.some(i => i.kind === 'turn_stats'))
    const q = { range: 'today' as const, filter: { session: session.id }, now: Date.now(), offset: 0, limit: 10 }
    const page = await host!.usageDetails({ ...q, detail: 'requests' })
    expect(page.total).toBe(2)
    const stats = host!.open(session.id).items.find(i => i.kind === 'turn_stats')
    expect(Object.values(stats!.usage.models)[0]).not.toHaveProperty('calls')
    expect(host!.usageList(q).records[0]).not.toHaveProperty('calls')
    expect(new Set(page.records.map(r => r.id)).size).toBe(2)
    for (const r of page.records) expect(r).toMatchObject({ requests: 1, input: 50, cacheRead: 50, output: 10 })
    expect(host!.usageSummary(q).totals).toMatchObject({
      turns: 1,
      records: 1,
      requests: 2,
      input: 100,
      cacheRead: 100,
      output: 20,
    })
  })
  it('动态目录、流式、用量与空闲后恢复，不重复历史', async () => {
    const { adapter, session, messages, events } = setup()
    expect((await adapter.info()).status).toBe('ready')
    // Persistent 照模型报的列出来（docs/ui/persistent-effort.md），不认识的档位丢掉
    expect((await adapter.catalog()).models?.[0].efforts).toEqual(['low', 'high', 'ultra', 'persistent'])
    await host!.send(session.id, 'first')
    await wait(() => host!.open(session.id).items.some(i => i.kind === 'turn_stats'))
    expect(host!.open(session.id).items.filter(i => i.kind === 'assistant')).toHaveLength(1)
    await new Promise(r => setTimeout(r, 100))
    await host!.send(session.id, 'second')
    await wait(() => host!.open(session.id).items.filter(i => i.kind === 'turn_stats').length === 2)
    expect(messages().some(m => m.method === 'thread/resume')).toBe(true)
    expect(host!.open(session.id).items.filter(i => i.kind === 'user')).toHaveLength(2)
    expect(host!.open(session.id).usage?.contextWindow).toBe(128000)
    const progress = events.flatMap(e =>
      e.kind === 'route_progress' && e.sessionId === session.id ? [e.progress] : [],
    )
    expect(progress.filter(p => p.phase === 'generating')).toMatchObject([{ estimated: true }, { estimated: true }])
    // 两轮各自用 last.output 校准，第二轮不会把 total.output 或第一轮的估值算进来。
    expect(progress.filter(p => p.phase === 'reported').map(p => p.output)).toEqual([10, 10])
    expect(host!.sessions().find(s => s.record.id === session.id)?.activeRoute).toBeUndefined()
  })
  it('重开后从主线程补明细，按压缩后的请求校准，缓存和本次输出各计一次', async () => {
    const { session, launches } = setup()
    await host!.shutdown()
    const dataDir = join(root, 'engine')
    const store = new Store(dataDir)
    const thread = '01a2b02c-3dbc-73e0-bacc-8b9dd15b1949'
    store.saveRecord({ ...session, engineSessionId: thread })
    store.saveContext(session.id, {
      model: 'test',
      used: 3200,
      window: 8000,
      input: 100,
      cacheRead: 3000,
      cacheWrite: 0,
      output: 100,
      observedAt: 123,
      source: 'request',
      stale: false,
      compacting: false,
      diagnostic: null,
      diagnosticStale: true,
    })
    const dir = join(root, 'sessions', '2026', '12', '26')
    mkdirSync(dir, { recursive: true })
    const file = join(dir, 'rollout-test-' + thread + '.jsonl')
    const response = (payload: object) => ({ type: 'response_item', payload })
    const usage = { input_tokens: 3100, cached_input_tokens: 3000, output_tokens: 100, total_tokens: 3200 }
    const old = [
      { type: 'session_meta', payload: { base_instructions: { text: 'base' } } },
      response({ type: 'additional_tools', tools: [{ name: 'functions', tools: [{ name: 'exec' }] }] }),
      response({ type: 'function_call_output', call_id: 'old', output: 'old'.repeat(10000) }),
      {
        type: 'compacted',
        payload: {
          replacement_history: [
            {
              type: 'message',
              role: 'developer',
              content: '<skills_instructions>\n- test: (file: test)\n</skills_instructions>',
            },
            { type: 'message', role: 'user', content: '# AGENTS.md instructions\nprivate rules' },
            {
              type: 'message',
              role: 'user',
              content: [{ type: 'input_text', text: 'private question' }, { type: 'input_image' }],
            },
          ],
        },
      },
      response({ type: 'function_call', name: 'read_file', arguments: '{"path":"a.ts"}', call_id: 'r' }),
      response({ type: 'function_call_output', call_id: 'r', output: 'private contents' }),
      response({ type: 'custom_tool_call', name: 'exec', input: 'run()', call_id: 'a' }),
      response({ type: 'custom_tool_call_output', call_id: 'a', output: 'private result' }),
      response({ type: 'function_call', name: 'next', arguments: '{}', call_id: 'b' }),
    ]
    const write = (rows: object[]) => writeFileSync(file, rows.map(r => JSON.stringify(r)).join('\n') + '\n{"type":')
    write(old)
    host = new EngineHost({
      dataDir,
      adapters: { codex: new CodexAdapter({ env: { CODEX_HOME: root } }) },
      emit: () => {},
    })
    await expect(host.inspectContext(session.id)).rejects.toThrow('最近请求')
    write([
      ...old,
      { type: 'token_usage_record', payload: { usage } },
      response({ type: 'function_call_output', call_id: 'b', output: 'next'.repeat(3000) }),
      { type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: usage } } },
    ])
    const d = await host.inspectContext(session.id, 'summary')
    expect(d.categories.map(c => c.name)).toEqual([
      'System prompt',
      'Tools',
      'Skills',
      'Memory files',
      'Files',
      'Tool results',
      'Messages',
      'Free space',
    ])
    expect(d.categories.find(c => c.name === 'Files')?.items?.map(i => i.name)).toEqual(['Images', 'a.ts'])
    expect(d.categories.find(c => c.name === 'Tool results')?.items?.map(i => i.name)).toEqual(['exec'])
    expect(d.categories.filter(c => c.kind === 'used').reduce((n, c) => n + c.tokens, 0)).toBe(3200)
    expect(d.categories.at(-1)?.tokens).toBe(4800)
    expect(host.open(session.id).context).toMatchObject({
      saved: true,
      observedAt: 123,
      cacheRead: 3000,
      diagnostic: d,
    })
    expect(store.loadContext(session.id)?.diagnostic).toEqual(d)
    expect(JSON.stringify(d)).not.toContain('private')
    expect(launches()).toEqual([])
  })
  it('空闲后重新起进程：子智能体追踪取运行时里已有的，不再整读一遍 rollout', async () => {
    const { adapter, session } = setup()
    const running: AgentRun = {
      id: 'child-x',
      label: '',
      type: '',
      model: '',
      state: 'running',
      startedAt: 1,
      durationMs: 0,
      tokens: 0,
      toolCalls: 0,
      phase: null,
      prompt: '',
      result: '',
      toolUseId: null,
    }
    const loadRuns = vi.spyOn(adapter, 'loadRuns').mockReturnValue({ workflows: [], agents: [running] })
    await host!.send(session.id, 'first')
    await wait(() => host!.open(session.id).items.some(i => i.kind === 'turn_stats'))
    // 空闲超时关掉进程，第二条消息会新建 CodexSession
    await new Promise(r => setTimeout(r, 100))
    await host!.send(session.id, 'second')
    await wait(() => host!.open(session.id).items.filter(i => i.kind === 'turn_stats').length === 2)
    // 只有创建运行时那一次读了 rollout
    expect(loadRuns).toHaveBeenCalledTimes(1)
    // 宿主快照里的追踪没被会话改动
    expect(host!.open(session.id).runs.agents[0]).toMatchObject({ id: 'child-x', state: 'running' })
  })
  it('新会话连接拿到的子智能体追踪：来自宿主快照的副本，还在 running 的标成已中断，快照不被改', async () => {
    const { adapter, session } = setup()
    expect((await adapter.info()).status).toBe('ready')
    const agent = (id: string, state: AgentRun['state']): AgentRun => ({
      id,
      label: '',
      type: '',
      model: '',
      state,
      startedAt: 1,
      durationMs: 0,
      tokens: 0,
      toolCalls: 0,
      phase: null,
      prompt: '',
      result: '',
      toolUseId: null,
    })
    const runs = { workflows: [], agents: [agent('child-x', 'running'), agent('child-y', 'completed')] }
    const record = host!.open(session.id).record
    const loadRuns = vi.spyOn(adapter, 'loadRuns')
    const ctx = {
      record: () => record,
      emit: () => {},
      runs: () => runs,
    } as unknown as SessionContext
    const created = adapter.createSession(ctx)
    const agents = (created as unknown as { agents: Map<string, AgentRun> }).agents
    expect([...agents.values()].map(a => [a.id, a.state])).toEqual([
      ['child-x', 'interrupted'],
      ['child-y', 'completed'],
    ])
    // 快照里的那份没被改，也没有再读 rollout
    expect(runs.agents[0].state).toBe('running')
    expect(agents.get('child-x')).not.toBe(runs.agents[0])
    expect(loadRuns).not.toHaveBeenCalled()
    await created.close()
  })
  it('审批拒绝、中断与崩溃都结束轮次并暂停队列', async () => {
    const { session } = setup()
    await host!.send(session.id, '审批')
    await wait(() => host!.open(session.id).pending.length === 1)
    host!.answer(session.id, 'approve', { type: 'deny' })
    await wait(() => host!.open(session.id).state === 'idle')
    expect(host!.open(session.id).pending).toEqual([])
    host!.resumeQueue(session.id)
    await host!.send(session.id, '慢')
    await wait(() => host!.open(session.id).flags.steerAvailable === true && host!.open(session.id).state === 'running')
    await host!.interrupt(session.id)
    expect(host!.open(session.id).queuePaused).toBe(true)
  })
  it('完全放行立即覆盖本轮不同命令、子智能体、文件和权限审批，保留问答与 MCP 表单；下一轮原生放行且可以改回', async () => {
    const { session, messages, events } = setup(3000)
    await host!.send(session.id, '连续审批')
    await wait(() => host!.open(session.id).pending.length === 1)
    expect(host!.open(session.id).pending[0].canAllowAll).toBe(true)
    host!.answer(session.id, 'approval-1', { type: 'allow_all' })
    await wait(() => host!.open(session.id).pending[0]?.requestId === 'approval-5')
    expect(host!.open(session.id).record.permissionMode).toBe('full')
    expect(host!.executionRecord(session.id)?.permissionMode).toBe('full')
    expect(messages().find(m => m.id === 'approval-2' && m.result)?.result).toEqual({ decision: 'accept' })
    expect(messages().find(m => m.id === 'approval-3' && m.result)?.result).toEqual({ decision: 'accept' })
    expect(messages().find(m => m.id === 'approval-4' && m.result)?.result).toMatchObject({
      permissions: { network: { enabled: true } },
    })
    expect(
      events.flatMap(e =>
        e.kind === 'session' && e.event.type === 'approval_request' ? [e.event.request.requestId] : [],
      ),
    ).toEqual(['approval-1', 'approval-5'])
    host!.answer(session.id, 'approval-5', { type: 'answer', answers: { 'Choose a name': 'Pixel' } })
    await wait(() => host!.open(session.id).pending[0]?.requestId === 'approval-6')
    expect(host!.open(session.id).pending[0].canAllowAll).toBe(false)
    host!.answer(session.id, 'approval-6', { type: 'form', content: { name: 'Pixel' } })
    await wait(() => host!.open(session.id).state === 'idle')

    await host!.send(session.id, '第二轮')
    await wait(() => host!.open(session.id).state === 'idle')
    expect(
      messages()
        .filter(m => m.method === 'turn/start')
        .at(-1).params,
    ).toMatchObject({
      approvalPolicy: 'never',
      sandboxPolicy: { type: 'dangerFullAccess' },
    })
    const other = host!.createSession({ projectId: session.projectId, engine: 'codex' })
    expect(other.permissionMode).toBe('edits')

    await host!.update(session.id, { permissionMode: 'edits' })
    await host!.send(session.id, '审批')
    await wait(() => host!.open(session.id).pending.length === 1)
    expect(
      messages()
        .filter(m => m.method === 'turn/start')
        .at(-1).params.approvalPolicy,
    ).toBe('on-request')
    host!.answer(session.id, 'approve', { type: 'deny' })
    await wait(() => host!.open(session.id).state === 'idle')
  })
  describe('自动审核', () => {
    const items = (id: string) => host!.open(id).items
    const started = (messages: () => Array<{ method: string; params: Record<string, unknown> }>, method: string) =>
      messages()
        .filter(m => m.method === method)
        .at(-1)!.params

    it('开线程和每一轮都交给审查子代理，沙箱和审批策略和自动编辑一样', async () => {
      const { session, messages } = setup(50, { permissionMode: 'auto' })
      await host!.send(session.id, '你好')
      await wait(() => host!.open(session.id).state === 'idle')
      expect(started(messages, 'thread/start')).toMatchObject({
        approvalsReviewer: 'auto_review',
        approvalPolicy: 'on-request',
        sandbox: 'workspace-write',
      })
      expect(started(messages, 'turn/start')).toMatchObject({
        approvalsReviewer: 'auto_review',
        approvalPolicy: 'on-request',
        sandboxPolicy: { type: 'workspaceWrite' },
      })
    })

    it('切回别的模式：下一轮明说交还给用户，不留在自动审核', async () => {
      const { session, messages } = setup(50, { permissionMode: 'auto' })
      await host!.send(session.id, '第一轮')
      await wait(() => host!.open(session.id).state === 'idle')
      await host!.update(session.id, { permissionMode: 'edits' })
      await host!.send(session.id, '第二轮')
      await wait(() => host!.open(session.id).state === 'idle')
      expect(started(messages, 'turn/start').approvalsReviewer).toBe('user')
    })

    it('用户自己在 config.toml 配了审查人：别的模式不替他改掉', async () => {
      const { session, messages } = setup(50, { permissionMode: 'ask', env: { FAKE_CODEX_REVIEWER: 'auto_review' } })
      await host!.send(session.id, '你好')
      await wait(() => host!.open(session.id).state === 'idle')
      expect(started(messages, 'turn/start').approvalsReviewer).toBe('auto_review')
    })

    it('审查结果记到条目上；同意后带核心事件格式发给 Codex，同一条只发一次', async () => {
      const { session, messages } = setup(5000, { permissionMode: 'auto' })
      await host!.send(session.id, '会被拦下')
      await wait(() => host!.open(session.id).state === 'idle')
      expect(items(session.id).find(i => i.id === 'cx-review-cmd')).toMatchObject({
        kind: 'command',
        status: 'declined',
        review: { status: 'denied', risk: 'high', rationale: '会删掉缓存' },
      })
      await host!.approveReview(session.id, 'cx-review-cmd')
      expect(started(messages, 'thread/approveGuardianDeniedAction').event).toMatchObject({
        id: 'r1',
        target_item_id: 'review-cmd',
        status: 'denied',
        risk_level: 'high',
        action: { type: 'command', source: 'unified_exec' },
      })
      expect(items(session.id).find(i => i.id === 'cx-review-cmd')).toMatchObject({
        review: { status: 'denied', overridden: true },
      })
      await host!.approveReview(session.id, 'cx-review-cmd')
      expect(messages().filter(m => m.method === 'thread/approveGuardianDeniedAction')).toHaveLength(1)
    })

    it('连续被拦下：这一轮算失败并写明原因，提示是原文（界面按原文翻译，手机直接显示）', async () => {
      const { session, events } = setup(5000, { permissionMode: 'auto' })
      await host!.send(session.id, '连续拦下')
      await wait(() => host!.open(session.id).state === 'idle')
      expect(connectionKind(AUTO_REVIEW_TEXT.tooMany)).toBeNull() // 不是连接问题，不自动重发
      const notices = items(session.id).filter(i => i.kind === 'notice' && i.text === AUTO_REVIEW_TEXT.tooMany)
      expect(notices).toHaveLength(1)
      expect(
        events.some(e => e.kind === 'session' && e.event.type === 'turn_completed' && e.event.outcome === 'failed'),
      ).toBe(true)
    })

    it('连续被拦下后接着发消息：不被失败那条挡住，原消息不标未送达（Codex 收到过）', async () => {
      const { session } = setup(5000, { permissionMode: 'auto' })
      await host!.send(session.id, '连续拦下')
      await wait(() => host!.open(session.id).state === 'idle')
      expect(host!.open(session.id).queue).toEqual([])
      await host!.send(session.id, '请重试')
      await wait(() => items(session.id).filter(i => i.kind === 'user').length === 2)
      await wait(() => host!.open(session.id).state === 'idle' && host!.open(session.id).queue.length === 0)
      expect(items(session.id).find(i => i.kind === 'user')).not.toMatchObject({ dismissed: true })
    })

    it('连续被拦下的一轮算收到：交接游标前进，下一条不把这一轮再注入线程', async () => {
      const { session, messages } = setup(5000, { permissionMode: 'auto' })
      await host!.send(session.id, '你好')
      await wait(() => host!.open(session.id).state === 'idle')
      await host!.send(session.id, '连续拦下')
      await wait(() => host!.open(session.id).state === 'idle')
      expect(host!.open(session.id).record.lastError).toBe(AUTO_REVIEW_TEXT.tooMany)
      await host!.send(session.id, '请重试')
      await wait(() => items(session.id).filter(i => i.kind === 'user').length === 3)
      await wait(() => host!.open(session.id).state === 'idle' && host!.open(session.id).queue.length === 0)
      expect(messages().filter(m => m.method === 'thread/inject_items')).toHaveLength(0)
    })

    it('进程回收后点「仍要执行」：不报错，条目照样标上同意，后面还能接着发', async () => {
      const { session, messages } = setup(50, { permissionMode: 'auto' })
      await host!.send(session.id, '会被拦下')
      await wait(() => host!.open(session.id).state === 'idle')
      await new Promise(r => setTimeout(r, 400))
      await host!.approveReview(session.id, 'cx-review-cmd')
      expect(items(session.id).find(i => i.id === 'cx-review-cmd')).toMatchObject({ review: { overridden: true } })
      expect(messages().filter(m => m.method === 'thread/approveGuardianDeniedAction')).toHaveLength(0)
      await host!.send(session.id, '请重试')
      await wait(() => host!.open(session.id).state === 'idle')
    })

    it('隔了几轮再同意：标记也记得下', async () => {
      const { session } = setup(5000, { permissionMode: 'auto' })
      await host!.send(session.id, '会被拦下')
      await wait(() => host!.open(session.id).state === 'idle')
      await host!.send(session.id, '下一轮')
      await wait(() => host!.open(session.id).state === 'idle')
      await host!.approveReview(session.id, 'cx-review-cmd')
      expect(items(session.id).find(i => i.id === 'cx-review-cmd')).toMatchObject({ review: { overridden: true } })
    })

    it('选过自动审核不记成新会话的默认', async () => {
      const { session } = setup(5000, { permissionMode: 'ask' })
      await host!.update(session.id, { permissionMode: 'auto' })
      expect(host!.createSession({ projectId: session.projectId, engine: 'codex' }).permissionMode).toBe('edits')
    })
  })
  it.each(['allow', 'allow_always'] as const)('%s 保留原来的审批范围，不切换为完全放行', async type => {
    const { session } = setup()
    await host!.send(session.id, '连续审批')
    await wait(() => host!.open(session.id).pending.length === 1)
    host!.answer(session.id, 'approval-1', type === 'allow' ? { type } : { type, scope: 'session' })
    await wait(() => host!.open(session.id).pending[0]?.requestId === 'approval-2')
    expect(host!.open(session.id).record.permissionMode).toBe('ask')
    host!.answer(session.id, 'approval-2', { type: 'deny' })
    await wait(() => host!.open(session.id).state === 'idle')
  })
  it('原生请求不支持允许时不能通过完全放行绕过，也不会修改权限', async () => {
    const { session } = setup(50, { env: { FAKE_CODEX_DECISIONS: '["decline"]' } })
    await host!.send(session.id, '审批')
    await wait(() => host!.open(session.id).pending.length === 1)
    expect(host!.open(session.id).pending[0].canAllowAll).toBe(false)
    expect(() => host!.answer(session.id, 'approve', { type: 'allow_all' })).toThrow('cannot enable full access')
    expect(host!.open(session.id).record.permissionMode).toBe('ask')
    expect(host!.open(session.id).pending).toHaveLength(1)
    host!.answer(session.id, 'approve', { type: 'deny' })
    await wait(() => host!.open(session.id).state === 'idle')
  })
  it('原生引导用对应轮次和 client ID，单条消费并显示用户内容', async () => {
    const { session, messages } = setup()
    await host!.send(session.id, '慢')
    await wait(() => host!.open(session.id).flags.steerAvailable === true)
    await new Promise(r => setTimeout(r, 40))
    const receipt = await host!.send(session.id, { text: '追加要求', clientMessageId: 'guidance-1' })
    const turnId = host!.open(session.id).turnId!
    await host!.steerQueued(session.id, receipt.queueId, turnId)
    await wait(() => host!.open(session.id).items.some(i => i.kind === 'user' && i.text === '追加要求'))
    expect(messages().find(m => m.method === 'turn/steer').params.expectedTurnId).toMatch(/^turn-/)
    expect(host!.open(session.id).items.filter(i => i.kind === 'user' && i.text === '追加要求')).toHaveLength(1)
    await host!.interrupt(session.id)
  })
  it('config.toml 引起的警告不进对话、记在引擎信息上（只广播一次，重新检测清掉）；别的警告照常每次都显示', async () => {
    const { session, events } = setup()
    await host!.send(session.id, '警告')
    await wait(() => host!.open(session.id).items.some(i => i.kind === 'turn_stats'))
    await host!.send(session.id, '警告')
    await wait(() => host!.open(session.id).items.filter(i => i.kind === 'turn_stats').length === 2)
    const notices = host!.open(session.id).items.flatMap(i => (i.kind === 'notice' ? [[i.level, i.text]] : []))
    expect(notices).toEqual([
      ['warn', 'Model metadata for `fake-model` not found.'],
      ['warn', 'Model metadata for `fake-model` not found.'],
    ])
    const codex = async () => (await host!.engines()).find(e => e.id === 'codex')!
    expect((await codex()).configWarnings).toEqual([
      expect.stringMatching(/^Codex is ignoring 2 unrecognized configuration settings/),
      expect.stringMatching(/^Under-development features enabled/),
    ])
    // 第二轮同样的警告不再广播
    const broadcasts = events.filter(e => e.kind === 'engines' && e.engines.some(x => x.configWarnings))
    expect(broadcasts).toHaveLength(2)
    // 登录 / 装更新 / 改启动设置引起的重新检测不动警告；用户自己点「重新检测」才清掉
    await host!.engines(true)
    expect((await codex()).configWarnings).toHaveLength(2)
    await host!.engines(true, true)
    expect((await codex()).configWarnings).toBeUndefined()
  })
  it('普通会话的图片展示规则保留项目指令和附加目录，不改用户消息', async () => {
    const { session, messages } = setup(60_000, {
      env: { FAKE_CODEX_PROJECT_INSTRUCTIONS: 'Use project conventions.' },
    })
    const extra = join(root, 'extra folder')
    mkdirSync(extra)
    host!.setProjectFolders(session.projectId!, [extra])
    const { id } = host!.createSession({ projectId: session.projectId!, engine: 'codex' })
    await host!.send(id, '展示截图')
    await wait(() => host!.open(id).items.some(i => i.kind === 'turn_stats'))
    const { params } = messages().find(m => m.method === 'thread/start')
    expect(params.developerInstructions).toContain('Use project conventions.')
    expect(params.developerInstructions).toContain(extra)
    expect(params.developerInstructions).toContain(IMAGES_PROMPT)
    expect(params).not.toHaveProperty('baseInstructions')
    expect(messages().find(m => m.method === 'turn/start').params.input[0].text).toBe('展示截图')
  })
  it('默认通过系统说明支持可视化，关闭后续接同一线程，仍可手动调用迟到的技能', async () => {
    const { session, messages } = setup(60_000, { env: { FAKE_CODEX_VISUALIZE: 'delayed' } })
    const snap = () => host!.open(session.id)
    const send = async (text: string) => {
      const { queueId } = await host!.send(session.id, text)
      await wait(() => snap().state === 'idle' && snap().items.some(i => i.id === queueId))
      return messages().findLast(m => m.method === 'turn/start').params.input
    }
    expect(await send('比较这两组数据')).toEqual([{ type: 'text', text: '比较这两组数据', text_elements: [] }])
    const thread = snap().record.engineSessionId
    const prompt = messages().find(m => m.method === 'thread/start').params.developerInstructions
    expect(prompt).toContain('visualize fenced code block')
    expect(prompt).toContain('without asking')
    expect(prompt).not.toMatch(/mermaid|viz\.compare/i)
    expect(snap().items.find(i => i.kind === 'user')).toMatchObject({ text: '比较这两组数据' })
    expect(snap().record.title).toBe('比较这两组数据')
    host!.setAutoVisuals(false)
    expect(await send('$visualize:visualize 比较这两组数据')).toEqual([
      { type: 'text', text: '$visualize:visualize 比较这两组数据', text_elements: [] },
      { type: 'skill', name: 'visualize:visualize', path: expect.stringContaining('/visualize/SKILL.md') },
    ])
    expect(snap().record.engineSessionId).toBe(thread)
    const manual = messages().findLast(m => m.method === 'thread/resume').params.developerInstructions
    expect(manual).toContain('explicitly asks')
    expect(manual).toContain(IMAGES_PROMPT)
    expect(manual).not.toContain('without asking')
    expect(await send('$probe-skill 继续')).toMatchObject([
      { type: 'text', text: '$probe-skill 继续' },
      { type: 'skill', name: 'probe-skill' },
    ])
    host!.setAutoVisuals(true)
    expect(await send('继续')).toEqual([{ type: 'text', text: '继续', text_elements: [] }])
    expect(messages().findLast(m => m.method === 'thread/resume').params.developerInstructions).toBe(prompt)
    expect(messages().filter(m => m.method === 'thread/start')).toHaveLength(1)
  })
  it.each(['disabled', ''])('Visualize 禁用或未安装也不改写普通输入（%s）', async mode => {
    const { session, messages } = setup(60_000, { env: { FAKE_CODEX_VISUALIZE: mode } })
    await host!.send(session.id, '比较两次测量')
    await wait(() => host!.open(session.id).items.some(i => i.kind === 'turn_stats'))
    const input = messages().find(m => m.method === 'turn/start').params.input
    expect(input).toEqual([{ type: 'text', text: '比较两次测量', text_elements: [] }])
    expect(messages().find(m => m.method === 'thread/start').params.developerInstructions).toBe(desktopResponsePrompt())
  })
  it('原生压缩走方法而非 turn/start 的普通提示', async () => {
    const { session, messages } = setup()
    await host!.send(session.id, 'hello')
    await wait(() => host!.open(session.id).state === 'idle' && host!.open(session.id).flags.compactAvailable === true)
    await host!.compactContext(session.id)
    await wait(() => messages().some(m => m.method === 'thread/compact/start'))
    expect(messages().filter(m => m.method === 'turn/start')).toHaveLength(1)
    await wait(() => host!.open(session.id).state === 'idle')
    expect(host!.open(session.id).context?.compacting).toBe(false)
  })
  it('压缩发出去、还没开始就停止：本地立即结束，压缩那一轮开始时补发 turn/interrupt', async () => {
    const { session, messages } = setup(60_000, { env: { FAKE_CODEX_COMPACT_DELAY: '300' } })
    await host!.send(session.id, 'hello')
    await wait(() => host!.open(session.id).state === 'idle' && host!.open(session.id).flags.compactAvailable === true)
    await host!.compactContext(session.id)
    await wait(() => messages().some(m => m.method === 'thread/compact/start'))
    await host!.interrupt(session.id)
    expect(host!.open(session.id).state).toBe('idle')
    await wait(() =>
      messages().some(m => m.method === 'turn/interrupt' && String(m.params?.turnId).startsWith('compact-')),
    )
    expect(host!.open(session.id).context?.compacting).toBe(false)
  })
  it('空闲超时关掉引擎进程后点压缩：不报错，重新拉起会话再压缩', async () => {
    const { session, messages, launches } = setup(50)
    await host!.send(session.id, 'hello')
    await wait(() => host!.open(session.id).state === 'idle' && host!.open(session.id).flags.compactAvailable === true)
    // idleMs=50：进程被关掉后 flags.compactAvailable 还留着，但已经没有活的会话
    await wait(() => messages().some(m => m.method === 'turn/start'))
    await new Promise(r => setTimeout(r, 400))
    expect(host!.open(session.id).flags.compactAvailable).toBe(true)
    const before = launches().length
    await host!.compactContext(session.id)
    await wait(() => messages().some(m => m.method === 'thread/compact/start'))
    expect(launches().length).toBeGreaterThan(before)
    expect(messages().filter(m => m.method === 'turn/start')).toHaveLength(1)
    await wait(() => host!.open(session.id).state === 'idle')
  })
  it('会话还没开始过（没有 compactAvailable）点压缩仍然报错', async () => {
    const { session } = setup()
    await expect(host!.compactContext(session.id)).rejects.toThrow('当前引擎不支持原生压缩')
  })
  it('恢复线程失败（记录还在）：新开线程，把之前的聊天注进去并提示（详情里有 Codex 报的原因），换掉线程 id，之后的消息正常完成', async () => {
    const { session, messages } = setup()
    const failFile = join(root, 'resume-fail')
    await host!.send(session.id, 'first')
    await wait(() => host!.open(session.id).items.some(i => i.kind === 'turn_stats'))
    const oldId = host!.open(session.id).record.engineSessionId
    writeFileSync(failFile, '')
    await new Promise(r => setTimeout(r, 100))
    await host!.send(session.id, 'second')
    await wait(() => host!.open(session.id).items.filter(i => i.kind === 'turn_stats').length === 2)
    expect(messages().some(m => m.method === 'thread/resume')).toBe(true)
    const notices = host!.open(session.id).items.filter(i => i.kind === 'notice')
    expect(notices).toEqual([
      expect.objectContaining({ kind: 'notice', level: 'warn', text: NATIVE_TEXT.resumeLost(1, 'Codex') }),
    ])
    const detail = notices[0].kind === 'notice' ? (notices[0].detail ?? '') : ''
    expect(detail.startsWith('thread/resume: ')).toBe(true)
    expect(detail).toContain('first')
    // 之前那一轮注进了新线程，这一轮自己的话不在回放里
    const injected = messages().filter(m => m.method === 'thread/inject_items')
    expect(injected).toHaveLength(1)
    expect(JSON.stringify(injected[0].params)).toContain('first')
    expect(JSON.stringify(injected[0].params)).not.toContain('second')
    expect(host!.open(session.id).items.some(i => i.kind === 'notice' && /Could not resume/.test(i.text))).toBe(false)
    expect(host!.open(session.id).record.engineSessionId).toBeTruthy()
    expect(host!.open(session.id).record.engineSessionId).not.toBe(oldId)
    rmSync(failFile)
    await host!.send(session.id, 'third')
    await wait(() => host!.open(session.id).items.filter(i => i.kind === 'turn_stats').length === 3)
    expect(host!.open(session.id).state).toBe('idle')
  })
  it('thread/start 和 thread/resume 显式带 modelProvider：自己账号用 config 里的当前 provider，自定义接口是 pixelsky-custom', async () => {
    const providers = (messages: () => { method?: string; params?: Record<string, unknown> }[]) =>
      messages()
        .filter(m => m.method === 'thread/start' || m.method === 'thread/resume')
        .map(m => [m.method, m.params?.modelProvider])
    const own = setup(50, { env: { FAKE_CODEX_PROVIDER: 'openai' } })
    await host!.send(own.session.id, 'one')
    await wait(() => host!.open(own.session.id).items.some(i => i.kind === 'turn_stats'))
    await new Promise(r => setTimeout(r, 150))
    await host!.send(own.session.id, 'two')
    await wait(() => host!.open(own.session.id).items.filter(i => i.kind === 'turn_stats').length === 2)
    expect(providers(own.messages)).toEqual([
      ['thread/start', 'openai'],
      ['thread/resume', 'openai'],
    ])
    await host!.shutdown()
    host = undefined
    const gateway = setup(50, {
      env: { PIXELSKY_CODEX_BASE_URL: 'http://127.0.0.1:9/v1', PIXELSKY_CODEX_TOKEN: 'tok' },
    })
    await host!.update(gateway.session.id, { provider: { id: 'my-api' } })
    await host!.send(gateway.session.id, 'one')
    await wait(() => host!.open(gateway.session.id).items.some(i => i.kind === 'turn_stats'))
    expect(providers(gateway.messages).at(-1)).toEqual(['thread/start', 'pixelsky-custom'])
  })
  it('经网关的线程在 Codex 里改名带上「[像素星空]」前缀，跟着标题改；自己账号的不改名', async () => {
    const names = (messages: () => { method?: string; params?: Record<string, unknown> }[]) =>
      messages()
        .filter(m => m.method === 'thread/name/set')
        .map(m => m.params?.name)
    const own = setup(50, { env: { FAKE_CODEX_PROVIDER: 'openai' } })
    await host!.send(own.session.id, 'one')
    await wait(() => host!.open(own.session.id).items.some(i => i.kind === 'turn_stats'))
    expect(names(own.messages)).toEqual([])
    await host!.shutdown()
    host = undefined

    const gateway = setup(50, {
      env: { PIXELSKY_CODEX_BASE_URL: 'http://127.0.0.1:9/v1', PIXELSKY_CODEX_TOKEN: 'tok' },
    })
    await host!.update(gateway.session.id, { provider: { id: 'my-api' } })
    await host!.send(gateway.session.id, 'hello there')
    await wait(() => names(gateway.messages).length === 1)
    expect(names(gateway.messages)).toEqual(['[像素星空] hello there'])
    // 标题没变：第二轮不再改名
    await host!.send(gateway.session.id, 'again')
    await wait(() => host!.open(gateway.session.id).items.filter(i => i.kind === 'turn_stats').length === 2)
    expect(names(gateway.messages)).toHaveLength(1)
  })
  it('thread/resume 带 modelProvider：关掉进程再发送，resume 里是当前来源', async () => {
    const { session, messages } = setup(50, {
      env: { PIXELSKY_CODEX_BASE_URL: 'http://127.0.0.1:9/v1', PIXELSKY_CODEX_TOKEN: 'tok' },
    })
    await host!.update(session.id, { provider: { id: 'my-api' } })
    await host!.send(session.id, 'one')
    await wait(() => host!.open(session.id).items.some(i => i.kind === 'turn_stats'))
    await new Promise(r => setTimeout(r, 150))
    await host!.send(session.id, 'two')
    await wait(() => host!.open(session.id).items.filter(i => i.kind === 'turn_stats').length === 2)
    const resume = messages().find(m => m.method === 'thread/resume')
    expect(resume?.params?.modelProvider).toBe('pixelsky-custom')
    // 新版 Codex 不让线程换 provider，关进程前不再卸载线程去改回（docs/codex-engine.md §15）
    await host!.shutdown()
    host = undefined
    expect(messages().some(m => m.method === 'thread/unsubscribe')).toBe(false)
  })
  it('线程正被别的进程写着（already has an active writer）：失败代码 resume.live，不改开新线程', async () => {
    const { session, messages } = setup(50, { env: { FAKE_CODEX_LOCKED: '1' } })
    await host!.send(session.id, 'first')
    await wait(() => host!.open(session.id).items.some(i => i.kind === 'turn_stats'))
    const oldId = host!.open(session.id).record.engineSessionId
    await new Promise(r => setTimeout(r, 150))
    const starts = () => messages().filter(m => m.method === 'thread/start').length
    const before = starts()
    await host!.send(session.id, 'second')
    await wait(() => host!.open(session.id).state === 'idle' && host!.open(session.id).queue.some(q => q.error))
    expect(messages().some(m => m.method === 'thread/resume')).toBe(true)
    expect(starts()).toBe(before)
    const queued = host!.open(session.id).queue.find(q => q.error)
    expect(parseCodedError(queued?.error)?.code).toBe('resume.live')
    expect(host!.open(session.id).record.engineSessionId).toBe(oldId)
  })
  it('hands off the same Codex thread to mobile only after its desktop writer lock is released', async () => {
    const lockDir = join(root, 'mobile-locks')
    const { session, messages } = setup(60_000, {
      env: { FAKE_CODEX_LOCK_DIR: lockDir, FAKE_CODEX_EXIT_DELAY_MS: '200' },
    })
    expect(await host!.handoffCodexToMobile(session.id)).toBe('unsupported')
    await host!.send(session.id, 'first')
    await wait(
      () => host!.open(session.id).items.some(i => i.kind === 'turn_stats') && host!.open(session.id).state === 'idle',
    )
    const thread = host!.open(session.id).record.engineSessionId!
    const lock = join(lockDir, thread + '.pid')
    expect(existsSync(lock)).toBe(true)
    expect(await host!.handoffCodexToMobile(session.id)).toBe('released')
    expect(existsSync(lock)).toBe(false)
    expect(host!.open(session.id).record.engineSessionId).toBe(thread)
    writeFileSync(lock, String(process.pid)) // Simulate the phone's official host taking the same lock.
    await host!.send(session.id, 'while the phone owns it')
    await wait(() => host!.open(session.id).queue.some(q => q.error))
    expect(parseCodedError(host!.open(session.id).queue.find(q => q.error)?.error)?.code).toBe('resume.live')
    expect(messages().filter(m => m.method === 'thread/start')).toHaveLength(1)
    expect(messages().filter(m => m.method === 'thread/fork')).toHaveLength(0)
  })

  it('does not interrupt active work to hand a Codex conversation to mobile', async () => {
    const { session, messages } = setup(60_000)
    await host!.send(session.id, '缓停')
    await wait(() => host!.open(session.id).state === 'running' && !!host!.record(session.id)?.engineSessionId)
    expect(await host!.handoffCodexToMobile(session.id)).toBe('busy')
    expect(messages().some(m => m.method === 'turn/interrupt')).toBe(false)
  })

  it('线程刚才被占着、一会儿就放了（占用的进程退了）：重试后接上原线程，不报 resume.live、不开新线程', async () => {
    const { session, messages } = setup(60_000, { env: { FAKE_CODEX_LOCKED: 'once' } })
    await host!.send(session.id, 'first')
    await wait(
      () => host!.open(session.id).state === 'idle' && host!.open(session.id).items.some(i => i.kind === 'turn_stats'),
    )
    const oldId = host!.open(session.id).record.engineSessionId
    expect(host!.releaseSessions([session.id])).toBe(1)
    await host!.send(session.id, 'second')
    await wait(() => host!.open(session.id).items.filter(i => i.kind === 'turn_stats').length === 2)
    expect(host!.open(session.id).queue.some(q => q.error)).toBe(false)
    const resumes = messages().filter(m => m.method === 'thread/resume')
    expect(resumes.map(m => m.params.developerInstructions)).toEqual([desktopResponsePrompt(), desktopResponsePrompt()])
    expect(messages().filter(m => m.method === 'thread/start')).toHaveLength(1)
    expect(host!.open(session.id).record.engineSessionId).toBe(oldId)
  })
  it('一轮跑着时换了模型（D343）：这一轮结束后马上发下一条，新进程等旧进程退完再接线程，不撞 active writer', async () => {
    // 不给重试：只靠「等上一个进程关完」
    resumeRetry.delaysMs = []
    const { session, messages } = setup(5_000, {
      env: {
        PIXELSKY_CODEX_BASE_URL: 'http://127.0.0.1:9/v1',
        PIXELSKY_CODEX_TOKEN: 'tok',
        FAKE_CODEX_LOCK_DIR: join(root, 'locks'),
        FAKE_CODEX_EXIT_DELAY_MS: '600',
      },
    })
    await host!.update(session.id, { provider: { id: 'my-api' } })
    await host!.send(session.id, '慢一点')
    await wait(() => host!.open(session.id).state === 'running')
    await host!.update(session.id, { model: 'fake-codex-2' })
    await wait(() => host!.open(session.id).items.some(i => i.kind === 'turn_stats'))
    // 旧进程这时还在关（关了 stdin 600 毫秒后才退），线程锁还在它手上
    await host!.send(session.id, '二')
    await wait(
      () =>
        host!.open(session.id).items.filter(i => i.kind === 'turn_stats').length === 2 ||
        host!.open(session.id).queue.some(q => q.error),
    )
    expect(host!.open(session.id).queue.find(q => q.error)?.error).toBeUndefined()
    expect(messages().filter(m => m.method === 'thread/resume')).toHaveLength(1)
  })
  it('停止后等原生结束这一轮，不会直接结束进程', async () => {
    const { session, messages, events } = setup()
    await host!.send(session.id, '缓停')
    // 等原生轮次已经开始（有了 turn id），否则停止只会在本地结束
    await wait(() => host!.open(session.id).items.some(i => i.kind === 'assistant'))
    const started = Date.now()
    await host!.interrupt(session.id)
    // 原生约 1 秒后才回 interrupted：停止要等到它结束，而不是 300 毫秒就结束进程
    expect(Date.now() - started).toBeGreaterThanOrEqual(900)
    expect(host!.open(session.id).state).toBe('idle')
    expect(messages().some(m => m.method === 'turn/interrupt')).toBe(true)
    expect(messages().filter(m => m.method === 'thread/start' || m.method === 'thread/resume')).toHaveLength(1)
    expect(
      events.some(e => e.kind === 'session' && e.event.type === 'turn_completed' && e.event.outcome === 'interrupted'),
    ).toBe(true)
  })
  it('turn/start 未返回时停止，返回后对返回的 turn id 补发 turn/interrupt', async () => {
    // 停止后会话空闲，给足时间，让晚到的 turn/start 响应能回到还活着的进程
    const { session, messages, log } = setup(3000)
    await host!.send(session.id, '延迟')
    await wait(() => existsSync(log) && messages().some(m => m.method === 'turn/start'))
    await host!.interrupt(session.id)
    expect(host!.open(session.id).state).toBe('idle')
    await wait(() => messages().some(m => m.method === 'turn/interrupt'))
    expect(messages().find(m => m.method === 'turn/interrupt').params).toEqual({
      threadId: 'fake-thread',
      turnId: 'turn-1',
    })
  })
  it('找不到的审批也发 approval_resolved，不影响真正的审批', async () => {
    const { session, events } = setup()
    await host!.send(session.id, '审批')
    await wait(() => host!.open(session.id).pending.length === 1)
    host!.answer(session.id, 'missing-request', { type: 'deny' })
    expect(
      events.some(
        e => e.kind === 'session' && e.event.type === 'approval_resolved' && e.event.requestId === 'missing-request',
      ),
    ).toBe(true)
    expect(host!.open(session.id).pending).toHaveLength(1)
    host!.answer(session.id, 'approve', { type: 'deny' })
    await wait(() => host!.open(session.id).state === 'idle')
    expect(host!.open(session.id).pending).toEqual([])
  })
  it('子智能体（别的线程）的审批照常弹卡，标题带子智能体', async () => {
    const { session, messages } = setup()
    await host!.send(session.id, '子智能体审批')
    await wait(() => host!.open(session.id).pending.length === 1)
    expect(host!.open(session.id).pending[0]).toMatchObject({
      requestId: 'approve',
      itemId: null,
      title: 'Codex subagent fake-sub command approval',
      command: 'npm test',
    })
    host!.answer(session.id, 'approve', { type: 'allow' })
    await wait(() => host!.open(session.id).state === 'idle')
    expect(messages().find(m => m.id === 'approve' && m.result)?.result).toEqual({ decision: 'accept' })
  })
  it('Codex 版本检查：读不到为 error，低于下限为 outdated，达到下限为 ready', () => {
    expect(codexVersionStatus(null)).toEqual({ status: 'error', message: 'Could not read the Codex version' })
    expect(codexVersionStatus('0.159.9')).toEqual({
      status: 'outdated',
      message: 'Codex is too old (requires 0.160.0 or later). Run npm i -g @openai/codex@latest',
    })
    expect(codexVersionStatus(CODEX_MIN_VERSION)).toEqual({ status: 'ready', message: null })
    expect(codexVersionStatus('0.161.0')).toEqual({ status: 'ready', message: null })
  })
  it('文件 diff 和完整消息更新不重复累计文字，缓存拆分不重叠', () => {
    const items: unknown[] = []
    const translator = new CodexTranslator(e => items.push(e))
    translator.item({ type: 'agentMessage', id: 'one', text: '' }, false)
    translator.delta('item/agentMessage/delta', { itemId: 'one', delta: 'hello' })
    translator.item({ type: 'agentMessage', id: 'one', text: 'hello' }, true)
    expect(translator.items.get('cx-one')).toMatchObject({ text: 'hello' })
    translator.item(
      {
        type: 'fileChange',
        id: 'file',
        changes: [{ path: 'file.ts', kind: { type: 'update' }, diff: '@@\n-old\n+new' }],
      },
      true,
    )
    expect(translator.items.get('cx-file')).toMatchObject({ changes: [{ added: 1, removed: 1 }] })
    expect(
      tokenCounts({ inputTokens: 100, cachedInputTokens: 40, cacheWriteInputTokens: 10, outputTokens: 20 }),
    ).toMatchObject({ input: 50, cacheRead: 40, cacheWrite: 10, output: 20 })
    expect(codexPermission('plan').sandboxPolicy).toEqual({ type: 'readOnly', networkAccess: false })
    // 项目的附加文件夹和工作目录一样可写（docs/ui/multi-root-projects.md §3.3）
    expect(codexPermission('auto', '/w', ['/a', '/b']).sandboxPolicy).toMatchObject({
      writableRoots: ['/w', '/a', '/b'],
    })
  })
  it('压缩上下文：开始带压缩前大小，完成后用下一次用量补上压缩后大小', () => {
    const events: EngineEvent[] = []
    let used: number | null = 120_000
    const translator = new CodexTranslator(
      e => events.push(e),
      () => used,
    )
    translator.item({ type: 'contextCompaction', id: 'c1' }, false)
    expect(translator.items.get('cx-c1')).toMatchObject({ kind: 'compaction', status: 'running', preTokens: 120_000 })
    used = 130_000
    translator.item({ type: 'contextCompaction', id: 'c1' }, true)
    expect(translator.items.get('cx-c1')).toMatchObject({ status: 'completed', preTokens: 120_000, postTokens: null })
    expect(translator.items.get('cx-c1')).toHaveProperty('durationMs', expect.any(Number))
    translator.usage(15_000)
    translator.usage(16_000)
    expect(translator.items.get('cx-c1')).toMatchObject({ postTokens: 15_000 })
  })
  it('插队后旧主轮的子代理还在跑，后到的完成事件更新原卡片，不打断新主轮', async () => {
    const { session, events } = setup(5000, { env: { FAKE_CODEX_ACROSS_TURNS: '1' } })
    await host!.send(session.id, '慢一点')
    await wait(() => host!.open(session.id).runs.agents[0]?.state === 'running')
    const receipt = await host!.send(session.id, { text: '接着做', clientMessageId: 'jump' })
    await host!.runQueuedNow(session.id, receipt.queueId)
    await wait(() => host!.open(session.id).runs.agents[0]?.state === 'completed')
    const snap = host!.open(session.id)
    expect(snap.runs.agents).toMatchObject([{ state: 'completed', toolCalls: 1, toolUseId: 'cx-spawn-a' }])
    expect(snap.subagents[0]?.status).toBe('completed')
    expect(snap.items.filter(i => i.kind === 'tool' && i.name === 'spawn_agent')).toHaveLength(1)
    const updates = events.flatMap(e =>
      e.kind === 'session' && e.event.type === 'runs' ? [e.event.runs.agents[0]] : [],
    )
    expect(updates.some(a => a?.state === 'running' && a.toolCalls === 1)).toBe(true)
    expect(updates.some(a => a?.state === 'interrupted')).toBe(false)
  })
  it('新版子智能体：派出出一张卡并进追踪，发消息不出卡，跑完跨轮也能更新，子线程算工具次数和 token', () => {
    const events: EngineEvent[] = [],
      agents = new Map<string, AgentRun>()
    const first = new CodexTranslator(e => events.push(e), undefined, agents)
    const spawn = {
      type: 'subAgentActivity',
      id: 'call_spawn',
      kind: 'started',
      agentThreadId: 'child-1',
      agentPath: '/root/pattern_api',
      model: 'gpt-x',
    }
    first.item(spawn, false)
    first.item(spawn, true)
    expect(first.items.get('cx-call_spawn')).toMatchObject({
      kind: 'tool',
      tool: 'task',
      title: 'pattern_api',
      status: 'completed',
    })
    expect(agents.get('child-1')).toMatchObject({
      label: 'pattern_api',
      model: 'gpt-x',
      state: 'running',
      toolUseId: 'cx-call_spawn',
    })
    first.item({ type: 'subAgentActivity', id: 'call_msg', kind: 'interacted', agentThreadId: 'child-1' }, true)
    expect(first.items.has('cx-call_msg')).toBe(false)
    first.child('child-1', 'item/completed', { item: { type: 'commandExecution' } })
    first.child('child-1', 'item/completed', { item: { type: 'agentMessage' } })
    first.child('child-1', 'thread/tokenUsage/updated', { tokenUsage: { total: { totalTokens: 1234 } } })
    expect(agents.get('child-1')).toMatchObject({ toolCalls: 1, tokens: 1234 })
    // 下一轮换了翻译器，跑完照样记到原来的追踪上
    const next = new CodexTranslator(e => events.push(e), undefined, agents)
    next.item(
      {
        type: 'subAgentActivity',
        id: 'subagent-completed-child-1',
        kind: 'completed',
        agentThreadId: 'child-1',
        agentPath: '/root/pattern_api',
      },
      true,
    )
    expect(next.items.size).toBe(0)
    expect(agents.get('child-1')).toMatchObject({
      state: 'completed',
      model: 'gpt-x',
      toolUseId: 'cx-call_spawn',
      toolCalls: 1,
    })
    const runs = events.filter(e => e.type === 'runs').at(-1)
    expect(runs).toMatchObject({ runs: { agents: [{ id: 'child-1', state: 'completed' }] } })
  })
  it('追踪只读发给这个子线程的任务和消息，按顺序穿插，半行补齐后再读不重复', async () => {
    const parent = '01a14092-744d-7183-a67e-8a03c58f3578'
    const dir = join(root, 'sessions', '2026', '12', '27')
    mkdirSync(dir, { recursive: true })
    const file = join(dir, `rollout-${parent}.jsonl`)
    const dispatch = (name: string, id: string, message: string, at: number, agent = 'a') =>
      [
        JSON.stringify({
          type: 'response_item',
          payload: { type: 'function_call', name, call_id: id, arguments: JSON.stringify({ message }) },
        }),
        JSON.stringify({
          type: 'event_msg',
          payload: {
            type: 'item_completed',
            started_at_ms: at,
            item: {
              type: 'SubAgentActivity',
              kind: name === 'spawn_agent' ? 'started' : 'interacted',
              id,
              agent_thread_id: agent,
            },
          },
        }),
      ].join('\n') + '\n'
    const follow = dispatch('followup_task', 'c4', '再检查', 50)
    writeFileSync(
      file,
      dispatch('spawn_agent', 'c1', '任务', 10) +
        dispatch('send_message', 'c2', '另一位', 20, 'b') +
        dispatch('send_message', 'c3', '补充', 30) +
        follow.slice(0, -6),
    )
    const first = await codexDispatches(root, parent, 'a')
    expect(first.map(m => m.text)).toEqual(['任务', '补充'])
    appendFileSync(file, follow.slice(-6))
    const sent = await codexDispatches(root, parent, 'a')
    const reply = (id: string, text: string, startedAtMs: number) => ({ type: 'agentMessage', id, text, startedAtMs })
    const thread = {
      turns: [
        {
          items: [
            { type: 'userMessage', id: 'u', content: [{ type: 'text', text: '任务' }] },
            reply('m1', '进展', 20),
            reply('m2', '结果', 40),
          ],
        },
        { items: [reply('m3', '复查结果', 60)] },
      ],
    }
    const items = codexSubagentItems(thread, root, sent)
    expect(items.map(i => 'text' in i && i.text)).toEqual(['任务', '进展', '补充', '结果', '再检查', '复查结果'])
    expect(codexSubagentItems(thread, root, [])[0]).toMatchObject({ kind: 'user', text: '任务' })
  })
  describe('子线程独立更新', () => {
    const parent = '01a14092-744d-7183-a67e-8a03c58f3578'
    const a = '01a14092-744d-7183-a67e-8a03c58f3579'
    const b = '01a14092-744d-7183-a67e-8a03c58f3580'
    function log(id: string, part = 1) {
      const dir = join(root, 'sessions', '2026', '12', '27')
      mkdirSync(dir, { recursive: true })
      return join(dir, `rollout-${part}-${id}.jsonl`)
    }
    function activity(child: string, kind: string, at: number, id = kind) {
      appendFileSync(
        log(parent),
        JSON.stringify({
          type: 'event_msg',
          payload: {
            type: 'item_completed',
            started_at_ms: at,
            item: { type: 'SubAgentActivity', kind, id, agent_thread_id: child },
          },
        }) + '\n',
      )
    }
    const childEvent = (type: string, at: number, turn = 't1') =>
      JSON.stringify({ timestamp: new Date(at).toISOString(), type: 'event_msg', payload: { type, turn_id: turn } }) +
      '\n'
    const tokens = (at: number, n: number) => {
      const counts = { input_tokens: n, output_tokens: 1, cached_input_tokens: 2, cache_write_input_tokens: 3 }
      return JSON.stringify({
        timestamp: new Date(at).toISOString(),
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: { total_token_usage: counts, last_token_usage: counts },
        },
      })
    }
    it('超大工具行跨块和跨轮询时废弃旧的计时起点，下一次输入后恢复', async () => {
      activity(a, 'started', 10)
      const tool = (at: number, output: string) =>
        JSON.stringify({
          timestamp: new Date(at).toISOString(),
          type: 'response_item',
          payload: { type: 'function_call_output', output },
        })
      const big = tool(2000, 'A'.repeat(1024 * 1024 + 16))
      const head = tool(10, '') + '\r\n'
      writeFileSync(log(a), head + big.slice(0, -10))
      expect(loadCodexSubagentUsage(root, parent)).toEqual({})
      appendFileSync(log(a), big.slice(-10) + '\r\n' + tokens(4000, 40))
      expect((await loadCodexSubagentUsageAsync(root, parent))[a]).toMatchObject({ input: 35, last: { ms: null } })
      appendFileSync(log(a), '\n' + tool(5000, '结束') + '\n' + tokens(6500, 50))
      expect(loadCodexSubagentUsage(root, parent)[a].last?.ms).toBe(1500)
    })
    it('UTF-8 跨块、残行补齐、末尾无换行，追加时读入量有界，等长改写、替换、截断和轮转按最新累计', async () => {
      activity(a, 'started', 10)
      const model = JSON.stringify({ type: 'turn_context', payload: { model: '蓝🚀' } })
      const text = '\n' + model + '\r\n' + tokens(4000, 40)
      const split = Buffer.byteLength(text.slice(0, text.indexOf('蓝'))) + 1
      const body = Buffer.concat([Buffer.alloc(1024 * 1024 - split, 32), Buffer.from(text)])
      writeFileSync(log(a), body.subarray(0, -5))
      expect(loadCodexSubagentUsage(root, parent)).toEqual({})
      const before = codexScanStats()
      appendFileSync(log(a), body.subarray(-5))
      expect((await loadCodexSubagentUsageAsync(root, parent))[a]).toEqual(codexChildUsage(text))
      const after = codexScanStats()
      expect(after.bytesRead - before.bytesRead).toBeLessThan(4096)
      expect(loadCodexSubagentUsage(root, parent)[a].model).toBe('蓝🚀')
      expect(codexScanStats().bytesRead).toBe(after.bytesRead)
      const reset = (n: number) => {
        writeFileSync(log(a), tokens(20, n))
        utimesSync(log(a), 1000, 1000)
        expect(loadCodexSubagentUsage(root, parent)[a].input).toBe(n - 5)
      }
      reset(25)
      renameSync(log(a), log(a) + '.old')
      reset(35)
      writeFileSync(log(a), tokens(20, 45))
      expect(loadCodexSubagentUsage(root, parent)[a].input).toBe(40)
      writeFileSync(log(a, 2), tokens(30, 90))
      expect((await loadCodexSubagentUsageAsync(root, parent))[a].input).toBe(85)
    })
    it('关闭增量缓存时同步与异步都会重读文件，不改变累计口径', async () => {
      activity(a, 'started', 10)
      const body = tokens(4000, 40) + '\n' + tokens(5000, 90)
      writeFileSync(log(a), body)
      const baseline = loadCodexSubagentUsage(root, parent)[a]
      const bytes = codexScanStats().bytesRead
      vi.stubEnv('PIXELSKY_CODEX_ROLLOUT_CACHE', '0')
      try {
        expect(loadCodexSubagentUsage(root, parent)[a]).toEqual(baseline)
        expect((await loadCodexSubagentUsageAsync(root, parent))[a]).toEqual(baseline)
        expect(codexScanStats().bytesRead - bytes).toBeGreaterThanOrEqual(2 * Buffer.byteLength(body))
      } finally {
        vi.unstubAllEnvs()
      }
    })
    it('同步、异步共用一个在途读取，取消单个观察者不影响其他人，重写中不提交旧进度', async () => {
      activity(a, 'started', 10)
      writeFileSync(log(a), ' '.repeat(3 * 1024 * 1024) + '\n' + tokens(10, 40))
      const controller = new AbortController()
      const cancelled = loadCodexSubagentUsageAsync(root, parent, controller.signal)
      const other = loadCodexSubagentUsageAsync(root, parent)
      await new Promise<void>(resolve => setImmediate(resolve))
      const bytes = codexScanStats().bytesRead
      controller.abort()
      await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' })
      writeFileSync(log(a), tokens(20, 90))
      expect(loadCodexSubagentUsage(root, parent)[a].input).toBe(85)
      expect((await other)[a].input).toBe(85)
      expect(codexScanStats().bytesRead - bytes).toBeLessThan(1024 * 1024)
      expect(codexScanStats().inFlight).toBe(0)
    })
    it('最后的观察者撤销后不提交半份索引，文件消失不沿用旧数据，重建后能再次追加', async () => {
      activity(a, 'started', 10)
      const body = 'x'.repeat(4 * 1024 * 1024) + '\n' + tokens(10, 40)
      writeFileSync(log(a), body)
      const stop = new AbortController()
      const reading = loadCodexSubagentUsageAsync(root, parent, stop.signal)
      await new Promise<void>(resolve => setImmediate(resolve))
      stop.abort()
      await expect(reading).rejects.toMatchObject({ name: 'AbortError' })
      const before = codexScanStats()
      expect(before.inFlight).toBe(0)
      expect(loadCodexSubagentUsage(root, parent)[a].input).toBe(35)
      expect(codexScanStats().bytesRead - before.bytesRead).toBeGreaterThanOrEqual(Buffer.byteLength(body))
      rmSync(log(a))
      expect(await loadCodexSubagentUsageAsync(root, parent)).toEqual({})
      writeFileSync(log(a), tokens(20, 60))
      expect(loadCodexSubagentUsage(root, parent)[a].input).toBe(55)
      const invalidated = codexScanStats().invalidated
      writeFileSync(log(a), tokens(20, 70) + '\n' + '{}\n'.repeat(100))
      expect(loadCodexSubagentUsage(root, parent)[a].input).toBe(65)
      expect(codexScanStats().invalidated).toBeGreaterThan(invalidated)
    })
    it('残行计入缓存上限，淘汰后完整重建', async () => {
      activity(a, 'started', 10)
      const before = codexScanStats()
      const body = 'x'.repeat(before.partialLimit)
      for (let i = 10; i < 28; i++) writeFileSync(log(a, i), tokens(i, i) + '\n' + body)
      expect((await loadCodexSubagentUsageAsync(root, parent))[a].input).toBe(22)
      const after = codexScanStats()
      expect(after.cacheBytes).toBeLessThanOrEqual(after.cacheLimit)
      expect(after.evicted).toBeGreaterThan(before.evicted)
      expect(loadCodexSubagentUsage(root, parent)[a].input).toBe(22)
    })
    it('终端关闭时第一轮异步读取即使还在继续也不再发布其状态', async () => {
      const { adapter, session } = setup(5000, { env: { CODEX_HOME: root } })
      const record = { ...host!.open(session.id).record, engineSessionId: parent }
      activity(a, 'started', 100)
      appendFileSync(log(parent), 'x'.repeat(3 * 1024 * 1024))
      const first = adapter.tuiRuns(record, 50, true)
      const last = adapter.tuiRuns(record, 50, false)
      expect(await first).toBeNull()
      expect((await last)?.agents[0].state).toBe('interrupted')
    })
    it('纯消息保留完成状态，追加任务以子轮为准，重开和迟到通知不会带回旧结果', async () => {
      activity(a, 'started', 100)
      activity(a, 'completed', 200, 'subagent-completed-t1')
      activity(a, 'interacted', 300)
      writeFileSync(log(a), childEvent('task_started', 110) + childEvent('task_complete', 200))
      const check = async (state: string) => {
        const runs = loadCodexRuns(root, parent)
        expect(runs.agents).toMatchObject([{ state, toolUseId: 'cx-started', startedAt: 100 }])
        expect(await loadCodexRunsAsync(root, parent)).toEqual(runs)
      }
      await check('completed')
      activity(a, 'interacted', 400)
      appendFileSync(log(a), childEvent('task_started', 410, 't2'))
      expect((await loadCodexRunsAsync(root, parent, 50)).agents[0].state).toBe('running')
      await check('interrupted')
      appendFileSync(log(a), childEvent('turn_aborted', 500, 't2'))
      await check('interrupted')
      activity(a, 'completed', 510, 'subagent-completed-t1')
      await check('interrupted')
      activity(a, 'interacted', 600)
      appendFileSync(log(a), childEvent('task_started', 610, 't3') + childEvent('task_complete', 700, 't3'))
      await check('completed')
      expect(loadCodexRuns(root, parent).agents[0].durationMs).toBe(600)
    })
    it('终端轮询在父日志不动时跟进子日志完成、中断和轮转，任务结束后停止检查', async () => {
      const { adapter, session } = setup(5000, { env: { CODEX_HOME: root } })
      const record = { ...host!.open(session.id).record, engineSessionId: parent }
      const poll = async (live = true) => (await adapter.tuiRuns(record, 50, live))?.agents.map(x => x.state)
      activity(a, 'started', 100)
      activity(b, 'started', 110)
      writeFileSync(log(a), childEvent('task_started', 120))
      writeFileSync(log(b), childEvent('task_started', 130))
      expect(await poll()).toEqual(['running', 'running'])
      expect(await poll()).toBeUndefined()
      appendFileSync(log(a), childEvent('token_count', 170))
      expect(await poll()).toBeUndefined()
      appendFileSync(log(a), childEvent('task_complete', 200))
      expect(await poll()).toEqual(['completed', 'running'])
      appendFileSync(log(a), '\n')
      expect(await poll()).toBeUndefined()
      writeFileSync(log(b, 2), childEvent('turn_aborted', 300))
      expect(await poll()).toEqual(['completed', 'interrupted'])
      appendFileSync(log(b, 2), '\n')
      expect(await poll()).toBeUndefined()
      expect(await poll(false)).toEqual(['completed', 'interrupted'])
    })
  })
  it('旧版派发后没等结果就插队，重新打开时用子线程自己的最后一轮确认状态', () => {
    const parent = '01a14092-744d-7183-a67e-8a03c58f3578'
    const child = '01a14092-744d-7183-a67e-8a03c58f3579'
    const dir = join(root, 'sessions', '2026', '12', '27')
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      join(dir, `rollout-${parent}.jsonl`),
      JSON.stringify({
        type: 'event_msg',
        payload: {
          type: 'item_completed',
          started_at_ms: 100,
          item: {
            type: 'CollabAgentToolCall',
            id: 's1',
            tool: 'spawn_agent',
            status: 'completed',
            receiver_thread_ids: [child],
            agents_states: { [child]: 'pending_init' },
            prompt: '任务',
          },
        },
      }),
    )
    const log = join(dir, `rollout-${child}.jsonl`)
    const event = (type: string) => JSON.stringify({ type: 'event_msg', payload: { type } }) + '\n'
    writeFileSync(log, event('task_started') + event('task_complete'))
    expect(loadCodexRuns(root, parent).agents).toMatchObject([
      { state: 'completed', prompt: '任务', toolUseId: 'cx-s1' },
    ])
    appendFileSync(log, event('task_started') + event('turn_aborted'))
    expect(loadCodexRuns(root, parent).agents[0].state).toBe('interrupted')
  })
  it('重新打开会话：从线程的各段 rollout 还原子智能体追踪', () => {
    const thread = '01a14092-744d-7183-a67e-8a03c58f3578',
      at = parseInt(thread.replace(/-/g, '').slice(0, 12), 16)
    const dayDir = (time: number) => {
      const date = new Date(time),
        dir = join(
          root,
          'sessions',
          String(date.getFullYear()),
          String(date.getMonth() + 1).padStart(2, '0'),
          String(date.getDate()).padStart(2, '0'),
        )
      mkdirSync(dir, { recursive: true })
      return dir
    }
    const event = (item: object, started: number) =>
      JSON.stringify({
        type: 'event_msg',
        payload: { type: 'item_completed', thread_id: thread, item, started_at_ms: started },
      })
    const activity = (id: string, kind: string, model: string | null) => ({
      type: 'SubAgentActivity',
      model,
      id,
      kind,
      agent_thread_id: 'child-1',
      agent_path: '/root/pattern_api',
    })
    writeFileSync(
      join(dayDir(at), `rollout-2026-10-16T01-18-22-${thread}.jsonl`),
      [
        JSON.stringify({ type: 'session_meta', payload: { id: thread } }),
        event(activity('call_spawn', 'started', 'gpt-x'), at + 1000),
      ].join('\n'),
    )
    // 隔几天接着跑：另起一段，放在那天的目录
    writeFileSync(
      join(
        dayDir(at + 3 * 86_400_000),
        `rollout-2026-10-19T09-00-00-${thread}_01a14097-8eb8-7691-873b-2c6ad0d11d32.jsonl`,
      ),
      [event(activity('subagent-completed-child-1', 'completed', null), at + 61_000), ''].join('\n'),
    )
    expect(loadCodexRuns(root, thread).agents).toEqual([
      expect.objectContaining({
        id: 'child-1',
        label: 'pattern_api',
        model: 'gpt-x',
        state: 'completed',
        startedAt: at + 1000,
        durationMs: 60_000,
        toolUseId: 'cx-call_spawn',
      }),
    ])
    expect(loadCodexRuns(root, 'not-a-uuid').agents).toEqual([])
  })
  it('重新打开会话：只派出没跑完的子智能体标成已中断，跑完的保持完成', () => {
    const thread = '01a14092-744d-7183-a67e-8a03c58f3579',
      at = parseInt(thread.replace(/-/g, '').slice(0, 12), 16),
      date = new Date(at),
      dir = join(
        root,
        'sessions',
        String(date.getFullYear()),
        String(date.getMonth() + 1).padStart(2, '0'),
        String(date.getDate()).padStart(2, '0'),
      )
    mkdirSync(dir, { recursive: true })
    const event = (id: string, kind: string, child: string, started: number) =>
      JSON.stringify({
        type: 'event_msg',
        payload: {
          type: 'item_completed',
          thread_id: thread,
          item: { type: 'SubAgentActivity', id, kind, agent_thread_id: child, agent_path: '/root/' + child },
          started_at_ms: started,
        },
      })
    writeFileSync(
      join(dir, `rollout-2026-10-16T01-18-22-${thread}.jsonl`),
      [
        event('s1', 'started', 'child-a', at + 1000),
        event('s2', 'started', 'child-b', at + 2000),
        event('c2', 'completed', 'child-b', at + 5000),
      ].join('\n'),
    )
    const agents = loadCodexRuns(root, thread).agents
    expect(agents.find(a => a.id === 'child-a')).toMatchObject({ state: 'interrupted', toolUseId: 'cx-s1' })
    expect(agents.find(a => a.id === 'child-b')).toMatchObject({ state: 'completed', durationMs: 3000 })
  })
  it('collab 调用只有派出（spawnAgent）出派发卡并认领子智能体；等待 / 关闭沿用派出时的卡片，状态跟着子智能体', () => {
    const agents = new Map<string, AgentRun>(),
      translator = new CodexTranslator(() => {}, undefined, agents),
      collab = (id: string, tool: string, status: string, state: string) => ({
        type: 'collabAgentToolCall',
        id,
        tool,
        status,
        prompt: tool === 'spawnAgent' ? '干活' : undefined,
        receiverThreadIds: ['child-1'],
        agentsStates: { 'child-1': { status: state, message: null } },
      })
    translator.item(collab('spawn', 'spawnAgent', 'completed', 'pendingInit'), true)
    translator.item(collab('wait', 'wait', 'completed', 'running'), true)
    translator.item(collab('close', 'closeAgent', 'completed', 'shutdown'), true)
    expect(translator.items.get('cx-spawn')).toMatchObject({ name: 'spawn_agent' })
    expect(translator.items.get('cx-wait')).toMatchObject({ name: 'collabAgentToolCall' })
    expect(translator.items.get('cx-close')).toMatchObject({ name: 'collabAgentToolCall' })
    expect(agents.get('child-1')).toMatchObject({ state: 'shutdown', toolUseId: 'cx-spawn', prompt: '干活' })
  })
  it('重新打开会话：只派出没跑完的子智能体标成已中断，跑完的保持完成', () => {
    const thread = '01a14092-744d-7183-a67e-8a03c58f3579',
      at = parseInt(thread.replace(/-/g, '').slice(0, 12), 16),
      date = new Date(at),
      dir = join(
        root,
        'sessions',
        String(date.getFullYear()),
        String(date.getMonth() + 1).padStart(2, '0'),
        String(date.getDate()).padStart(2, '0'),
      )
    mkdirSync(dir, { recursive: true })
    const event = (id: string, kind: string, child: string, started: number) =>
      JSON.stringify({
        type: 'event_msg',
        payload: {
          type: 'item_completed',
          thread_id: thread,
          item: { type: 'SubAgentActivity', id, kind, agent_thread_id: child, agent_path: '/root/' + child },
          started_at_ms: started,
        },
      })
    writeFileSync(
      join(dir, `rollout-2026-10-16T01-18-22-${thread}.jsonl`),
      [
        event('s1', 'started', 'child-a', at + 1000),
        event('s2', 'started', 'child-b', at + 2000),
        event('c2', 'completed', 'child-b', at + 5000),
      ].join('\n'),
    )
    const agents = loadCodexRuns(root, thread).agents
    expect(agents.find(a => a.id === 'child-a')).toMatchObject({ state: 'interrupted', toolUseId: 'cx-s1' })
    expect(agents.find(a => a.id === 'child-b')).toMatchObject({ state: 'completed', durationMs: 3000 })
  })
  it('子智能体用量：从子线程 rollout 读累计和最后一次请求（累计没变的 token_count 不算），键是子线程 id', () => {
    const thread = '01a14092-744d-7183-a67e-8a03c58f3579',
      child = '01a14092-7450-7183-a67e-8a03c58f3580',
      at = parseInt(thread.replace(/-/g, '').slice(0, 12), 16),
      date = new Date(at),
      dir = join(
        root,
        'sessions',
        String(date.getFullYear()),
        String(date.getMonth() + 1).padStart(2, '0'),
        String(date.getDate()).padStart(2, '0'),
      ),
      iso = (ms: number) => new Date(at + ms).toISOString(),
      usage = (input: number, cached: number, output: number) => ({
        input_tokens: input,
        cached_input_tokens: cached,
        output_tokens: output,
        total_tokens: input + output,
      }),
      tokens = (ms: number, total: object, last: object) =>
        JSON.stringify({
          timestamp: iso(ms),
          type: 'event_msg',
          payload: { type: 'token_count', info: { total_token_usage: total, last_token_usage: last } },
        })
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      join(dir, `rollout-2026-10-16T01-18-22-${thread}.jsonl`),
      JSON.stringify({
        type: 'event_msg',
        payload: {
          type: 'item_completed',
          item: { type: 'SubAgentActivity', id: 's1', kind: 'started', agent_thread_id: child, model: 'gpt-x' },
        },
      }),
    )
    writeFileSync(
      join(dir, `rollout-2026-10-16T01-18-23-${child}.jsonl`),
      [
        JSON.stringify({ timestamp: iso(0), type: 'turn_context', payload: { model: 'gpt-child' } }),
        JSON.stringify({
          timestamp: iso(100),
          type: 'response_item',
          payload: { type: 'message', role: 'user', content: [] },
        }),
        tokens(1100, usage(1000, 600, 50), usage(1000, 600, 50)),
        JSON.stringify({
          timestamp: iso(2000),
          type: 'response_item',
          payload: { type: 'function_call_output', call_id: 'c1', output: 'ok' },
        }),
        tokens(4500, usage(2500, 1800, 80), usage(1500, 1200, 30)),
        // 工具结果后面再报一条累计没变的：不算新的请求
        tokens(4600, usage(2500, 1800, 80), usage(1500, 1200, 30)),
        '{"timestamp":"半行',
      ].join('\n'),
    )
    expect(loadCodexSubagentUsage(root, thread)).toEqual({
      [child]: {
        model: 'gpt-child',
        input: 700,
        output: 80,
        cacheRead: 1800,
        cacheWrite: 0,
        last: { at: at + 4500, model: 'gpt-child', input: 300, output: 30, cacheRead: 1200, cacheWrite: 0, ms: 2500 },
      },
    })
    expect(loadCodexSubagentUsage(root, 'not-a-uuid')).toEqual({})
  })
  it('子线程有动静就记最后动作时间：只有时间在变时最多每 5 秒推一次', () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(1_000_000)
      const agents = new Map<string, AgentRun>(),
        events: unknown[] = [],
        translator = new CodexTranslator(e => events.push(e), undefined, agents)
      translator.item(
        {
          type: 'collabAgentToolCall',
          id: 'spawn',
          tool: 'spawnAgent',
          status: 'completed',
          prompt: '干活',
          receiverThreadIds: ['child-1'],
          agentsStates: { 'child-1': { status: 'running', message: null } },
        },
        true,
      )
      translator.child('child-1', 'item/started', { item: { type: 'reasoning' } })
      expect(agents.get('child-1')?.lastAt).toBe(1_000_000)
      const pushed = events.length
      vi.setSystemTime(1_002_000)
      translator.child('child-1', 'item/started', { item: { type: 'reasoning' } })
      expect(events.length).toBe(pushed)
      translator.child('child-1', 'item/completed', { item: { type: 'commandExecution' } })
      expect(agents.get('child-1')).toMatchObject({ lastAt: 1_002_000, toolCalls: 1 })
      vi.setSystemTime(1_007_500)
      translator.child('child-1', 'item/started', { item: { type: 'reasoning' } })
      expect(agents.get('child-1')?.lastAt).toBe(1_007_500)
    } finally {
      vi.useRealTimers()
    }
  })
  it('collab 调用只有派出（spawnAgent）认领子智能体；等待 / 关闭沿用派出时的卡片，状态跟着子智能体', () => {
    const agents = new Map<string, AgentRun>(),
      translator = new CodexTranslator(() => {}, undefined, agents),
      collab = (id: string, tool: string, status: string, state: string) => ({
        type: 'collabAgentToolCall',
        id,
        tool,
        status,
        prompt: tool === 'spawnAgent' ? '干活' : undefined,
        receiverThreadIds: ['child-1'],
        agentsStates: { 'child-1': { status: state, message: null } },
      })
    translator.item(collab('spawn', 'spawnAgent', 'completed', 'pendingInit'), true)
    translator.item(collab('wait', 'wait', 'completed', 'running'), true)
    translator.item(collab('close', 'closeAgent', 'completed', 'shutdown'), true)
    expect(translator.items.get('cx-spawn')).toMatchObject({ name: 'spawn_agent' })
    expect(translator.items.get('cx-wait')).toMatchObject({ name: 'collabAgentToolCall' })
    expect(translator.items.get('cx-close')).toMatchObject({ name: 'collabAgentToolCall' })
    expect(agents.get('child-1')).toMatchObject({ state: 'shutdown', toolUseId: 'cx-spawn', prompt: '干活' })
  })
  it('计划模式带 Codex 原生计划协作模式，模型提问弹问题卡；切回别的权限时带一次 default', async () => {
    const { session, messages } = setup(50, { permissionMode: 'plan' })
    await host!.send(session.id, '提问')
    await wait(() => host!.open(session.id).pending.length === 1)
    const start = () => messages().filter(m => m.method === 'turn/start')
    // 会话进程声明实验接口（第一条 initialize 是检测引擎时的探测进程）
    expect(
      messages()
        .filter(m => m.method === 'initialize')
        .at(-1)?.params.capabilities,
    ).toEqual({ experimentalApi: true })
    expect(start()[0].params).toMatchObject({
      approvalPolicy: 'on-request',
      sandboxPolicy: { type: 'readOnly' },
      collaborationMode: {
        mode: 'plan',
        settings: { model: 'fake-codex', reasoning_effort: 'high', developer_instructions: null },
      },
    })
    expect(host!.open(session.id).pending[0]).toMatchObject({
      requestId: 'ask',
      kind: 'question',
      questions: [
        {
          id: 'scope',
          question: '先做哪一批？',
          allowOther: true,
          options: [{ label: '只做收尾（推荐）' }, { label: '先补测试' }],
        },
      ],
    })
    host!.answer(session.id, 'ask', { type: 'answer', answers: { '先做哪一批？': '只做收尾（推荐）' } })
    await wait(() => host!.open(session.id).state === 'idle')
    expect(messages().find(m => m.id === 'ask' && m.result)?.result).toEqual({
      answers: { scope: { answers: ['只做收尾（推荐）'] } },
    })
    await host!.update(session.id, { permissionMode: 'edits' })
    await host!.send(session.id, '第二轮')
    await wait(() => host!.open(session.id).state === 'idle' && start().length === 2)
    await host!.send(session.id, '第三轮')
    await wait(() => host!.open(session.id).state === 'idle' && start().length === 3)
    expect(start()[1].params.collaborationMode).toMatchObject({ mode: 'default', settings: { model: 'fake-codex' } })
    expect(start()[2].params.collaborationMode).toBeUndefined()
  })
  it('允许提问时打开 Default 模式提问：启动带开关，第一轮带一次 default 拿提问指令，非计划模式也弹问题卡', async () => {
    const { session, messages, launches } = setup()
    await host!.send(session.id, '提问')
    await wait(() => host!.open(session.id).pending.length === 1)
    expect(launches().at(-1)).toEqual(expect.arrayContaining(['-c', 'features.default_mode_request_user_input=true']))
    const start = () => messages().filter(m => m.method === 'turn/start')
    expect(start()[0].params.collaborationMode).toEqual({
      mode: 'default',
      settings: { model: 'fake-codex', reasoning_effort: 'high', developer_instructions: null },
    })
    expect(host!.open(session.id).pending[0]).toMatchObject({ kind: 'question', questions: [{ id: 'scope' }] })
    host!.answer(session.id, 'ask', { type: 'answer', answers: { '先做哪一批？': '先补测试' } })
    await wait(() => host!.open(session.id).state === 'idle')
    await host!.send(session.id, '第二轮')
    await wait(() => host!.open(session.id).state === 'idle' && start().length === 2)
    expect(start()[1].params.collaborationMode).toBeUndefined()
  })
  it('不允许提问时不开 Default 模式提问，也不带协作模式', async () => {
    const { session, messages, launches } = setup(50, { askQuestions: false })
    await host!.send(session.id, '提问')
    await wait(() => host!.open(session.id).state === 'idle')
    expect(host!.open(session.id).pending).toHaveLength(0)
    expect(launches().at(-1)!.join(' ')).not.toContain('default_mode_request_user_input')
    expect(messages().find(m => m.method === 'turn/start')?.params.collaborationMode).toBeUndefined()
  })
  describe('Default 模式提问的协作模式', () => {
    type Messages = ReturnType<typeof setup>['messages']
    const turns = (messages: Messages) => messages().filter(m => m.method === 'turn/start')
    /** 发一轮，等到这一轮结束（累计第 count 个 turn/start 之后回到空闲） */
    const send = async (id: string, text: string, count: number, messages: Messages) => {
      await host!.send(id, text)
      await wait(() => host!.open(id).state === 'idle' && turns(messages).length === count)
    }
    it('推理强度跟随引擎配置时第一轮带线程报的强度，不带 null 冲掉 config.toml 里的', async () => {
      const { session, messages } = setup(10_000, {
        effort: null,
        env: { FAKE_CODEX_THREAD_EFFORT: 'xhigh', FAKE_CODEX_THREAD_MODEL: 'fake-codex' },
      })
      await send(session.id, '第一轮', 1, messages)
      expect(turns(messages)[0].params.collaborationMode).toEqual({
        mode: 'default',
        settings: { model: 'fake-codex', reasoning_effort: 'xhigh', developer_instructions: null },
      })
      expect(turns(messages)[0].params.effort).toBeUndefined()
    })
    it('强度不知道（线程没报、会话也没选）且模型有强度可选时不带 default；计划模式照旧带 null', async () => {
      const { session, messages } = setup(10_000, { effort: null })
      await send(session.id, '第一轮', 1, messages)
      expect(turns(messages)[0].params.collaborationMode).toBeUndefined()
      await host!.update(session.id, { permissionMode: 'plan' })
      await send(session.id, '计划', 2, messages)
      expect(turns(messages)[1].params.collaborationMode).toEqual({
        mode: 'plan',
        settings: { model: 'fake-codex', reasoning_effort: null, developer_instructions: null },
      })
    })
    it('模型不知道时不带 default（也不报错）；线程报了模型就用它', async () => {
      const unknown = setup(10_000, {
        model: null,
        env: { FAKE_CODEX_NO_MODEL: '1', FAKE_CODEX_THREAD_EFFORT: 'high' },
      })
      await send(unknown.session.id, '第一轮', 1, unknown.messages)
      expect(turns(unknown.messages)[0].params.collaborationMode).toBeUndefined()
      expect(turns(unknown.messages)[0].params.model).toBeUndefined()
      await fresh()
      const reported = setup(10_000, {
        model: null,
        env: { FAKE_CODEX_NO_MODEL: '1', FAKE_CODEX_THREAD_MODEL: 'fake-plain', FAKE_CODEX_THREAD_EFFORT: 'high' },
      })
      await send(reported.session.id, '第一轮', 1, reported.messages)
      expect(turns(reported.messages)[0].params.collaborationMode).toMatchObject({
        mode: 'default',
        settings: { model: 'fake-plain', reasoning_effort: 'high' },
      })
    })
    it('中途换模型或推理强度：带过 default 之后换了就重新带，没换不重复带', async () => {
      const { session, messages } = setup(10_000)
      await send(session.id, '第一轮', 1, messages)
      await send(session.id, '没换', 2, messages)
      expect(turns(messages)[1].params.collaborationMode).toBeUndefined()
      await host!.update(session.id, { effort: 'low' })
      await send(session.id, '换强度', 3, messages)
      expect(turns(messages)[2].params).toMatchObject({
        effort: 'low',
        collaborationMode: { mode: 'default', settings: { model: 'fake-codex', reasoning_effort: 'low' } },
      })
      await send(session.id, '又没换', 4, messages)
      expect(turns(messages)[3].params.collaborationMode).toBeUndefined()
      await host!.update(session.id, { model: 'fake-plain', effort: 'high' })
      await send(session.id, '换模型', 5, messages)
      expect(turns(messages)[4].params).toMatchObject({
        model: 'fake-plain',
        collaborationMode: { mode: 'default', settings: { model: 'fake-plain', reasoning_effort: 'high' } },
      })
    })
    it('跟随引擎默认的会话换回默认强度时，用线程报的强度重新带', async () => {
      const { session, messages } = setup(10_000, {
        env: { FAKE_CODEX_THREAD_EFFORT: 'xhigh', FAKE_CODEX_THREAD_MODEL: 'fake-codex' },
      })
      await send(session.id, '第一轮', 1, messages)
      expect(turns(messages)[0].params.collaborationMode).toMatchObject({ settings: { reasoning_effort: 'high' } })
      await host!.update(session.id, { effort: null })
      await send(session.id, '换回默认', 2, messages)
      expect(turns(messages)[1].params.collaborationMode).toMatchObject({
        mode: 'default',
        settings: { reasoning_effort: 'xhigh' },
      })
    })
    it('turn/start 被拒绝时不记已带过：下一轮照样带 default', async () => {
      const failFile = join(root, 'turn-fail')
      const { session, messages } = setup(10_000, { env: { FAKE_CODEX_TURN_FAIL_FILE: failFile } })
      writeFileSync(failFile, '')
      await host!.send(session.id, '被拒绝')
      await wait(() => !existsSync(failFile) && host!.open(session.id).state === 'idle')
      expect(turns(messages)).toHaveLength(1)
      await send(session.id, '第二轮', 2, messages)
      expect(turns(messages)[0].params.collaborationMode).toMatchObject({ mode: 'default' })
      expect(turns(messages)[1].params.collaborationMode).toMatchObject({ mode: 'default' })
      await send(session.id, '第三轮', 3, messages)
      expect(turns(messages)[2].params.collaborationMode).toBeUndefined()
    })
    it('恢复线程：报的是计划模式就在需要时切回 default；报的是 default 照样带一次提问指令', async () => {
      const resumed = async (collab: unknown, opts: Parameters<typeof setup>[1] = {}) => {
        const { session, messages } = setup(50, {
          ...opts,
          env: { FAKE_CODEX_RESUME_COLLAB: JSON.stringify(collab), ...opts.env },
        })
        await send(session.id, '第一轮', 1, messages)
        // 空闲后进程退出，下一轮 thread/resume 接着原线程
        await new Promise(r => setTimeout(r, 200))
        await host!.update(session.id, { permissionMode: 'edits' })
        await send(session.id, '第二轮', 2, messages)
        expect(messages().some(m => m.method === 'thread/resume')).toBe(true)
        return turns(messages)[1].params.collaborationMode
      }
      const plan = { mode: 'plan', settings: { model: 'fake-codex', reasoning_effort: 'high' } }
      expect(await resumed(plan, { askQuestions: false })).toMatchObject({
        mode: 'default',
        settings: { model: 'fake-codex' },
      })
      await fresh()
      const held = { mode: 'default', settings: { model: 'fake-codex', reasoning_effort: 'high' } }
      expect(await resumed(held)).toMatchObject({ mode: 'default', settings: { reasoning_effort: 'high' } })
      await fresh()
      // 没开提问：线程里已有的 default 和现在一致就不带
      expect(await resumed(held, { askQuestions: false })).toBeUndefined()
    })
    it('恢复线程时线程里留着 default：没开提问也要在中途换模型后重新带，免得被旧的覆盖', async () => {
      const held = { mode: 'default', settings: { model: 'fake-codex', reasoning_effort: 'high' } }
      const { session, messages } = setup(50, {
        askQuestions: false,
        env: { FAKE_CODEX_RESUME_COLLAB: JSON.stringify(held) },
      })
      await send(session.id, '第一轮', 1, messages)
      await new Promise(r => setTimeout(r, 200))
      await host!.update(session.id, { model: 'fake-plain' })
      await send(session.id, '第二轮', 2, messages)
      expect(turns(messages)[1].params.collaborationMode).toMatchObject({
        mode: 'default',
        settings: { model: 'fake-plain', reasoning_effort: 'high' },
      })
    })
  })
  describe('Default 模式提问开关的兼容', () => {
    const flag = 'features.default_mode_request_user_input=true'
    const finish = async (session: { id: string }) => {
      await host!.send(session.id, '第一轮')
      await wait(() => host!.open(session.id).state === 'idle')
    }
    const codexWarnings = async () => (await host!.engines()).find(e => e.id === 'codex')!.configWarnings
    const notices = (id: string) => host!.open(id).items.filter(i => i.kind === 'notice')
    it('版本太老（读到的版本低于开关出现的版本）不带开关，也不带 default；读不到版本或够新照常带', async () => {
      expect(defaultModeAskSupported('0.109.0')).toBe(false)
      expect(defaultModeAskSupported('0.110.0')).toBe(true)
      expect(defaultModeAskSupported(CODEX_MIN_VERSION)).toBe(true)
      expect(defaultModeAskSupported(null)).toBe(true)
      const old = setup(50, { launch: { version: '0.109.0' } })
      await finish(old.session)
      expect(old.launches().flat()).not.toContain(flag)
      expect(old.messages().find(m => m.method === 'turn/start')?.params.collaborationMode).toBeUndefined()
      await fresh()
      const recent = setup(50, { launch: { version: '0.162.1' } })
      await finish(recent.session)
      expect(recent.launches().flat()).toContain(flag)
      expect(recent.messages().find(m => m.method === 'turn/start')?.params.collaborationMode).toMatchObject({
        mode: 'default',
      })
    })
    it('Codex 带着开关起不来：不带开关重试一次，这一轮正常完成、不带 default，之后重连也不再带开关', async () => {
      const { session, messages, launches } = setup(50, { env: { FAKE_CODEX_REJECT_ASK: '1' } })
      await finish(session)
      expect(launches().filter(args => args.includes(flag))).toHaveLength(1)
      expect(launches().at(-1)).not.toContain(flag)
      expect(host!.open(session.id).items.some(i => i.kind === 'turn_stats')).toBe(true)
      expect(notices(session.id)).toEqual([])
      expect(messages().find(m => m.method === 'turn/start')?.params.collaborationMode).toBeUndefined()
      // 空闲后进程退出，再发一轮重新启动（新会话对象，靠适配器记着）：不再带开关，共 4 次启动：检测探测、带开关、重试、第二轮
      await new Promise(r => setTimeout(r, 200))
      await host!.send(session.id, '第二轮')
      await wait(() => host!.open(session.id).items.filter(i => i.kind === 'turn_stats').length === 2)
      expect(launches().filter(args => args.includes(flag))).toHaveLength(1)
      expect(launches()).toHaveLength(4)
    })
    it('开关带来的警告整条去掉（包括开头带换行的），不进对话也不进设置里的配置提示', async () => {
      for (const kind of ['features', 'features-newline', 'ignored']) {
        const { session } = setup(50, { env: { FAKE_CODEX_ASK_WARNING: kind } })
        await finish(session)
        expect(notices(session.id), kind).toEqual([])
        expect(await codexWarnings(), kind).toBeUndefined()
        await fresh()
      }
    })
    it('不认识的设置项警告里只去掉开关那一行并减掉个数，用户自己的那条照常留着', async () => {
      const { session } = setup(50, { env: { FAKE_CODEX_ASK_WARNING: 'ignored-mixed' } })
      await finish(session)
      expect(await codexWarnings()).toEqual([
        'Codex is ignoring 1 unrecognized configuration setting. Check for typos or deprecated settings.\n' +
          '  user (config.toml): `disable_response_storage` is ignored.',
      ])
    })
    it('用户自己的 config.toml 或启动参数也开了同一个功能：警告原样留着', async () => {
      const warning = /^Under-development features enabled: default_mode_request_user_input\./
      const userConfig = setup(50, { env: { FAKE_CODEX_ASK_WARNING: 'features', FAKE_CODEX_USER_ASK: '1' } })
      await finish(userConfig.session)
      expect(await codexWarnings()).toEqual([expect.stringMatching(warning)])
      await fresh()
      const viaArgs = setup(50, {
        env: { FAKE_CODEX_ASK_WARNING: 'features' },
        launch: { args: ['-c', flag] },
      })
      await finish(viaArgs.session)
      expect(await codexWarnings()).toEqual([expect.stringMatching(warning)])
    })
  })
  it('配置类警告去掉像素星空自己打开的 Default 模式提问；只剩它时不报；不是我们加的原样留着', () => {
    const tail = ' Under-development features are incomplete and may behave unpredictably.'
    const only = `Under-development features enabled: default_mode_request_user_input.${tail}`
    expect(withoutOwnFeatures(only, true)).toBe(null)
    expect(withoutOwnFeatures(`\n${only}`, true)).toBe(null)
    expect(withoutOwnFeatures(only, false)).toBe(only)
    expect(
      withoutOwnFeatures(`Under-development features enabled: memories, default_mode_request_user_input.${tail}`, true),
    ).toBe(`Under-development features enabled: memories.${tail}`)
    // 开头的空白和 isQuietWarning 一样先去掉
    expect(withoutOwnFeatures(`\n  Under-development features enabled: memories.${tail}`, true)).toBe(
      `Under-development features enabled: memories.${tail}`,
    )
    expect(withoutOwnFeatures('Model metadata for `x` not found.', true)).toBe('Model metadata for `x` not found.')
    const own = '  session-flags: `features.default_mode_request_user_input` is ignored.'
    const user = '  user (config.toml): `x` is ignored.'
    const head = (n: number) => `Codex is ignoring ${n} unrecognized configuration setting${n === 1 ? '' : 's'}. Check.`
    expect(withoutOwnFeatures(`${head(1)}\n${own}`, true)).toBe(null)
    expect(withoutOwnFeatures(`\n${head(1)}\n${own}`, true)).toBe(null)
    expect(withoutOwnFeatures(`${head(1)}\n${own}`, false)).toBe(`${head(1)}\n${own}`)
    expect(withoutOwnFeatures(`${head(2)}\n${own}\n${user}`, true)).toBe(`${head(1)}\n${user}`)
    expect(withoutOwnFeatures(`${head(3)}\n${own}\n${user}\n${user}`, true)).toBe(`${head(2)}\n${user}\n${user}`)
    // 没有指向开关的行就原样留着
    expect(withoutOwnFeatures(`${head(1)}\n${user}`, true)).toBe(`${head(1)}\n${user}`)
  })
  it('Fast：自己的 openai 登录且模型有 priority 档位时每轮写明档位；换到没有档位的模型也能开，只提示可能不生效', async () => {
    const { session, messages } = setup(50, { env: { FAKE_CODEX_PROVIDER: 'openai' } })
    await host!.update(session.id, { fast: true })
    await host!.send(session.id, '快')
    await wait(() => host!.open(session.id).state === 'idle')
    expect(host!.open(session.id).flags).toMatchObject({ fastAvailable: true, fastState: 'on', fastBlocked: null })
    const start = () => messages().filter(m => m.method === 'turn/start')
    expect(start()[0].params.serviceTier).toBe('priority')
    expect(start()[0].params.collaborationMode).toMatchObject({ mode: 'default' })
    await host!.update(session.id, { fast: false })
    await host!.send(session.id, '慢一点')
    await wait(() => host!.open(session.id).state === 'idle' && start().length === 2)
    expect(start()[1].params.serviceTier).toBe('default')
    await host!.update(session.id, { fast: true, model: 'fake-plain' })
    await wait(() => host!.open(session.id).flags.fastBlocked === 'codex_no_tier')
    expect(host!.open(session.id).flags).toMatchObject({ fastAvailable: true, fastState: 'on' })
    expect(host!.open(session.id).record.fast).toBe(true)
    await host!.send(session.id, '没有档位的模型')
    await wait(() => host!.open(session.id).state === 'idle' && start().length === 3)
    expect(start()[2].params.serviceTier).toBe('priority')
    // 没有档位的模型关掉也写明 default：Codex 把档位记在线程上，不写就一直走 priority
    await host!.update(session.id, { fast: false })
    await host!.send(session.id, '关掉')
    await wait(() => host!.open(session.id).state === 'idle' && start().length === 4)
    expect(start()[3].params.serviceTier).toBe('default')
  })
  it('Fast：改开关时同步线程记着的档位（压缩、目标模式不经过 turn/start），开线程也带，没变不重复发', async () => {
    const { session, messages } = setup(50, { env: { FAKE_CODEX_PROVIDER: 'openai' } })
    const sync = () => messages().filter(m => m.method === 'thread/settings/update')
    await host!.update(session.id, { fast: true })
    await host!.send(session.id, '开线程')
    await wait(() => host!.open(session.id).state === 'idle')
    expect(messages().find(m => m.method === 'thread/start')?.params.serviceTier).toBe('priority')
    // 派发消息时同样的值不重发，线程还没开时也不发
    expect(sync()).toHaveLength(0)
    await host!.update(session.id, { fast: false })
    await wait(() => sync().length === 1)
    expect(sync()[0].params).toMatchObject({ serviceTier: 'default' })
    await host!.send(session.id, '下一条')
    await wait(() => messages().filter(m => m.method === 'turn/start').length === 2)
    await wait(() => host!.open(session.id).state === 'idle')
    expect(sync()).toHaveLength(1)
    // 这个版本没有这个方法（假引擎就是报未知方法）也不影响会话
    await host!.update(session.id, { fast: true })
    await wait(() => sync().length === 2)
    expect(sync()[1].params).toMatchObject({ serviceTier: 'priority' })
    expect(host!.open(session.id).record.fast).toBe(true)
  })
  const ULTRA = {
    FAKE_CODEX_PROVIDER: 'openai',
    FAKE_CODEX_ULTRAFAST: '1',
    FAKE_CODEX_ACCOUNT: JSON.stringify({ account: { type: 'chatgpt', email: 'a@example.com', planType: 'pro' } }),
  }
  const notices = (id: string) => host!.open(id).items.filter(i => i.kind === 'notice' && i.text.includes('Ultrafast'))
  it('Ultrafast：官方登录且目录列了才发 ultrafast，关 Fast 一起关，不记成默认', async () => {
    const { session, messages } = setup(50, { env: ULTRA })
    const start = () => messages().filter(m => m.method === 'turn/start')
    await host!.update(session.id, { fast: true, ultrafast: true })
    await host!.send(session.id, '开线程')
    await wait(() => host!.open(session.id).state === 'idle')
    expect(messages().find(m => m.method === 'thread/start')?.params.serviceTier).toBe('ultrafast')
    expect(start()[0].params.serviceTier).toBe('ultrafast')
    expect(notices(session.id)).toHaveLength(0)
    expect(host!.defaults()).not.toHaveProperty('ultrafast')
    // 手机、恢复默认只发 fast: false
    await host!.update(session.id, { fast: false })
    expect(host!.open(session.id).record.ultrafast).toBe(false)
    await host!.send(session.id, '下一条')
    await wait(() => start().length === 2 && host!.open(session.id).state === 'idle')
    expect(start()[1].params.serviceTier).toBe('default')
  })
  it('Ultrafast：API Key 登录不发，退回 Fast 并提示', async () => {
    const { FAKE_CODEX_ACCOUNT: _account, ...apiKey } = ULTRA
    const { session, messages } = setup(50, { env: apiKey })
    await host!.update(session.id, { fast: true, ultrafast: true })
    await host!.send(session.id, '开线程')
    await wait(() => host!.open(session.id).state === 'idle')
    expect(messages().find(m => m.method === 'turn/start')?.params.serviceTier).toBe('priority')
    const shown = host!.open(session.id)
    expect(shown.record).toMatchObject({ fast: true, ultrafast: false })
    expect(notices(session.id)).toHaveLength(1)
  })
  it('读账号超时：对话照常发出，Ultrafast 这次按 Fast 发，设置不动', async () => {
    const { FAKE_CODEX_ACCOUNT: _account, ...rest } = ULTRA
    const { session, messages, log } = setup(50, {
      env: { ...rest, FAKE_CODEX_ACCOUNT_ERROR: 'workspace routing discovery timed out' },
    })
    await host!.update(session.id, { fast: true, ultrafast: true })
    await host!.send(session.id, '开线程')
    await wait(() => existsSync(log) && messages().some(m => m.method === 'turn/start'))
    await wait(() => host!.open(session.id).state === 'idle')
    // 检测和启动各读一次，检测里读失败不再读第二次
    expect(messages().filter(m => m.method === 'account/read')).toHaveLength(2)
    expect(messages().find(m => m.method === 'turn/start')?.params.serviceTier).toBe('priority')
    const shown = host!.open(session.id)
    expect(shown.record).toMatchObject({ fast: true, ultrafast: true })
    expect(notices(session.id)).toHaveLength(0)
    expect(shown.items.some(i => i.kind === 'notice' && i.level === 'error')).toBe(false)
  })
  it('启动时路由超时：重启进程重试一次就能发出；还超时才报错，换成看得懂的提示', async () => {
    const fails = join(root, 'routing-fail')
    writeFileSync(fails, '1')
    const once = setup(50, { env: { FAKE_CODEX_ROUTING_FAIL_FILE: fails } })
    await host!.send(once.session.id, '第一条')
    await wait(
      () =>
        existsSync(once.log) &&
        readFileSync(fails, 'utf8') === '0' &&
        once.messages().some(m => m.method === 'turn/start'),
    )
    await wait(() => host!.open(once.session.id).state === 'idle')
    expect(once.messages().filter(m => m.method === 'thread/start')).toHaveLength(2)
    expect(once.messages().filter(m => m.method === 'turn/start')).toHaveLength(1)
    expect(host!.open(once.session.id).items.some(i => i.kind === 'notice' && i.level === 'error')).toBe(false)
    writeFileSync(fails, '5')
    const twice = host!.createSession({
      projectId: once.session.projectId,
      engine: 'codex',
      model: 'fake-codex',
      effort: 'high',
      permissionMode: 'ask',
    })
    await host!.send(twice.id, '第二条')
    const errors = () => host!.open(twice.id).items.filter(i => i.kind === 'notice' && i.level === 'error')
    await wait(() => errors().length > 0)
    expect(readFileSync(fails, 'utf8')).toBe('3')
    expect(errors().map(i => (i as { text: string }).text)).toEqual([
      'Timed out connecting to ChatGPT. Check your network or proxy and try again',
    ])
  })
  it('Ultrafast：换到没有这一档的模型退回 Fast，换回来不悄悄恢复', async () => {
    const { session, messages } = setup(50, { env: ULTRA })
    const start = () => messages().filter(m => m.method === 'turn/start')
    await host!.update(session.id, { fast: true, ultrafast: true })
    await host!.send(session.id, '开线程')
    await wait(() => host!.open(session.id).state === 'idle')
    await host!.update(session.id, { model: 'fake-plain' })
    expect(host!.open(session.id).record).toMatchObject({ fast: true, ultrafast: false })
    expect(notices(session.id)).toHaveLength(1)
    await host!.update(session.id, { model: 'fake-codex' })
    await host!.send(session.id, '换回来')
    await wait(() => start().length === 2 && host!.open(session.id).state === 'idle')
    expect(start()[1].params.serviceTier).toBe('priority')
  })
  describe('输入预测（docs/ui/codex-input-prediction.md）', () => {
    const predictLog = () => join(root, 'predict.jsonl')
    const predictions = (): Record<string, any>[] =>
      existsSync(predictLog())
        ? readFileSync(predictLog(), 'utf8')
            .trim()
            .split('\n')
            .map(line => JSON.parse(line))
        : []
    const suggestion = (id: string) => host!.open(id).suggestion ?? null

    it('关着（默认）：一轮结束后不分叉、不预测', async () => {
      const { session } = setup(50, { env: { FAKE_CODEX_PREDICT_LOG: predictLog() } })
      await host!.send(session.id, '你好')
      await wait(() => host!.open(session.id).state === 'idle')
      await new Promise(r => setTimeout(r, 120))
      expect(predictions()).toEqual([])
      expect(suggestion(session.id)).toBeNull()
    })

    it('开着：一轮正常结束后在同一进程里用预测模式分叉，回来的那句成为输入建议；发新消息时清掉', async () => {
      const { session } = setup(500, {
        env: { FAKE_CODEX_PREDICT_LOG: predictLog(), FAKE_CODEX_PREDICTION: '「下一步：跑一遍测试」' },
        launch: { inputPrediction: 'same' },
      })
      await host!.send(session.id, '你好')
      await wait(() => suggestion(session.id) !== null)
      expect(suggestion(session.id)).toBe('下一步：跑一遍测试')
      const [fork, turn] = predictions()
      // 预测模式不能带配置覆盖：只有线程、临时、不带轮次
      expect(fork.fork).toEqual({
        threadId: expect.any(String),
        ephemeral: true,
        excludeTurns: true,
        experimentalPredictionMode: true,
      })
      // 分叉沿用会话的协作模式，它优先于外层的模型 / 强度：显式带默认模式，写上预测用的模型和 low
      expect(turn.turn).toMatchObject({
        effort: 'low',
        approvalPolicy: 'never',
        sandboxPolicy: { type: 'readOnly' },
        model: 'fake-codex',
        collaborationMode: { mode: 'default', settings: { model: 'fake-codex', reasoning_effort: 'low' } },
      })
      await host!.send(session.id, '第二条')
      expect(suggestion(session.id)).toBeNull()
    })

    it('预测慢、新一轮先开始了：停掉预测，晚回来的那句不显示', async () => {
      const { session } = setup(500, {
        env: { FAKE_CODEX_PREDICT_LOG: predictLog(), FAKE_CODEX_PREDICT_MS: '400' },
        launch: { inputPrediction: 'same' },
      })
      await host!.send(session.id, '你好')
      await wait(() => predictions().some(p => p.turn))
      await host!.send(session.id, '第二条')
      await wait(() => host!.open(session.id).state === 'idle' && predictions().some(p => p.interrupt))
      // 第一次预测被停掉，它那句没显示；第二轮结束后的新预测还在跑（400ms）
      expect(suggestion(session.id)).toBeNull()
      await new Promise(r => setTimeout(r, 450))
      expect(predictions().filter(p => p.interrupt)).toHaveLength(1)
      expect(predictions().filter(p => p.turn)).toHaveLength(2)
    })

    it('Codex 不认预测模式：退回普通临时分叉（只读、不审批）；空回答不显示', async () => {
      const { session } = setup(500, {
        env: { FAKE_CODEX_PREDICT_LOG: predictLog(), FAKE_CODEX_NO_PREDICTION: '1', FAKE_CODEX_PREDICTION: '  ' },
        launch: { inputPrediction: 'same' },
      })
      await host!.send(session.id, '你好')
      await wait(() => predictions().some(p => p.turn))
      expect(predictions()[0].fork).toMatchObject({ approvalPolicy: 'never', sandbox: 'read-only', ephemeral: true })
      expect(predictions()[0].fork.experimentalPredictionMode).toBeUndefined()
      await new Promise(r => setTimeout(r, 120))
      expect(suggestion(session.id)).toBeNull()
    })

    it('清理预测的话：去掉首尾引号和空白，空的是 null，过长截断', () => {
      expect(cleanPrediction('  "跑一遍测试"  ')).toBe('跑一遍测试')
      expect(cleanPrediction(' \n ')).toBeNull()
      expect(cleanPrediction('x'.repeat(400))).toHaveLength(300)
    })
  })

  it('子智能体指定了模型 / 强度：启动带 agents.default_subagent_*，主会话的模型不变；没指定时不带', async () => {
    const { session, messages, launches } = setup(50, {
      launch: { subagentModel: 'fake-plain', subagentEffort: 'low' },
    })
    await host!.send(session.id, '派活')
    await wait(() => host!.open(session.id).state === 'idle')
    expect(launches().at(-1)).toEqual(
      expect.arrayContaining([
        '-c',
        'agents.default_subagent_model="fake-plain"',
        '-c',
        'agents.default_subagent_reasoning_effort="low"',
      ]),
    )
    expect(messages().find(m => m.method === 'thread/start')?.params.model).toBe('fake-codex')
    await host!.shutdown()
    host = undefined
    const plain = setup(50)
    await host!.send(plain.session.id, '派活')
    await wait(() => host!.open(plain.session.id).state === 'idle')
    expect(plain.launches().at(-1)!.join(' ')).not.toContain('default_subagent')
    // 自有登录、目录里没有这个模型（设置页的下拉合并了别的来源）：不带，提示一次
    await host!.shutdown()
    host = undefined
    const missing = setup(50, { launch: { subagentModel: 'fake-mini', subagentEffort: 'low' } })
    await host!.send(missing.session.id, '派活')
    await wait(() => host!.open(missing.session.id).state === 'idle')
    expect(missing.launches().at(-1)!.join(' ')).not.toContain('default_subagent')
    expect(
      host!
        .open(missing.session.id)
        .items.some(i => i.kind === 'notice' && i.text.includes('fake-mini 不在这条线路里')),
    ).toBe(true)
    // 经网关（自定义接口 / 平台）、线路里没有这个模型（docs/ui/codex-subagent-model.md §10）：不带，会话里提示一次
    await host!.shutdown()
    host = undefined
    const gateway = setup(50, {
      env: {
        PIXELSKY_CODEX_BASE_URL: 'http://127.0.0.1:9/v1',
        PIXELSKY_CODEX_TOKEN: 'tok',
        PIXELSKY_CODEX_ROUTE_MODELS: JSON.stringify(['fake-codex']),
      },
      launch: { subagentModel: 'fake-mini', subagentEffort: 'low' },
    })
    await host!.update(gateway.session.id, { provider: { id: 'my-api' } })
    await host!.send(gateway.session.id, '派活')
    await wait(() => host!.open(gateway.session.id).state === 'idle')
    expect(gateway.launches().at(-1)!.join(' ')).not.toContain('default_subagent')
    const skipped = () =>
      host!.open(gateway.session.id).items.filter(i => i.kind === 'notice' && i.text.includes('不在这条线路里'))
    expect(skipped()).toHaveLength(1)
    expect(skipped()[0]).toMatchObject({ level: 'info', text: expect.stringContaining('fake-mini') })
    await host!.send(gateway.session.id, '再派一次')
    await wait(() => host!.open(gateway.session.id).state === 'idle')
    expect(skipped()).toHaveLength(1)
  })
  it('经网关、线路里有指定的子智能体模型：照样带上（docs/ui/codex-subagent-model.md §10）', async () => {
    const { session, launches } = setup(50, {
      env: {
        PIXELSKY_CODEX_BASE_URL: 'http://127.0.0.1:9/v1',
        PIXELSKY_CODEX_TOKEN: 'tok',
        PIXELSKY_CODEX_ROUTE_MODELS: JSON.stringify(['fake-codex', 'fake-mini']),
      },
      launch: { subagentModel: 'fake-mini', subagentEffort: 'low' },
    })
    await host!.update(session.id, { provider: { id: 'my-api' } })
    await host!.send(session.id, '派活')
    await wait(() => host!.open(session.id).state === 'idle')
    expect(launches().at(-1)).toEqual(
      expect.arrayContaining([
        'agents.default_subagent_model="fake-mini"',
        'agents.default_subagent_reasoning_effort="low"',
      ]),
    )
    expect(host!.open(session.id).items.some(i => i.kind === 'notice' && i.text.includes('不在这条线路里'))).toBe(false)
  })
  it('Agnes asks the selected evaluator, advises only a catalog worker, and leaves the main model unchanged', async () => {
    const { adapter, session, messages } = setup(50, {
      env: { FAKE_CODEX_PROVIDER: 'openai' },
      launch: { subagentAdvisor: { evaluator: 'fake-plain', models: [null, 'fake-plain', null] } },
    })
    const evaluate = vi.spyOn(adapter, 'oneShot').mockResolvedValue({
      model: 'fake-plain',
      text: '{"difficulty":"medium"}',
      usage: null,
    })
    await host!.send(session.id, '帮我整理这一页')
    await wait(() => host!.open(session.id).state === 'idle')
    expect(evaluate).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'fake-plain',
        requireEphemeral: true,
        prompt: expect.stringContaining('帮我整理这一页'),
      }),
      expect.any(AbortSignal),
      expect.objectContaining({ env: expect.objectContaining({ FAKE_CODEX_PROVIDER: 'openai' }) }),
    )
    expect(evaluate.mock.calls[0][0].prompt).not.toContain('Configured candidates')
    expect(evaluate.mock.calls[0][0].advisorModelIds).toBeUndefined()
    const input = messages().find(m => m.method === 'turn/start')?.params
    expect(input.model).toBe('fake-codex')
    expect(input.input).toEqual([expect.objectContaining({ text: '帮我整理这一页' })])
    expect(messages().find(m => m.method === 'thread/inject_items')?.params.items[0]).toMatchObject({
      role: 'developer',
      content: [expect.objectContaining({ text: expect.stringContaining('consider fake-plain') })],
    })
    expect(host!.open(session.id).items.some(item => item.kind === 'user' && item.text === '帮我整理这一页')).toBe(true)
  })
  it('Agnes shares only the opt-in list and can suggest the evaluator’s valid cross-tier pick', async () => {
    const { adapter, session, messages } = setup(50, {
      env: { FAKE_CODEX_PROVIDER: 'openai' },
      launch: {
        subagentAdvisor: {
          evaluator: 'fake-plain',
          evaluatorPicksModel: true,
          models: ['fake-codex', 'missing-worker', 'fake-plain'],
        },
      },
    })
    const evaluate = vi.spyOn(adapter, 'oneShot').mockResolvedValue({
      model: 'fake-plain',
      text: '{"difficulty":"light","model":"fake-plain"}',
      usage: null,
    })
    await host!.send(session.id, '改文案')
    await wait(() => host!.open(session.id).state === 'idle')
    expect(evaluate.mock.calls[0][0]).toMatchObject({
      advisorModelIds: ['fake-codex', 'fake-plain'],
      requireEphemeral: true,
    })
    expect(evaluate.mock.calls[0][0].prompt).not.toContain('missing-worker')
    const input = messages().find(m => m.method === 'turn/start')?.params
    expect(input.model).toBe('fake-codex')
    const context = messages().find(m => m.method === 'thread/inject_items')?.params.items[0].content[0].text
    expect(context).toContain('consider fake-plain')
    expect(context).not.toContain('missing-worker')
    expect(input.input[0].text).toBe('改文案')
  })
  it('prefers the Agnes pick for explicit Codex spawn overrides without leaking the previous pinned defaults', async () => {
    const { session, messages, launches } = setup(50, {
      env: { FAKE_CODEX_PROVIDER: 'openai' },
      launch: {
        subagentModel: 'fake-codex',
        subagentEffort: 'low',
        subagentFollowAdvisor: true,
        subagentAdvisor: { evaluator: null, models: [null, 'fake-plain', null] },
      },
    })
    await host!.send(session.id, '整理这一页')
    await wait(() => host!.open(session.id).state === 'idle')
    const injected = messages().find(m => m.method === 'thread/inject_items')?.params.items[0]
    expect(injected.role).toBe('developer')
    expect(injected.content[0].text).toContain('prefer passing model=fake-plain')
    expect(injected.content[0].text).not.toContain('reasoning_effort=')
    expect(launches().at(-1)!.join(' ')).not.toContain('agents.default_subagent')
    expect(JSON.stringify(host!.open(session.id).items.filter(item => item.kind === 'notice'))).toContain(
      '已回退至本地规则。原因：未选择评估模型；建议 fake-plain',
    )
    expect(messages().find(m => m.method === 'turn/start')?.params.model).toBe('fake-codex')
  })
  it('reports that following Agnes alone does not start an evaluator', async () => {
    const { session, adapter, messages } = setup(50, { launch: { subagentFollowAdvisor: true } })
    const evaluate = vi.spyOn(adapter, 'oneShot')
    await host!.send(session.id, '整理这一页')
    await wait(() => host!.open(session.id).state === 'idle')
    expect(evaluate).not.toHaveBeenCalled()
    expect(messages().some(m => m.method === 'thread/inject_items')).toBe(false)
    expect(JSON.stringify(host!.open(session.id).items.filter(item => item.kind === 'notice'))).toContain(
      'Agnes：已回退至 Codex 常规派遣（未发送 Agnes 建议）。原因：未开启 Agnes',
    )
  })
  it.each([
    ['{"difficulty":"medium"}', '已完成评估（fake-plain）；评估建议 fake-plain'],
    ['not valid', '已回退至本地规则。原因：评估返回无效结果；建议 fake-plain'],
  ])('reports evaluator outcome before claiming adoption: %s', async (text, expected) => {
    const { session, adapter } = setup(50, {
      env: { FAKE_CODEX_PROVIDER: 'openai' },
      launch: {
        subagentFollowAdvisor: true,
        subagentAdvisor: { evaluator: 'fake-plain', models: [null, 'fake-plain', null] },
      },
    })
    vi.spyOn(adapter, 'oneShot').mockResolvedValue({ model: 'fake-plain', text, usage: null })
    await host!.send(session.id, '整理这一页')
    await wait(() => host!.open(session.id).state === 'idle')
    expect(JSON.stringify(host!.open(session.id).items.filter(item => item.kind === 'notice'))).toContain(
      expected + '，已交给主模型，尚未确认采用',
    )
  })
  it.each([
    [new Error('raw transport diagnostic'), '评估请求失败'],
    [new AdvisorIsolationError('tools', 'raw isolation diagnostic'), '隔离检查未通过：无法确认工具和连接器均已关闭'],
  ])('shows a distinct Agnes fallback notice for %s', async (error, cause) => {
    const { session, adapter } = setup(50, {
      env: { FAKE_CODEX_PROVIDER: 'openai' },
      launch: {
        subagentFollowAdvisor: true,
        subagentAdvisor: { evaluator: 'fake-plain', models: [null, 'fake-plain', null] },
      },
    })
    vi.spyOn(adapter, 'oneShot').mockRejectedValue(error)
    await host!.send(session.id, '整理这一页')
    await wait(() => host!.open(session.id).state === 'idle')
    expect(host!.open(session.id).items).toContainEqual(
      expect.objectContaining({
        kind: 'notice',
        level: 'warn',
        text: `Agnes：已回退至本地规则。原因：${cause}；建议 fake-plain，已交给主模型，尚未确认采用`,
      }),
    )
    expect(JSON.stringify(host!.open(session.id).items)).not.toContain('raw ')
  })
  it('warns that dispatch fell back to Codex when the server could not inject the Agnes advice', async () => {
    const { session, adapter, messages } = setup(50, {
      env: { FAKE_CODEX_PROVIDER: 'openai', FAKE_CODEX_INJECT_FAIL: '1' },
      launch: {
        subagentAdvisor: { evaluator: 'fake-plain', models: [null, 'fake-plain', null] },
      },
    })
    vi.spyOn(adapter, 'oneShot').mockResolvedValue({
      model: 'fake-plain',
      text: '{"difficulty":"medium"}',
      usage: null,
    })
    await host!.send(session.id, '整理这一页')
    await wait(() => host!.open(session.id).state === 'idle')
    expect(host!.open(session.id).items).toContainEqual(
      expect.objectContaining({
        kind: 'notice',
        level: 'warn',
        text: 'Agnes：已回退至 Codex 常规派遣（未发送 Agnes 建议）。原因：建议 fake-plain 未能交给主模型',
      }),
    )
    expect(messages().find(m => m.method === 'turn/start')?.params.model).toBe('fake-codex')
  })
  it('does not evaluate ordinary messages in dispatch mode; evaluates the delegated task on the callback', async () => {
    const { session, adapter } = setup(60_000, {
      env: { FAKE_CODEX_PROVIDER: 'openai', FAKE_AGNES_DISPATCH_TRUSTED: '1' },
      launch: {
        subagentAdvisor: {
          evaluator: 'fake-plain',
          dispatchMode: 'force',
          models: [null, 'fake-plain', null],
        },
      },
    })
    const evaluate = vi
      .spyOn(adapter, 'oneShot')
      .mockResolvedValue({ model: 'fake-plain', text: '{"difficulty":"medium"}', usage: null })
    await host!.send(session.id, 'ordinary parent message')
    await wait(
      () => host!.open(session.id).items.some(i => i.kind === 'turn_stats') && host!.open(session.id).state === 'idle',
    )
    expect(evaluate).not.toHaveBeenCalled()
    await host!.send(session.id, 'test native delegation')
    await wait(() =>
      host!
        .open(session.id)
        .items.some(i => i.kind === 'assistant' && i.text.includes('dispatch decision: fake-plain')),
    )
    expect(host!.open(session.id).runs.agents).toContainEqual(
      expect.objectContaining({ model: 'fake-plain', modelSource: 'agnes' }),
    )
    expect(evaluate).toHaveBeenCalledOnce()
    const text = evaluate.mock.calls[0][0].prompt
    expect(text).toContain('Review the tiny parser only')
    expect(text).not.toContain('ordinary parent message')
    expect(text).not.toContain('test native delegation')
  })

  it('uses configured local rules at dispatch without calling any remote evaluator', async () => {
    const { session, adapter } = setup(60_000, {
      env: { FAKE_CODEX_PROVIDER: 'openai', FAKE_AGNES_DISPATCH_TRUSTED: '1' },
      launch: {
        subagentAdvisor: {
          evaluator: null,
          dispatchMode: 'force',
          models: ['fake-plain', 'fake-plain', 'fake-plain', 'fake-plain'],
        },
      },
    })
    const evaluate = vi.spyOn(adapter, 'oneShot')
    await host!.send(session.id, 'test native delegation')
    await wait(() =>
      host!
        .open(session.id)
        .items.some(i => i.kind === 'assistant' && i.text.includes('dispatch decision: fake-plain')),
    )
    expect(evaluate).not.toHaveBeenCalled()
  })

  it('Agnes 强制档经自定义接口也起：候选按线路的模型表，评估按本机规则不调评估模型（docs/ui/codex-subagent-model.md §10）', async () => {
    const { session, adapter } = setup(60_000, {
      env: {
        FAKE_AGNES_DISPATCH_TRUSTED: '1',
        PIXELSKY_CODEX_BASE_URL: 'http://127.0.0.1:9/v1',
        PIXELSKY_CODEX_TOKEN: 'tok',
        PIXELSKY_CODEX_ROUTE_MODELS: JSON.stringify(['fake-codex', 'fake-plain']),
      },
      launch: {
        subagentAdvisor: { evaluator: 'fake-plain', dispatchMode: 'force', models: [null, 'fake-plain', null] },
      },
    })
    const evaluate = vi.spyOn(adapter, 'oneShot')
    await host!.update(session.id, { provider: { id: 'my-api' } })
    await host!.send(session.id, 'test native delegation')
    await wait(() =>
      host!
        .open(session.id)
        .items.some(i => i.kind === 'assistant' && i.text.includes('dispatch decision: fake-plain')),
    )
    expect(evaluate).not.toHaveBeenCalled()
    expect(host!.open(session.id).items.some(i => i.kind === 'notice' && i.text.includes('Agnes 强制派遣没启动'))).toBe(
      false,
    )
  })

  it('Agnes 建议档钩子没信任：照常开工，对话里不出提示，原因记在 flags 里（docs/ui/codex-subagent-model.md §11.5）', async () => {
    const { session, messages } = setup(60_000, {
      env: { FAKE_CODEX_PROVIDER: 'openai' },
      launch: {
        subagentAdvisor: { evaluator: 'fake-plain', dispatchMode: 'suggest', models: [null, 'fake-plain', null] },
      },
    })
    await host!.send(session.id, 'ordinary parent message')
    await wait(() => !!host!.open(session.id).flags?.agnes)
    await wait(() => messages().some(m => m.method === 'turn/start'))
    const snapshot = host!.open(session.id)
    expect(snapshot.flags?.agnes?.issue).toEqual({ kind: 'hooks' })
    expect(snapshot.items.some(i => i.kind === 'notice' && i.text.includes('Agnes'))).toBe(false)
  })

  it('refuses an Agnes force-mode turn when the native dispatch hook is not trusted', async () => {
    const { session, messages } = setup(60_000, {
      env: { FAKE_CODEX_PROVIDER: 'openai' },
      launch: {
        subagentAdvisor: { evaluator: 'fake-plain', dispatchMode: 'force', models: [null, 'fake-plain', null] },
      },
    })
    await host!.send(session.id, 'ordinary parent message')
    await wait(() =>
      host!.open(session.id).items.some(i => i.kind === 'notice' && i.text.includes('Agnes 强制派遣没启动')),
    )
    expect(messages().some(m => m.method === 'turn/start')).toBe(false)
  })
  it('aborts Agnes when the user stops and does not start the cancelled main turn', async () => {
    const { session, messages, adapter } = setup(50, {
      env: { FAKE_CODEX_PROVIDER: 'openai' },
      launch: { subagentAdvisor: { evaluator: 'fake-plain', models: [null, 'fake-plain', null] } },
    })
    let evaluatorSignal: AbortSignal | undefined
    vi.spyOn(adapter, 'oneShot').mockImplementation((_req, signal) => {
      evaluatorSignal = signal
      return new Promise(() => {})
    })
    await host!.send(session.id, '整理这一页')
    await wait(() => !!evaluatorSignal)
    await host!.interrupt(session.id)
    expect(evaluatorSignal?.aborted).toBe(true)
    await wait(() => host!.open(session.id).state === 'idle')
    expect(messages().some(m => m.method === 'turn/start')).toBe(false)
  })
  it('Agnes sends no evaluator request or advice when no configured model is available', async () => {
    const { adapter, session, messages } = setup(50, {
      env: { FAKE_CODEX_PROVIDER: 'openai' },
      launch: { subagentAdvisor: { evaluator: 'fake-plain', models: ['missing-worker', null, null] } },
    })
    const evaluate = vi.spyOn(adapter, 'oneShot')
    await host!.send(session.id, '帮我整理这一页')
    await wait(() => host!.open(session.id).state === 'idle')
    expect(evaluate).not.toHaveBeenCalled()
    expect(messages().find(m => m.method === 'turn/start')?.params.input).toEqual([
      expect.objectContaining({ type: 'text', text: '帮我整理这一页' }),
    ])
  })
  it('Agnes does not send advice from a model removed while the evaluator was running', async () => {
    const launch: Partial<CodexLaunchOptions> = {
      subagentAdvisor: { evaluator: 'fake-plain', models: [null, 'fake-plain', null] },
    }
    const { adapter, session, messages } = setup(50, { env: { FAKE_CODEX_PROVIDER: 'openai' }, launch })
    vi.spyOn(adapter, 'oneShot').mockImplementation(async () => {
      launch.subagentAdvisor = null
      return { model: 'fake-plain', text: '{"difficulty":"medium"}', usage: null }
    })
    await host!.send(session.id, '帮我整理这一页')
    await wait(() => host!.open(session.id).state === 'idle')
    expect(adapter.oneShot).toHaveBeenCalledOnce()
    expect(messages().find(m => m.method === 'turn/start')?.params.input).toEqual([
      expect.objectContaining({ type: 'text', text: '帮我整理这一页' }),
    ])
  })
  it('Ultrafast：config.toml 没写模型、会话跟随默认时按目录的默认模型算', async () => {
    const { session, messages } = setup(50, { env: { ...ULTRA, FAKE_CODEX_NO_MODEL: '1' }, model: null })
    await host!.update(session.id, { fast: true, ultrafast: true })
    await host!.send(session.id, '开线程')
    await wait(() => host!.open(session.id).state === 'idle')
    expect(messages().find(m => m.method === 'thread/start')?.params.serviceTier).toBe('ultrafast')
    expect(messages().find(m => m.method === 'turn/start')?.params.serviceTier).toBe('ultrafast')
    expect(host!.open(session.id).record.ultrafast).toBe(true)
    expect(notices(session.id)).toHaveLength(0)
  })
  it('Ultrafast：进程空闲关掉后换走模型也退回 Fast，换回来不恢复', async () => {
    const { session, messages } = setup(10, { env: ULTRA })
    const start = () => messages().filter(m => m.method === 'turn/start')
    await host!.update(session.id, { fast: true, ultrafast: true })
    await host!.send(session.id, '开线程')
    await wait(() => host!.open(session.id).state === 'idle')
    await new Promise(resolve => setTimeout(resolve, 400))
    await host!.update(session.id, { model: 'fake-plain' })
    expect(host!.open(session.id).record).toMatchObject({ fast: true, ultrafast: false })
    expect(notices(session.id)).toHaveLength(1)
    await host!.update(session.id, { model: 'fake-codex' })
    await host!.send(session.id, '第二条')
    await wait(() => start().length === 2 && host!.open(session.id).state === 'idle')
    expect(start()[1].params.serviceTier).toBe('priority')
    expect(notices(session.id)).toHaveLength(1)
  })
  it('Ultrafast：跑着时换走再换回，这一轮不变，下一轮是 Fast', async () => {
    const { session, messages } = setup(50, { env: ULTRA })
    const start = () => messages().filter(m => m.method === 'turn/start')
    await host!.update(session.id, { fast: true, ultrafast: true })
    await host!.send(session.id, '开线程')
    await wait(() => host!.open(session.id).state === 'idle')
    await host!.send(session.id, '慢慢来')
    await wait(() => start().length === 2 && host!.open(session.id).state !== 'idle')
    await host!.update(session.id, { model: 'fake-plain' })
    expect(host!.open(session.id).record.ultrafast).toBe(false)
    expect(host!.open(session.id).flags.fastPending).toBe(true)
    await host!.update(session.id, { model: 'fake-codex' })
    await wait(() => host!.open(session.id).state === 'idle')
    await host!.send(session.id, '第三条')
    await wait(() => start().length === 3 && host!.open(session.id).state === 'idle')
    expect(start()[2].params.serviceTier).toBe('priority')
    expect(notices(session.id)).toHaveLength(1)
  })
  it('Ultrafast：跑着时开，这一轮不变，下一轮才生效；改回去清掉', async () => {
    const { session, messages } = setup(50, { env: ULTRA })
    const start = () => messages().filter(m => m.method === 'turn/start')
    await host!.update(session.id, { fast: true })
    await host!.send(session.id, '先开线程')
    await wait(() => host!.open(session.id).state === 'idle')
    await host!.send(session.id, '慢慢来')
    await wait(() => start().length === 2 && host!.open(session.id).state !== 'idle')
    await host!.update(session.id, { ultrafast: true })
    expect(host!.open(session.id).flags.fastPending).toBe(true)
    await host!.update(session.id, { ultrafast: false })
    expect(host!.open(session.id).flags.fastPending).toBe(false)
    await host!.update(session.id, { ultrafast: true })
    await wait(() => host!.open(session.id).state === 'idle')
    expect(host!.open(session.id).flags.fastPending).toBe(false)
    await host!.send(session.id, '第三条')
    await wait(() => start().length === 3)
    expect(start()[2].params.serviceTier).toBe('ultrafast')
  })
  it('Fast：这一轮跑着时改开关，界面知道要等下一轮，这一轮结束后清掉并再写一次档位，改回去也清掉', async () => {
    const { session, messages } = setup(50, { env: { FAKE_CODEX_PROVIDER: 'openai' } })
    const start = () => messages().filter(m => m.method === 'turn/start')
    await host!.send(session.id, '先开线程')
    await wait(() => host!.open(session.id).state === 'idle')
    await host!.send(session.id, '慢慢来')
    await wait(() => start().length === 2 && host!.open(session.id).state !== 'idle')
    expect(start()[1].params.serviceTier).toBe('default')
    await host!.update(session.id, { fast: true })
    expect(host!.open(session.id).flags).toMatchObject({ fastPending: true, fastState: 'off' })
    expect(host!.open(session.id).record.fast).toBe(true)
    await host!.update(session.id, { fast: false })
    expect(host!.open(session.id).flags.fastPending).toBe(false)
    await host!.update(session.id, { fast: true })
    expect(host!.open(session.id).flags.fastPending).toBe(true)
    await wait(() => host!.open(session.id).state === 'idle')
    expect(host!.open(session.id).flags).toMatchObject({ fastPending: false, fastState: 'on' })
    await wait(
      () =>
        messages()
          .filter(m => m.method === 'thread/settings/update')
          .at(-1)?.params.serviceTier === 'priority',
    )
    await host!.send(session.id, '下一条')
    await wait(() => start().length === 3)
    expect(start()[2].params.serviceTier).toBe('priority')
  })
  it('Fast：provider 不是 openai（自己配的接口）时也能开，提示可能不生效，开着照样带档位', async () => {
    const { session, messages } = setup()
    await host!.update(session.id, { fast: true })
    await host!.send(session.id, '快')
    await wait(() => host!.open(session.id).state === 'idle')
    expect(host!.open(session.id).flags).toMatchObject({
      fastAvailable: true,
      fastState: 'on',
      fastBlocked: 'codex_unverified',
    })
    expect(host!.open(session.id).record.fast).toBe(true)
    expect(messages().find(m => m.method === 'turn/start')?.params.serviceTier).toBe('priority')
  })
  it('Fast：走平台 / 像素星空接口时也能开，提示看接口支不支持，开着带档位、关着写明 default', async () => {
    const { session, messages } = setup(50, {
      env: { PIXELSKY_CODEX_BASE_URL: 'http://127.0.0.1:9/v1', PIXELSKY_CODEX_TOKEN: 'tok' },
    })
    await host!.update(session.id, { provider: { id: 'my-api' }, fast: true })
    await host!.send(session.id, '快')
    await wait(() => host!.open(session.id).state === 'idle')
    expect(host!.open(session.id).flags).toMatchObject({
      fastAvailable: true,
      fastState: 'on',
      fastBlocked: 'codex_unverified',
    })
    expect(host!.open(session.id).record.fast).toBe(true)
    const start = () => messages().filter(m => m.method === 'turn/start')
    expect(start()[0].params.serviceTier).toBe('priority')
    await host!.update(session.id, { fast: false })
    await host!.send(session.id, '关掉')
    await wait(() => host!.open(session.id).state === 'idle' && start().length === 2)
    expect(start()[1].params.serviceTier).toBe('default')
  })
})

/** 跨引擎接力里的另一个引擎：收到消息就被打断，没有回复 */
class InterruptedClaude implements EngineAdapter {
  async info(): Promise<EngineInfo> {
    return { ...ENGINES.claude, status: 'ready', version: 'stub', path: 'stub', message: null }
  }
  createSession(ctx: SessionContext): EngineSession {
    return {
      send(_text, turnId) {
        ctx.emit({ type: 'turn_completed', turnId, outcome: 'interrupted', error: null })
      },
      async interrupt() {},
      answer() {},
      async update() {},
      async close() {},
    }
  }
}

describe('Codex 接手带图片的聊天', () => {
  const png = (name: string): ImageAttachment => ({
    id: name.replace(/\W/g, '-'),
    name,
    mediaType: 'image/png',
    bytes: 16,
    width: 1,
    height: 1,
    dataBase64: Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.alloc(8, name.length)]).toString(
      'base64',
    ),
  })
  const url = (image: ImageAttachment) => `data:image/png;base64,${image.dataBase64}`
  const ASKED = '这个地方显示的内容不对'
  /** 引擎发的警告提示 */
  const notices = (id: string) =>
    host!.open(id).items.flatMap(i => (i.kind === 'notice' && i.level === 'warn' ? [i.text] : []))
  type Rpc = { method?: string; params?: { items?: { role: string; content: Record<string, unknown>[] }[] } }

  /** claude 先收到一条带图的消息，被打断没有回复；再换成 Codex 发下一条 */
  async function handoff(model: string, env: Record<string, string>, next: ImageAttachment[] | undefined) {
    const log = join(root, 'rpc.jsonl')
    const adapter = new CodexAdapter({
      launcher: {
        command: process.execPath,
        args: [fileURLToPath(new URL('./fakes/fake-codex.mjs', import.meta.url))],
      },
      env: { ...process.env, FAKE_CODEX_LOG: log, ...env },
      launchOptions: () => ({ askQuestions: true, steeringValidated: true }),
    })
    host = new EngineHost({
      dataDir: join(root, 'engine'),
      adapters: { claude: new InterruptedClaude(), codex: adapter },
      emit: () => {},
      idleMs: 60_000,
    })
    const session = host.createSession({
      projectId: host.addProject(root).id,
      engine: 'claude',
      model: 'm',
      effort: 'high',
      permissionMode: 'ask',
    })
    const idle = () => host!.open(session.id).state === 'idle' && host!.open(session.id).queue.length === 0
    const old = png('old.png')
    await host.send(session.id, { text: ASKED, clientMessageId: 'first', attachments: [old] })
    await wait(() => host!.open(session.id).items.some(i => i.kind === 'user') && idle())
    await host.update(session.id, { engine: 'codex', model })
    await host.send(session.id, { text: '怎么样', clientMessageId: 'second', ...(next ? { attachments: next } : {}) })
    await wait(() => host!.open(session.id).items.some(i => i.kind === 'turn_stats') && idle())
    const messages = (): Rpc[] =>
      readFileSync(log, 'utf8')
        .trim()
        .split('\n')
        .map(line => JSON.parse(line))
    return { old, session, messages }
  }

  it('注入线程的用户消息带 input_image，回复占位仍在，开轮的输入只有这条消息自己', async () => {
    const { old, messages } = await handoff('fake-codex', {}, undefined)
    const inject = messages().find(m => m.method === 'thread/inject_items')!
    expect(inject.params!.items).toEqual([
      {
        type: 'message',
        role: 'user',
        content: [
          { type: 'input_text', text: `${ASKED}（附：old.png）` },
          { type: 'input_image', image_url: url(old) },
        ],
      },
      {
        type: 'message',
        role: 'assistant',
        content: [{ type: 'output_text', text: '（这一轮没有回复，可能被中断了）' }],
      },
    ])
    const start = messages().find(m => m.method === 'turn/start') as { params: { input: unknown[] } }
    expect(start.params.input).toEqual([{ type: 'text', text: '怎么样', text_elements: [] }])
  })

  it('模型不能看图（目录里查得到）：host 就不交图片，注入的文字写明没带上，也不用会话再警告，不报错', async () => {
    const { session, messages } = await handoff('fake-plain', {}, undefined)
    const inject = messages().find(m => m.method === 'thread/inject_items')!
    expect(inject.params!.items![0].content).toEqual([{ type: 'input_text', text: `${ASKED}（附图 old.png，未带上）` }])
    expect(host!.open(session.id).items.some(i => i.kind === 'notice' && i.level === 'error')).toBe(false)
    expect(notices(session.id)).toEqual([])
  })

  it('目录里没有这个模型（本机 Codex 旧、自定义接口）：不当成不能看图，图片照带，交给服务端判断', async () => {
    const { old, session, messages } = await handoff('fake-unlisted', {}, undefined)
    const inject = messages().find(m => m.method === 'thread/inject_items')!
    expect(inject.params!.items![0].content).toEqual([
      { type: 'input_text', text: `${ASKED}（附：old.png）` },
      { type: 'input_image', image_url: url(old) },
    ])
    expect(host!.open(session.id).items.some(i => i.kind === 'notice' && i.level === 'error')).toBe(false)
    expect(notices(session.id).filter(t => t.includes('view images'))).toEqual([])
  })

  it('注入失败退回文字交接：更早消息的图片排在消息自己的图片前面一起发', async () => {
    const own = png('own.png')
    const { old, messages } = await handoff('fake-codex', { FAKE_CODEX_INJECT_FAIL: '1' }, [own])
    const start = messages().find(m => m.method === 'turn/start') as {
      params: { input: { type: string; text?: string; url?: string }[] }
    }
    const input = start.params.input
    expect(input.map(i => i.type)).toEqual(['text', 'image', 'image'])
    expect(input[0].text).toContain(`下面第 1 张图是之前「${ASKED}」那条消息附的 old.png`)
    expect(input[0].text!.endsWith('\n\n怎么样')).toBe(true)
    expect(input.slice(1).map(i => i.url)).toEqual([url(old), url(own)])
  })

  it('注入失败且模型不能看图（目录里查得到）：只发文字交接，不带图片，不用会话再警告也不报错', async () => {
    const { session, messages } = await handoff('fake-plain', { FAKE_CODEX_INJECT_FAIL: '1' }, undefined)
    const start = messages().find(m => m.method === 'turn/start') as { params: { input: { type: string }[] } }
    expect(start.params.input.map(i => i.type)).toEqual(['text'])
    expect(notices(session.id).filter(t => t.includes('view images'))).toEqual([])
  })

  it('注入失败且目录里没有这个模型：文字交接照带更早消息的图片，不警告', async () => {
    const { session, messages } = await handoff('fake-unlisted', { FAKE_CODEX_INJECT_FAIL: '1' }, undefined)
    const start = messages().find(m => m.method === 'turn/start') as { params: { input: { type: string }[] } }
    expect(start.params.input.map(i => i.type)).toEqual(['text', 'image'])
    expect(notices(session.id).filter(t => t.includes('view images'))).toEqual([])
  })
})

describe('Codex 目标模式（/goal，docs/ui/codex-goal.md）', () => {
  const snap = (id: string) => host!.open(id)
  const sessionEvents = (events: HostEvent[], id: string) =>
    events.flatMap(e => (e.kind === 'session' && e.sessionId === id ? [e.event] : []))
  /** rpc 日志：Codex 进程还没起来时文件还不在 */
  const rpcOf = (messages: () => { method?: string; params?: Record<string, unknown> }[]) => () => {
    try {
      return messages()
    } catch {
      return []
    }
  }
  const noticeTexts = (id: string) => snap(id).items.flatMap(i => (i.kind === 'notice' ? [i.text] : []))

  it('/goal 设目标不发给模型；Codex 自己接着开的轮照常显示、统计和收尾；做完在对话里说一句；菜单里有 /goal', async () => {
    const { session, events, messages } = setup(60_000)
    await host!.send(session.id, '/goal 把测试修好')
    await wait(() => snap(session.id).goal?.status === 'complete' && snap(session.id).state === 'idle')
    const rpc = messages()
    expect(rpc.some(m => m.method === 'turn/start')).toBe(false)
    expect(rpc.find(m => m.method === 'thread/goal/set')?.params).toMatchObject({
      objective: '把测试修好',
      status: 'active',
      origin: 'user',
    })
    // 第一轮接在 /goal 这条消息那一轮里，第二轮是 Codex 自己开的
    const replies = snap(session.id).items.flatMap(i => (i.kind === 'assistant' ? [i.text] : []))
    expect(replies).toEqual(['继续目标：把测试修好', '继续目标：把测试修好'])
    const ev = sessionEvents(events, session.id)
    const started = ev.filter(e => e.type === 'turn_started').length
    const completed = ev.filter(e => e.type === 'turn_completed')
    expect(started).toBe(completed.length)
    expect(completed).toHaveLength(2)
    expect(completed.every(e => e.type === 'turn_completed' && e.outcome === 'completed')).toBe(true)
    expect(noticeTexts(session.id)).toEqual([NATIVE_TEXT.goalSet('把测试修好'), NATIVE_TEXT.goalComplete('把测试修好')])
    expect(snap(session.id).commands?.some(c => c.name === 'goal' && c.invocation === 'slash')).toBe(true)
    expect(snap(session.id).goal).toMatchObject({ objective: '把测试修好', tokensUsed: 220, tokenBudget: null })
  })

  it('不在轮次里的操作：看 / 暂停 / 继续 / 清除马上生效；暂停后不再自己开轮', async () => {
    const env = setup(60_000, { env: { FAKE_CODEX_GOAL_TURNS: '1000', FAKE_CODEX_GOAL_TURN_MS: '40' } })
    const { session } = env
    const messages = rpcOf(env.messages)
    await expect(host!.goal(session.id, { kind: 'get' })).rejects.toThrow(codedError(GOAL_NO_PROCESS).message)
    await host!.send(session.id, '/goal 一直做')
    await wait(
      () => messages().filter(m => m.method === 'thread/goal/set').length === 1 && snap(session.id).state === 'running',
    )
    expect(await host!.goal(session.id, { kind: 'get' })).toMatchObject({ objective: '一直做', status: 'active' })
    expect(await host!.goal(session.id, { kind: 'pause' })).toMatchObject({ status: 'paused' })
    await wait(() => snap(session.id).state === 'idle')
    const turns = () => messages().length
    const before = turns()
    await new Promise(r => setTimeout(r, 200))
    expect(snap(session.id).state).toBe('idle')
    expect(turns()).toBe(before)
    expect(await host!.goal(session.id, { kind: 'resume' })).toMatchObject({ status: 'active' })
    await wait(() => snap(session.id).state === 'running')
    expect(await host!.goal(session.id, { kind: 'clear' })).toBeNull()
    await wait(() => snap(session.id).state === 'idle')
    expect(snap(session.id).goal).toBeNull()
    expect(messages().filter(m => m.method === 'thread/goal/clear')[0].params).toMatchObject({ origin: 'user' })
  })

  it('目标在跑时发的消息照样送到（接进正在跑的那一轮或另开一轮），不报「已经在跑」；停止先暂停目标再中断', async () => {
    const { session, events, messages } = setup(60_000, {
      env: { FAKE_CODEX_GOAL_TURNS: '1000', FAKE_CODEX_GOAL_TURN_MS: '150' },
    })
    await host!.send(session.id, '/goal 一直做')
    await wait(() => snap(session.id).state === 'running')
    await host!.send(session.id, '顺便看看日志')
    await wait(() =>
      messages().some(
        m =>
          (m.method === 'turn/steer' || m.method === 'turn/start') &&
          JSON.stringify(m.params?.input ?? '').includes('顺便看看日志'),
      ),
    )
    await wait(() => !snap(session.id).queue.length && snap(session.id).state === 'running')
    await host!.interrupt(session.id)
    await wait(() => snap(session.id).state === 'idle')
    expect(snap(session.id).goal?.status).toBe('paused')
    const rpc = messages().map(m => m.method)
    const paused = rpc.lastIndexOf('thread/goal/set'),
      interrupted = rpc.lastIndexOf('turn/interrupt')
    expect(paused).toBeGreaterThan(-1)
    expect(interrupted).toBeGreaterThan(paused)
    const failed = sessionEvents(events, session.id).filter(e => e.type === 'turn_completed' && e.outcome === 'failed')
    expect(failed).toEqual([])
    const ev = sessionEvents(events, session.id)
    expect(ev.filter(e => e.type === 'turn_started').length).toBe(ev.filter(e => e.type === 'turn_completed').length)
    // 停了以后不会再自己开轮（只数开轮的请求：一轮结束后的 mcpServerStatus/list 之类可能晚到）
    const turns = () => messages().filter(m => m.method === 'turn/start' || m.method === 'turn/steer').length
    const count = turns()
    await new Promise(r => setTimeout(r, 300))
    expect(snap(session.id).state).toBe('idle')
    expect(turns()).toBe(count)
  })

  it('关进程时暂停的目标，重开后发消息改回进行中接着做；用户自己停止的不改回（docs/ui/codex-goal.md §2.1）', async () => {
    const goalFile = join(root, 'goal.json')
    const reopen = async (stop: boolean) => {
      const env = setup(60_000, {
        env: { FAKE_CODEX_GOAL_TURNS: '1000', FAKE_CODEX_GOAL_TURN_MS: '40', FAKE_CODEX_GOAL_FILE: goalFile },
      })
      const messages = rpcOf(env.messages)
      await host!.send(env.session.id, '/goal 一直做')
      await wait(() => snap(env.session.id).goal?.status === 'active' && snap(env.session.id).state === 'running')
      if (stop) {
        await host!.interrupt(env.session.id)
        await wait(() => snap(env.session.id).state === 'idle')
      }
      await host!.shutdown()
      const held = JSON.parse(readFileSync(goalFile, 'utf8'))
      expect(held.status).toBe('paused')
      host = new EngineHost({
        dataDir: join(root, 'engine'),
        adapters: { codex: env.adapter },
        emit: () => {},
        idleMs: 60_000,
      })
      expect(host.open(env.session.id).record.goalHeldAt ?? null).toBe(stop ? null : held.updatedAt * 1000)
      rmSync(env.log, { force: true })
      await host.send(env.session.id, '继续')
      await wait(() => messages().some(m => m.method === 'turn/start'))
      return { id: env.session.id, messages }
    }
    const closed = await reopen(false)
    await wait(() => snap(closed.id).goal?.status === 'active')
    const rpc = closed.messages().map(m => m.method)
    expect(rpc.indexOf('thread/goal/set')).toBeGreaterThan(rpc.indexOf('turn/start'))
    expect(snap(closed.id).record.goalHeldAt ?? null).toBeNull()
    // 改回进行中以后 Codex 自己接着开轮
    await wait(
      () => snap(closed.id).items.filter(i => i.kind === 'assistant' && i.text.startsWith('继续目标')).length >= 2,
    )
    await host!.shutdown()
    host = undefined
    rmSync(goalFile, { force: true })

    const stopped = await reopen(true)
    await wait(() => snap(stopped.id).state === 'idle')
    expect(snap(stopped.id).goal?.status).toBe('paused')
    expect(stopped.messages().some(m => m.method === 'thread/goal/set')).toBe(false)
  })

  it('卡住了：你回一条消息就改回进行中接着做；你要它暂停的不改；重开进程不再说一遍「卡住了」（docs/ui/codex-goal.md §2.2）', async () => {
    const goalFile = join(root, 'goal.json')
    const saved = (status: string) =>
      writeFileSync(
        goalFile,
        JSON.stringify({
          threadId: 'fake-thread',
          objective: '部署并验收',
          status,
          tokenBudget: null,
          tokensUsed: 0,
          timeUsedSeconds: 0,
          createdAt: 1,
          updatedAt: 1,
        }),
      )
    const env = { FAKE_CODEX_GOAL_TURNS: '2', FAKE_CODEX_GOAL_TURN_MS: '20', FAKE_CODEX_GOAL_FILE: goalFile }
    // 卡住了：回的这条送进去以后改回进行中，Codex 接着做到完成
    saved('blocked')
    const blocked = setup(60_000, { env })
    await host!.send(blocked.session.id, '已经把 UUID 加进名单了，接着做')
    await wait(() => snap(blocked.session.id).goal?.status === 'complete' && snap(blocked.session.id).state === 'idle')
    const rpc = rpcOf(blocked.messages)().map(m => m.method)
    expect(rpc.indexOf('thread/goal/set')).toBeGreaterThan(rpc.indexOf('turn/start'))
    expect(noticeTexts(blocked.session.id)).toEqual([NATIVE_TEXT.goalUnblocked, NATIVE_TEXT.goalComplete('部署并验收')])
    await host!.shutdown()
    host = undefined

    // 你要它暂停的：发消息只跑这一轮，目标还是暂停
    saved('paused')
    const paused = setup(60_000, { env })
    rmSync(paused.log, { force: true })
    await host!.send(paused.session.id, '把刚才的结论再说一遍')
    await wait(() => snap(paused.session.id).state === 'idle' && snap(paused.session.id).goal?.status === 'paused')
    expect(rpcOf(paused.messages)().some(m => m.method === 'thread/goal/set')).toBe(false)
    await host!.shutdown()
    host = undefined

    // 卡住了、进程重开：接上线程时 Codex 推来的现状不再说一遍「卡住了」；/goal 命令不算回复，不改回
    saved('blocked')
    const again = setup(60_000, { env })
    await host!.send(again.session.id, '/goal')
    await wait(() => noticeTexts(again.session.id).length === 1)
    await host!.shutdown()
    host = new EngineHost({
      dataDir: join(root, 'engine'),
      adapters: { codex: again.adapter },
      emit: () => {},
      idleMs: 60_000,
    })
    await host.send(again.session.id, '/goal')
    await wait(() => noticeTexts(again.session.id).length === 2)
    expect(rpcOf(again.messages)().some(m => m.method === 'thread/resume')).toBe(true)
    expect(snap(again.session.id).goal?.status).toBe('blocked')
    expect(noticeTexts(again.session.id)).not.toContain(NATIVE_TEXT.goalBlocked('部署并验收'))
    rmSync(goalFile, { force: true })
  })

  it('派发排队消息时 Codex 已经接着开了下一轮：消息用 turn/steer 接进那一轮，那一轮算这条消息的', async () => {
    const { session, events, messages } = setup(60_000, {
      env: { FAKE_CODEX_GOAL_TURNS: '1000', FAKE_CODEX_GOAL_TURN_MS: '150', FAKE_CODEX_GOAL_GAP: '0' },
    })
    await host!.send(session.id, '/goal 一直做')
    await wait(() => snap(session.id).state === 'running')
    await host!.send(session.id, '顺便看看日志')
    const sent = () =>
      messages().filter(
        m =>
          (m.method === 'turn/steer' || m.method === 'turn/start') &&
          JSON.stringify(m.params?.input ?? '').includes('顺便看看日志'),
      )
    await wait(() => sent().length > 0)
    expect(sent().map(m => m.method)).toEqual(['turn/steer'])
    expect(sent()[0].params?.expectedTurnId).toMatch(/^goal-turn-/)
    // 接管的那一轮做完：回复里带着这条消息，之后 Codex 照常接着开下一轮
    await wait(() => snap(session.id).items.some(i => i.kind === 'assistant' && i.text.includes('顺便看看日志')))
    expect(snap(session.id).items.filter(i => i.kind === 'user' && i.text === '顺便看看日志')).toHaveLength(1)
    await wait(() => !snap(session.id).queue.length && snap(session.id).state === 'running')
    await host!.interrupt(session.id)
    await wait(() => snap(session.id).state === 'idle')
    const ev = sessionEvents(events, session.id)
    expect(ev.filter(e => e.type === 'turn_completed' && e.outcome === 'failed')).toEqual([])
    expect(ev.filter(e => e.type === 'turn_started').length).toBe(ev.filter(e => e.type === 'turn_completed').length)
  })

  it('旧版 Codex 没有目标模式：菜单里没有 /goal；打了 /goal 提示更新，不发给模型', async () => {
    const { session, messages } = setup(60_000, { env: { FAKE_CODEX_NO_GOALS: '1' } })
    await host!.send(session.id, '/goal 把测试修好')
    await wait(() => snap(session.id).state === 'idle' && noticeTexts(session.id).length > 0)
    expect(noticeTexts(session.id)).toEqual([NATIVE_TEXT.goalUnsupported])
    expect(messages().some(m => m.method === 'turn/start')).toBe(false)
    expect(snap(session.id).commands?.some(c => c.name === 'goal')).toBe(false)
    await expect(host!.goal(session.id, { kind: 'get' })).rejects.toThrow(NATIVE_TEXT.goalUnsupported)
  })
})
