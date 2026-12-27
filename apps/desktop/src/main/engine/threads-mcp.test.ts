import { afterEach, describe, expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type {
  EngineConfig,
  EngineId,
  Item,
  PeekScope,
  ProjectRecord,
  SessionRecord,
  SessionState,
  SessionSummary,
} from '@pixelsky/protocol'
import { ago, threadsScope, threadsServer, type ThreadsContext, type ThreadsServer } from './threads-mcp'
import { DEFAULT_LEAD_REVIEW, type LeadReviewRules } from '../../shared/types/channels'

const NOW = 1_800_000_000_000
const MIN = 60_000
const id = (n: number) => `${n}${n}${n}${n}${n}${n}${n}${n}-1111-4111-8111-111111111111`
const ME = id(1)
const SIBLING = id(2)
const OTHER_PROJECT = id(3)
const ARCHIVED = id(4)
const SSH = `ssh-abc~${id(5)}`
const EMPTY = id(6)

const config = (claude: PeekScope, codex: PeekScope = 'off', peerSend = false): EngineConfig =>
  ({
    claude: { peekSessions: claude, peerSend },
    codex: { peekSessions: codex },
    pixel: { peekSessions: 'all' },
  }) as EngineConfig

const record = (rid: string, extra: Partial<SessionRecord> = {}): SessionRecord =>
  ({
    id: rid,
    projectId: 'p1',
    engine: 'claude',
    title: rid,
    updatedAt: NOW,
    lastOutcome: null,
    ...extra,
  }) as SessionRecord
const summary = (r: SessionRecord, state: SessionState = 'idle'): SessionSummary => ({ record: r, state })

let n = 0
const user = (text: string, engine: EngineId = 'claude'): Item => ({
  kind: 'user',
  id: `u${++n}`,
  text,
  createdAt: 0,
  engine,
})
const assistant = (text: string): Item => ({ kind: 'assistant', id: `a${++n}`, text, status: 'completed' })

const projects: ProjectRecord[] = [
  { id: 'p1', name: '前端', path: 'D:/web', addedAt: 0 },
  { id: 'p2', name: '后端', path: 'D:/api', addedAt: 0 },
]
const itemsOf: Record<string, Item[]> = {
  [SIBLING]: [
    user('改登录页样式'),
    assistant('改好了按钮颜色'),
    user('再把表单对齐'),
    assistant('表单已对齐'),
    user('跑一下测试'),
    assistant('测试全部通过'),
  ],
  [OTHER_PROJECT]: [user('加登录接口', 'codex'), assistant('接口写好了')],
  [ARCHIVED]: [user('归档会话的秘密'), assistant('不该被看到')],
  [EMPTY]: [],
}

let sessions: SessionSummary[] = []
let engineConfig = config('project')
const sent: Array<{ id: string; text: string; clientMessageId: string }> = []
let members = new Set<string>()
const ctx: ThreadsContext = {
  engine: {
    sessions: () => sessions,
    projects: () => projects,
    historyItems: async rid => itemsOf[rid] ?? [],
    engineConfig: () => engineConfig,
    send: async (rid, input) => {
      sent.push({ id: rid, ...input })
      return { status: 'queued' }
    },
  },
  channels: { sessionMember: rid => (members.has(rid) ? {} : null) },
}

let server: ThreadsServer | null = null
let clients: Client[] = []
afterEach(async () => {
  await Promise.all(clients.map(c => c.close().catch(() => undefined)))
  clients = []
  server?.close()
  server = null
  engineConfig = config('project')
  members.clear()
  delete ctx.channels!.leadReviewFor
})

function seed(): void {
  sessions = [
    summary(record(ME)),
    summary(record(SIBLING, { title: '修登录页样式', updatedAt: NOW - 5 * MIN, lastReply: '测试全部通过' }), 'running'),
    summary(
      record(OTHER_PROJECT, {
        projectId: 'p2',
        engine: 'codex',
        title: '登录接口',
        updatedAt: NOW - 3 * 60 * MIN,
        lastOutcome: 'failed',
        lastError: '网络断了',
      }),
    ),
    summary(record(ARCHIVED, { title: '归档的会话', archivedAt: NOW })),
    summary(record(SSH, { title: '远程会话' })),
    summary(record(EMPTY, { title: '刚建的', updatedAt: NOW - 2 * 24 * 60 * MIN })),
  ]
}

async function connect(rid = ME): Promise<Client> {
  server ??= threadsServer(ctx, () => NOW)
  const entry = (await server.entry(sessions.find(s => s.record.id === rid)!.record))!
  const client = new Client({ name: 'test', version: '1' })
  await client.connect(
    new StreamableHTTPClientTransport(new URL(entry.url), {
      requestInit: { headers: { Authorization: `Bearer ${entry.token}` } },
    }),
  )
  clients.push(client)
  return client
}
const call = async (client: Client, name: string, args: Record<string, unknown> = {}) => {
  const result = await client.callTool({ name, arguments: args })
  return {
    text: (result as { content: Array<{ text: string }> }).content.map(c => c.text).join('\n'),
    isError: result.isError === true,
  }
}

describe('threadsScope', () => {
  it('按调用方引擎的设置；SSH、Pixel 引擎、没有设置时关闭', () => {
    expect(threadsScope(record(ME), config('project'))).toBe('project')
    expect(threadsScope(record(ME), config('all'))).toBe('all')
    expect(threadsScope(record(ME), config('off', 'all'))).toBe('off')
    expect(threadsScope(record(ME, { engine: 'codex' }), config('off', 'all'))).toBe('all')
    expect(threadsScope(record(ME, { engine: 'pixel' }), config('all', 'all'))).toBe('off')
    expect(threadsScope(record(SSH), config('all'))).toBe('off')
    const omp = { ...config('off'), omp: { peekSessions: 'project' } } as EngineConfig
    expect(threadsScope(record(ME, { engine: 'omp' }), omp)).toBe('project')
    expect(threadsScope(record(ME), null)).toBe('off')
  })

  it('相对时间', () => {
    expect(ago(NOW - 20_000, NOW)).toBe('刚刚')
    expect(ago(NOW - 5 * MIN, NOW)).toBe('5 分钟前')
    expect(ago(NOW - 3 * 60 * MIN, NOW)).toBe('3 小时前')
    expect(ago(NOW - 2 * 24 * 60 * MIN, NOW)).toBe('2 天前')
  })
})

describe('查看别的会话 MCP 服务', () => {
  it('设置关闭时没有入口；开了时有，同一会话令牌稳定', async () => {
    seed()
    server = threadsServer(ctx, () => NOW)
    engineConfig = config('off')
    expect(await server.entry(record(ME))).toBeNull()
    engineConfig = config('project')
    const a = (await server.entry(record(ME)))!
    expect(a.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/)
    expect(await server.entry(record(ME))).toEqual(a)
    expect(await server.entry(record(SSH))).toBeNull()
  })

  it('只有两个只读工具，没有发消息的', async () => {
    seed()
    const client = await connect()
    const { tools } = await client.listTools()
    expect(tools.map(t => t.name)).toEqual(['list_threads', 'read_thread'])
    for (const tool of tools) expect(tool.annotations?.readOnlyHint).toBe(true)
    expect(client.getInstructions()).toContain('加入频道')
  })

  it('同一个项目：不含自己、归档的、SSH 的和别的项目，最近活动的在前', async () => {
    seed()
    const { text } = await call(await connect(), 'list_threads')
    expect(text).toContain('同一个项目「前端」里其他会话共 2 个')
    expect(text).toContain(`- 「修登录页样式」 id=${SIBLING}`)
    expect(text).toContain('Claude Code · 正在运行 · 最近活动 5 分钟前 · 项目 前端')
    expect(text).toContain('最后回复：测试全部通过')
    expect(text).toContain('「刚建的」')
    expect(text.indexOf('修登录页样式')).toBeLessThan(text.indexOf('刚建的'))
    for (const hidden of ['登录接口', '归档的会话', '远程会话', `id=${ME}`]) expect(text).not.toContain(hidden)
  })

  it('不用项目的对话：「同一个项目」时每个对话只算它自己，看不到别的对话', async () => {
    seed()
    const chatA = id(7)
    sessions[0] = summary(record(ME, { projectId: 'chat' }))
    sessions.push(summary(record(chatA, { projectId: 'chat', title: '另一个对话' })))
    const client = await connect()
    expect((await call(client, 'list_threads')).text).toContain('这个对话里没有其他会话')
    const result = await call(client, 'read_thread', { id: chatA })
    expect(result.isError).toBe(true)
    expect(result.text).toContain('（这个对话）')
    engineConfig = config('all')
    expect((await call(client, 'list_threads')).text).toContain('「另一个对话」')
  })

  it('本机所有：别的项目也列出，失败的写错误摘要；按标题筛选和数量上限', async () => {
    seed()
    engineConfig = config('all')
    const client = await connect()
    const all = await call(client, 'list_threads')
    expect(all.text).toContain('本机所有项目里其他会话共 3 个')
    expect(all.text).toContain('Codex · 空闲 · 最近活动 3 小时前 · 项目 后端')
    expect(all.text).toContain('上一轮失败：网络断了')
    const filtered = await call(client, 'list_threads', { query: '登录' })
    expect(filtered.text).toContain('标题包含「登录」的其他会话共 2 个')
    expect(filtered.text).not.toContain('刚建的')
    const limited = await call(client, 'list_threads', { limit: 1 })
    expect(limited.text).toContain('共 3 个，按最近活动排序，列出前 1 个')
    expect((await call(client, 'list_threads', { query: '没有这个' })).text).toContain('没有标题包含「没有这个」')
  })

  it('read_thread 默认读最后两轮，给 turn 时从那一轮读；提示换成 read_thread 的调用方式', async () => {
    seed()
    const client = await connect()
    const last = await call(client, 'read_thread', { id: SIBLING })
    expect(last.isError).toBe(false)
    expect(last.text).toContain('会话「修登录页样式」（Claude Code · 正在运行 · 最近活动 5 分钟前）共 3 轮（#1–#3）')
    expect(last.text).toContain('更早的第 1 轮用 read_thread 加 turn 读')
    expect(last.text).toContain('===== 第 2 轮')
    expect(last.text).toContain('助手：测试全部通过')
    expect(last.text).not.toContain('改好了按钮颜色')
    const first = await call(client, 'read_thread', { id: SIBLING, turn: 1, count: 1 })
    expect(first.text).toContain('改好了按钮颜色')
    expect(first.text).toContain(`read_thread(id="${SIBLING}", turn=2)`)
    expect(first.text).not.toContain('read(turn=')
    expect((await call(client, 'read_thread', { id: EMPTY })).text).toContain('还没有内容')
  })

  it('看不到范围外、归档的、不存在的会话；自己不用读；参数不对返回错误', async () => {
    seed()
    const client = await connect()
    for (const target of [OTHER_PROJECT, ARCHIVED, SSH, 'nope']) {
      const result = await call(client, 'read_thread', { id: target })
      expect(result.isError).toBe(true)
      expect(result.text).toContain('看不到会话')
      expect(result.text).not.toContain('秘密')
    }
    expect((await call(client, 'read_thread', { id: ME })).text).toContain('你自己所在的会话')
    const missing = await call(client, 'read_thread', {})
    expect(missing.isError).toBe(true)
    expect(missing.text).toContain('缺少参数 id')
    expect((await call(client, 'list_threads', { limit: 'x' })).isError).toBe(true)
  })

  it('每次调用按当时的设置：关掉后工具返回错误，改成本机所有后能读别的项目', async () => {
    seed()
    const client = await connect()
    engineConfig = config('off')
    const off = await call(client, 'list_threads')
    expect(off.isError).toBe(true)
    expect(off.text).toContain('关掉了')
    engineConfig = config('all')
    expect((await call(client, 'read_thread', { id: OTHER_PROJECT })).text).toContain('接口写好了')
  })

  it('Codex 会话按 Codex 的设置', async () => {
    seed()
    sessions[0] = summary(record(ME, { engine: 'codex' }))
    engineConfig = config('off', 'project')
    const { text } = await call(await connect(), 'list_threads')
    expect(text).toContain('其他会话共 2 个')
  })

  it('引擎还没有就绪时没有入口，已连上的工具返回错误', async () => {
    seed()
    const client = await connect()
    const saved = ctx.engine
    ;(ctx as { engine: ThreadsContext['engine'] }).engine = null
    try {
      expect((await call(client, 'list_threads')).isError).toBe(true)
      expect(await server!.entry(record(ME))).toBeNull()
    } finally {
      ;(ctx as { engine: ThreadsContext['engine'] }).engine = saved
    }
  })
})

describe('牵头跨会话回顾', () => {
  const lead = (patch: Partial<LeadReviewRules> = {}) => {
    seed()
    members.add(ME)
    engineConfig = config('all', 'off', true)
    const review = { ...DEFAULT_LEAD_REVIEW, scope: 'all' as const, days: 1, ...patch, turn: 'ch-review-1' }
    ctx.channels!.leadReviewFor = () => review
    return review
  }

  it('同一时间戳的会话跨过 50 条后还能接着列，插入新会话不影响下一页', async () => {
    lead()
    for (let i = 0; i < 54; i++) sessions.push(summary(record('same-' + String(i).padStart(2, '0'))))
    const client = await connect()
    const first = await call(client, 'list_threads', { limit: 50 })
    expect(first.text).toContain('共 56 个')
    const cursor = first.text.match(/cursor="([^"]+)"/)?.[1]
    expect(cursor).toBeTruthy()
    sessions.push(summary(record('latest', { updatedAt: NOW + 1 })))
    const second = await call(client, 'list_threads', { limit: 50, cursor })
    expect(second.text).toContain('本页 6 个')
    expect(second.text).not.toContain('cursor=')
    expect(second.text).not.toContain('latest')
    expect(new Set((first.text + second.text).match(/id=same-\d+/g)).size).toBe(54)
  })

  it('按窗口限制轮次，排除项目、摘要开关、引擎上限和撤权对已连接客户端立即生效', async () => {
    const review = lead({ excluded: ['p2'] })
    const client = await connect()
    const list = await call(client, 'list_threads')
    expect(list.text).not.toMatch(/登录接口|刚建的|远程会话|归档的会话/)
    expect((await call(client, 'list_threads', { days: 2 })).isError).toBe(true)
    expect((await call(client, 'read_thread', { id: SIBLING })).isError).toBe(true)
    expect((await call(client, 'list_threads', { includeFiles: true })).isError).toBe(true)
    review.read = true
    expect((await call(client, 'read_thread', { id: OTHER_PROJECT })).isError).toBe(true)
    const recent = id(7)
    sessions.push(summary(record(recent, { cwd: 'D:/web', planLeft: { itemId: 'a', left: 2, total: 3, next: null } })))
    sessions[1].record.cwd = 'D:\\web'
    itemsOf[recent] = [
      user('范围外的老请求'),
      assistant('旧内容'),
      { ...user('本轮请求'), createdAt: NOW - 100 } as Item,
      {
        kind: 'file_change',
        id: 'change',
        status: 'completed',
        changes: [{ kind: 'update', path: 'src/main.ts', diff: '', added: 1, removed: 0 }],
      },
    ]
    const parallel = id(9)
    sessions.push(summary(record(parallel, { cwd: 'D:/web' })))
    itemsOf[parallel] = itemsOf[recent].slice(-2)
    const details = await call(client, 'list_threads', { includeFiles: true })
    expect(details.text).toContain('改过同一文件')
    delete itemsOf[parallel]
    expect(details.text).toContain('src/main.ts')
    expect(details.text).toContain('同目录')
    expect(details.text).toContain('计划还剩 2 步')
    const read = await call(client, 'read_thread', { id: recent, turn: 1 })
    expect(read.text).toContain('本轮请求')
    expect(read.text).not.toMatch(/老请求|旧内容/)
    review.excluded = []
    engineConfig = config('project')
    expect((await call(client, 'read_thread', { id: OTHER_PROJECT })).isError).toBe(true)
    delete ctx.channels!.leadReviewFor
    expect((await call(client, 'list_threads')).isError).toBe(true)
    delete itemsOf[recent]
  })

  it('超长单轮可完整续读，读盘期间撤销授权不能交回内容', async () => {
    const review = lead({ read: true })
    const client = await connect()
    const target = id(8)
    sessions.push(summary(record(target)))
    const question = { ...user('本轮问题'), createdAt: NOW } as Item
    itemsOf[target] = [question, assistant('长'.repeat(21000) + '最后的答案')]
    const first = await call(client, 'read_thread', { id: target })
    const offset = Number(first.text.match(/offset=(\d+)/)?.[1])
    expect(offset).toBeGreaterThan(0)
    const end = await call(client, 'read_thread', { id: target, turn: 1, count: 2, offset })
    expect(end.text).toContain('最后的答案')
    const engine = ctx.engine!
    const read = engine.historyItems
    try {
      engine.historyItems = async id => {
        const history = await read(id)
        review.read = false
        return history
      }
      const refused = await call(client, 'read_thread', { id: target })
      expect(refused.isError).toBe(true)
      expect(refused.text).not.toContain('本轮问题')
    } finally {
      engine.historyItems = read
      delete itemsOf[target]
    }
  })

  it('向频道外派活要同时满足牵头和引擎两层开关，目标仍要在范围内且权限受限', async () => {
    const review = lead()
    sent.length = 0
    const client = await connect()
    const send = () => call(client, 'send_thread', { id: OTHER_PROJECT, text: '核对接口' })
    sessions[2].record.permissionMode = 'ask'
    expect((await send()).isError).toBe(true)
    review.send = true
    review.excluded = ['p2']
    expect((await send()).isError).toBe(true)
    review.excluded = []
    engineConfig = config('all')
    expect((await send()).isError).toBe(true)
    engineConfig = config('all', 'off', true)
    sessions[2].record.permissionMode = 'full'
    expect((await send()).isError).toBe(true)
    sessions[2].record.permissionMode = 'plan'
    expect((await send()).isError).toBe(false)
    expect(sent).toHaveLength(1)
  })
})

describe('派活 send_thread（D385）', () => {
  const peer = (patch: Partial<SessionRecord> = {}, queue?: SessionSummary['queue']): SessionSummary => ({
    ...summary(record(SIBLING, { title: '后端接口', permissionMode: 'ask', ...patch })),
    ...(queue ? { queue } : {}),
  })
  const setup = (target: SessionSummary = peer()) => {
    sessions = [summary(record(ME, { title: '登录页重构' })), target]
    engineConfig = config('project', 'off', true)
    sent.length = 0
    members = new Set()
    delete itemsOf[ME]
  }

  it('开关关着时没有这个工具、调了也拒绝；开着时有，不是只读', async () => {
    setup()
    engineConfig = config('project')
    const off = await connect()
    expect((await off.listTools()).tools.map(t => t.name)).not.toContain('send_thread')
    expect(await call(off, 'send_thread', { id: SIBLING, text: '加个接口' })).toMatchObject({ isError: true })
    engineConfig = config('project', 'off', true)
    const tool = (await off.listTools()).tools.find(t => t.name === 'send_thread')
    expect(tool?.annotations?.readOnlyHint).toBe(false)
    expect(sent).toEqual([])
  })

  it('交出去：带来源说明、id 用 link- 开头，回复写明之后用 read_thread', async () => {
    setup()
    const result = await call(await connect(), 'send_thread', { id: SIBLING, text: ' 加 POST /auth/remember ' })
    expect(result.isError).toBe(false)
    expect(result.text).toContain('已交给「后端接口」')
    expect(sent).toHaveLength(1)
    expect(sent[0].id).toBe(SIBLING)
    expect(sent[0].text).toBe('〔由会话「登录页重构」派来，按本会话的规则和权限执行〕\n\n加 POST /auth/remember')
    expect(sent[0].clientMessageId).toMatch(/^link-/)
  })

  it.each([
    ['目标开着自动放行', () => setup(peer({ permissionMode: 'full' })), '自动放行'],
    ['目标排队暂停着', () => setup(peer({}, { queued: 1, failed: 0, paused: true })), '排队暂停'],
    ['目标有失败的消息', () => setup(peer({}, { queued: 0, failed: 1, paused: false })), '排队暂停'],
    ['目标是频道成员', () => (setup(), members.add(SIBLING)), '频道成员'],
    ['自己在频道里干活', () => (setup(), members.add(ME)), '你在频道里'],
    ['目标引擎收不了', () => setup(peer({ engine: 'pixel' })), '引擎不能接收'],
    ['看不到（别的项目）', () => setup(peer({ projectId: 'p2' })), '派不了会话'],
  ])('拒绝：%s', async (_name, arrange, message) => {
    arrange()
    const result = await call(await connect(), 'send_thread', { id: SIBLING, text: '加个接口' })
    expect(result).toMatchObject({ isError: true })
    expect(result.text).toContain(message)
    expect(sent).toEqual([])
  })

  it('内容为空、斜杠命令、太长都拒绝', async () => {
    setup()
    const client = await connect()
    for (const text of ['  ', '/compact', 'x'.repeat(8001)])
      expect(await call(client, 'send_thread', { id: SIBLING, text })).toMatchObject({ isError: true })
    expect(sent).toEqual([])
  })

  it('只允许一跳：这一轮是别的会话派来的（含重连生成的 id）就不能再派，中途补充不算新的一轮', async () => {
    setup()
    const client = await connect()
    itemsOf[ME] = [
      { ...user('派来的任务'), id: 'link-abc-reconnect-1' },
      { ...user('补一句'), mode: 'guidance' } as Item,
    ]
    const result = await call(client, 'send_thread', { id: SIBLING, text: '加个接口' })
    expect(result.text).toContain('不能再派')
    itemsOf[ME].push(user('我自己说的新一轮'))
    expect((await call(client, 'send_thread', { id: SIBLING, text: '加个接口' })).isError).toBe(false)
    delete itemsOf[ME]
  })
})
