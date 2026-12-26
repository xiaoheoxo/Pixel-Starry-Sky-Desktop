// 流程（docs/ui/channels-pipeline.md §4）接进频道服务：依赖调度、task_done、审查打回、member_ask、拆流程、没交付的提醒
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { emptySnapshot, type MessageInput } from '@pixelsky/protocol'
import { DEFAULT_LEAD_AUTO, SYSTEM_AUTHOR } from '../../../shared/types/channels'
import type { EngineEvent, HostEvent, ProjectRecord, SessionSummary, UsageRecord } from '@pixelsky/protocol'
import type {
  AgentInput,
  ChannelFlow,
  ChannelMessage,
  AgentMember,
  ChannelTask,
  ChannelTextMessage,
} from '../../../shared/types/channels'
import { ChannelStore } from './store'
import { Channels, SELF_ID, type ChannelsDeps } from './service'

const projects: ProjectRecord[] = [{ id: 'p1', name: 'pixel-web', path: 'D:/web' } as ProjectRecord]

let dir: string
let now: number
let opened: Channels[]
let calls: { channel: string; args: unknown[] }[]
let sessions: SessionSummary[]
/** 假的用量记录（engine:usageList 按 filter.session 取） */
let usage: UsageRecord[]
/** 设了就让 engine:createSession 等它（模拟建会话很慢） */
let slowCreate: Promise<void> | null
/** 设了就让 engine:cancelQueued 等它（模拟停止很慢） */
let slowCancel: Promise<void> | null

const settle = async () => {
  for (let i = 0; i < 10; i++) {
    await new Promise(r => setTimeout(r, 2))
    for (const c of opened) await (c as unknown as { store: ChannelStore }).store.flush()
  }
}

async function open(extra: Partial<ChannelsDeps> = {}): Promise<Channels> {
  const store = new ChannelStore(dir)
  await store.init()
  let n = 0
  const c = new Channels({
    store,
    call: async (channel, args) => {
      calls.push({ channel, args })
      if (channel === 'engine:createSession') {
        if (slowCreate) await slowCreate
        const id = `s${++n}`
        const o = args[0] as { engine: string; permissionMode?: string }
        sessions.push({
          record: { id, projectId: 'p1', engine: o.engine, permissionMode: o.permissionMode ?? 'ask' },
          state: 'idle',
        } as SessionSummary)
        return { id }
      }
      // 和宿主一样改记录（拟计划在共用会话里临时切计划模式要看它）
      if (channel === 'engine:updateSession') {
        const s = sessions.find(x => x.record.id === args[0])
        if (s) s.record = { ...s.record, ...(args[1] as object) }
      }
      if (channel === 'engine:cancelQueued' && slowCancel) await slowCancel
      if (channel === 'engine:cancelQueued') return ''
      if (channel === 'engine:interruptTurn') return true
      if (channel === 'engine:send')
        return { queueId: (args[1] as { clientMessageId: string }).clientMessageId, status: 'queued' }
      if (channel === 'engine:usageList') {
        const q = args[0] as { filter: { session: string }; offset: number; limit: number }
        const all = usage.filter(r => !q.filter.session || r.sessionId === q.filter.session)
        return { records: all.slice(q.offset, q.offset + q.limit), total: all.length, offset: q.offset }
      }
      return null
    },
    emit: () => {},
    machines: () => [{ id: 'local', name: 'PC', connected: true }],
    projects: () => projects,
    sessions: () => sessions,
    machineOf: () => 'local',
    selfName: () => '林夏',
    locale: () => 'zh-CN',
    now: () => ++now,
    channelTools: true,
    alertTimer: false,
    usageRecords: async () => usage,
    // @ 派活先出计划另有测试打开；这里沿用直接派活
    planFirst: false,
    ...extra,
  })
  opened.push(c)
  return c
}

const agent = (name: string): AgentInput => ({
  name,
  engine: 'claude',
  projectId: 'p1',
  copyId: null,
  settings: {},
  instructions: '',
  mode: 'per-task',
})
const sends = () =>
  calls
    .filter(c => c.channel === 'engine:send')
    .map(c => ({ sessionId: c.args[0] as string, ...(c.args[1] as MessageInput) }))
const lastTo = (s: string) =>
  sends()
    .filter(x => x.sessionId === s)
    .at(-1)!
const promptTo = (s: string) => lastTo(s).channelPrompt!
const tasks = (c: Channels, id: string) => c.messages(id).messages.filter((m): m is ChannelTask => m.kind === 'task')
const flowOf = (c: Channels, id: string): ChannelFlow =>
  c.messages(id).messages.find((m): m is ChannelTextMessage => m.kind === 'message' && !!m.flow)!.flow!
const stepOf = (c: Channels, ch: string, id: string) => flowOf(c, ch).steps.find(s => s.id === id)!
const sessionOf = (c: Channels, ch: string, stepId: string) =>
  tasks(c, ch).find(t => t.flow?.stepId === stepId)!.sessionId!
const ev = (sessionId: string, event: EngineEvent): HostEvent => ({ kind: 'session', sessionId, seq: 0, event })
const storeOf = (c: Channels) => (c as unknown as { store: ChannelStore }).store
const gate = () => {
  let release!: () => void
  const wait = new Promise<void>(resolve => (release = resolve))
  return { wait, release }
}
/** 符合条件的消息写盘卡住，直到 release（模拟写盘慢） */
function holdAppend(c: Channels, which: (m: ChannelMessage) => boolean): () => void {
  const store = storeOf(c)
  const g = gate()
  const append = store.append.bind(store)
  vi.spyOn(store, 'append').mockImplementation(async m => {
    if (which(m)) await g.wait
    return append(m)
  })
  return g.release
}

/** 这个会话最后收到的那条消息这一轮做完，回复 reply */
async function endTurn(c: Channels, s: string, reply: string): Promise<void> {
  const x = lastTo(s)
  const turn = `turn-${x.clientMessageId}`
  c.hostEvent(
    ev(s, {
      type: 'item_completed',
      item: { kind: 'user', id: x.clientMessageId, text: '', createdAt: 0, turnId: turn },
    }),
  )
  c.hostEvent(
    ev(s, { type: 'item_completed', item: { kind: 'assistant', id: `a-${turn}`, text: reply, status: 'completed' } }),
  )
  c.hostEvent(ev(s, { type: 'turn_completed', turnId: turn, outcome: 'completed', error: null }))
  await settle()
}

async function setup(extra: Partial<ChannelsDeps> = {}) {
  const c = await open(extra)
  const a = await c.saveMember(null, agent('画师'))
  const b = await c.saveMember(null, agent('程序员'))
  const r = await c.saveMember(null, agent('审查员'))
  const ch = await c.create({ name: 'web', memberIds: [a, b, r] })
  return { c, a, b, r, ch }
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'pixelsky-flow-'))
  now = 1_000_000
  opened = []
  calls = []
  sessions = []
  usage = []
  slowCreate = null
  slowCancel = null
})
afterEach(async () => {
  for (const c of opened) await c.dispose()
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
})

describe('流程调度', () => {
  it('牵头工具只接管可自动放行的排队步骤，同频道其他成员不能使用，已经开工的步骤不能被工具打断', async () => {
    const { c, ch, a, b, r } = await setup()
    await c.update(ch, { lead: r })
    await c.post(ch, { text: '请安排工作', clientId: 'lead' })
    await settle()
    const lead = tasks(c, ch)[0].sessionId!
    const { messageId } = await c.flowAction(ch, {
      type: 'create',
      title: '并行',
      steps: [
        { id: 'a', title: '框架', memberId: a, deps: [] },
        { id: 'b', title: '回放', memberId: a, deps: [] },
      ],
    })
    await c.flowAction(ch, { type: 'start', messageId })
    await settle()
    expect(c.toolThread(lead, messageId)).toContain('回放 · 画师 · 排队中')
    await expect(c.toolReassignStep(sessionOf(c, ch, 'a'), messageId, 2)).rejects.toThrow('主 Agent')
    await expect(c.toolReassignStep(lead, messageId, 1)).rejects.toThrow('开工')
    await c.update(ch, { leadAuto: { ...DEFAULT_LEAD_AUTO, on: false } })
    await expect(c.toolReassignStep(lead, messageId, 2)).rejects.toThrow('自动放行')
    await c.update(ch, { leadAuto: DEFAULT_LEAD_AUTO })
    await c.toolReassignStep(lead, messageId, 2)
    await settle()
    expect(stepOf(c, ch, 'b').memberId).toBe(b)
    expect(tasks(c, ch)).toHaveLength(3)
  })

  it('牵头收到改派指令时不等目录，原卡直接换队列，逆序交付后只汇总一次', async () => {
    const { c, ch, a, b, r } = await setup()
    await c.update(ch, { lead: r })
    const { messageId } = await c.flowAction(ch, {
      type: 'create',
      title: '并行',
      steps: [
        { id: 's7', title: '工作台', memberId: a, deps: [] },
        { id: 's8', title: '回放', memberId: a, deps: [] },
      ],
    })
    await c.flowAction(ch, { type: 'start', messageId })
    await settle()
    const [first, queued] = tasks(c, ch)
    expect(queued.status).toBe('queued')
    const post = { clientId: 'move', text: '@审查员 把第 2 步交给空闲成员' }
    await c.post(ch, post)
    await c.post(ch, post)
    await settle()
    const second = sessionOf(c, ch, 's8')
    expect(tasks(c, ch)).toHaveLength(2)
    expect(stepOf(c, ch, 's8')).toMatchObject({ taskId: queued.id, memberId: b })
    expect(tasks(c, ch)[1]).toMatchObject({ assigneeId: b, id: queued.id })
    expect(second).toBeTruthy()
    expect(calls.some(x => x.channel === 'engine:interruptTurn')).toBe(false)
    c.toolDone(second, { summary: '回放交付' })
    await endTurn(c, second, '回放交付')
    expect(flowOf(c, ch).status).toBe('running')
    c.toolDone(first.sessionId!, { summary: '工作台交付' })
    await endTurn(c, first.sessionId!, '工作台交付')
    expect(flowOf(c, ch).status).toBe('done')
    expect(sends()).toHaveLength(2)
    expect(c.messages(ch).messages.filter(m => m.kind === 'message' && m.flowReceipt)).toHaveLength(1)
  })

  it('已经发给引擎的排队卡撤回失败时保留原成员，只有确认撤回才换人，不停流程也不多算一轮', async () => {
    const { c, ch, a, b } = await setup()
    const { messageId } = await c.flowAction(ch, {
      type: 'create',
      title: '排队撤回',
      steps: [{ id: 'a', title: '回放', memberId: a, deps: [] }],
    })
    await c.flowAction(ch, { type: 'start', messageId })
    await settle()
    const card = tasks(c, ch)[0]
    slowCancel = Promise.reject(new Error('撤回失败'))
    await expect(c.taskAction(card.id, 'reassign', b)).rejects.toThrow('撤回失败')
    expect(tasks(c, ch)[0]).toMatchObject({ transferTo: null, assigneeId: a, sessionId: card.sessionId })
    expect(sends()).toHaveLength(1)
    slowCancel = null
    await c.taskAction(card.id, 'reassign', b)
    await settle()
    expect(tasks(c, ch)).toHaveLength(1)
    expect(tasks(c, ch)[0]).toMatchObject({ id: card.id, assigneeId: b, round: 1 })
    expect(flowOf(c, ch).status).toBe('running')
    expect(sends()).toHaveLength(2)
    expect(sessionOf(c, ch, 'a')).not.toBe(card.sessionId)
  })

  it('执行中等原轮次确认停止后在原副本接手，保留记录与补充，迟到的事件不能替新人交付', async () => {
    let copies = 0
    const { c, ch, a, b, r } = await setup({
      copies: {
        create: async (_, input) => ({ id: 'copy' + ++copies, path: 'D:/copy/' + input.name, branch: input.branch }),
        dirty: async () => false,
        remove: async () => {},
      },
    })
    const { messageId } = await c.flowAction(ch, {
      type: 'create',
      title: '交接',
      steps: [
        { id: 'a', title: '样式', memberId: a, deps: [] },
        { id: 'b', title: '接口', memberId: b, deps: [] },
      ],
    })
    await c.flowAction(ch, { type: 'start', messageId })
    await settle()
    const [card, other] = tasks(c, ch)
    const sid = card.sessionId!
    const id = lastTo(sid).clientMessageId!
    c.hostEvent(ev(sid, { type: 'item_completed', item: { kind: 'user', id, text: '', createdAt: 0, turnId: 'old' } }))
    c.hostEvent(
      ev(sid, {
        type: 'item_completed',
        item: { kind: 'assistant', id: 'progress', text: '已经调好颜色', status: 'completed' },
      }),
    )
    const action = { type: 'reassignStep', messageId, stepId: 'a', memberId: r, from: a, queued: false }
    await expect(c.flowAction(ch, { ...action, queued: true })).rejects.toThrow('重新确认')
    await c.flowAction(ch, action)
    await expect(c.flowAction(ch, action)).rejects.toThrow('重复改派')
    expect(calls.filter(x => x.channel === 'engine:interruptTurn').map(x => x.args)).toEqual([[sid, 'old']])
    expect(sends()).toHaveLength(2)
    await c.post(ch, { clientId: 'more', text: '保留字体', replyToId: card.id })
    expect(() => c.toolDone(sid, { summary: '提前交付' })).toThrow('交接')
    c.hostEvent(ev(sid, { type: 'turn_completed', turnId: 'old', outcome: 'interrupted', error: null }))
    await settle()
    const fresh = sessionOf(c, ch, 'a')
    expect(fresh).not.toBe(sid)
    expect(copies).toBe(2)
    expect(calls.filter(x => x.channel === 'engine:createSession').at(-1)?.args[0]).toMatchObject({ copyId: 'copy1' })
    expect(tasks(c, ch)[0]).toMatchObject({
      id: card.id,
      assigneeId: r,
      round: 2,
      priorTurns: { [a]: [`${sid}:old`] },
      runs: [{ status: 'stopped', sessionId: sid }],
    })
    expect(promptTo(fresh)).toContain('已经调好颜色')
    expect(promptTo(fresh)).toContain('保留字体')
    expect(() => c.toolDone(sid, { summary: '迟到' })).toThrow()
    c.hostEvent(ev(sid, { type: 'turn_completed', turnId: 'old', outcome: 'interrupted', error: null }))
    expect(flowOf(c, ch).status).toBe('running')
    c.toolDone(other.sessionId!, { summary: '接口好了' })
    await endTurn(c, other.sessionId!, '接口好了')
    c.toolDone(fresh, { summary: '接手完工' })
    await endTurn(c, fresh, '完成')
    expect(flowOf(c, ch).status).toBe('done')
    expect(stepOf(c, ch, 'a').result?.summary).toBe('接手完工')
    expect(sends()).toHaveLength(3)
  })

  it('旧的流程首轮只按原会话和步骤恢复卡片，同文手输、其他会话和磁盘原文不动', async () => {
    const { c, ch, a } = await setup()
    const { messageId } = await c.flowAction(ch, {
      type: 'create',
      title: '未读消息角标',
      steps: [{ id: 's1', kind: 'work', title: '检查边界', goal: '仅推演 99 和 100 条', memberId: a, deps: [] }],
    })
    await c.flowAction(ch, { type: 'start', messageId })
    await settle()
    const sent = lastTo(sessionOf(c, ch, 's1'))
    const record = sessions.find(s => s.record.id === sent.sessionId)!.record
    const old = { kind: 'user' as const, id: sent.clientMessageId, text: '旧版内部提示', createdAt: 1, turnId: 't' }
    const typed = { ...old, id: 'manual' }
    const opened = { snapshot: emptySnapshot(record, [old, typed]), seq: 1 }
    const restored = c.restoreFlowTurns(opened)
    expect(restored.snapshot.items[0]).toMatchObject({
      text: '① 检查边界\n仅推演 99 和 100 条',
      origin: sent.origin,
    })
    expect(restored.snapshot.items[1]).toBe(typed)
    expect(opened.snapshot.items[0].kind === 'user' && opened.snapshot.items[0].text).toBe('旧版内部提示')
    const other = { snapshot: emptySnapshot({ ...record, id: 'another' }, [old]), seq: 1 }
    expect(c.restoreFlowTurns(other)).toBe(other)
    expect(c.restoreFlowTurns(restored)).toBe(restored)

    // 已显示为卡片的旧记录只补编号和引用，不把后来修改的计划套到原消息上。
    const origin = { ...sent.origin!, flow: { ...sent.origin!.flow!, assignment: undefined } }
    const card = { ...old, origin, text: sent.text }
    const legacy = { snapshot: emptySnapshot(record, [card]), seq: 1 }
    expect(c.restoreFlowTurns(legacy).snapshot.items[0]).toMatchObject({ text: sent.text, origin: sent.origin })
    expect(card.origin.flow.assignment).toBeUndefined()
    const changed = { snapshot: emptySnapshot(record, [{ ...card, text: '① 旧的目标' }]), seq: 1 }
    expect(c.restoreFlowTurns(changed)).toBe(changed)
  })

  it('并行步骤逆序交付，等最后的关卡通过才在频道回一次，只有工具交付的结果也能看到', async () => {
    const { c, a, b, ch } = await setup()
    const { messageId } = await c.flowAction(ch, {
      type: 'create',
      title: '登录页',
      steps: [
        { id: 'a', title: '贴图', memberId: a, deps: [], kind: 'work', gate: true },
        { id: 'b', title: '按钮', memberId: b, deps: [], kind: 'work' },
      ],
    })
    const reports = (service: Channels) =>
      service.messages(ch).messages.filter((m): m is ChannelTextMessage => m.kind === 'message' && !!m.flowReceipt)
    await c.flowAction(ch, { type: 'start', messageId })
    await settle()
    const first = sessionOf(c, ch, 'a')
    const second = sessionOf(c, ch, 'b')
    c.toolDone(second, { summary: '按钮就绪', open: ['还没验证窄屏'] })
    await endTurn(c, second, '请看按钮')
    expect(reports(c)).toHaveLength(0)
    c.toolDone(first, { headline: '贴图已导出', summary: '贴图的详细说明' })
    await endTurn(c, first, '')
    expect(reports(c)).toHaveLength(0)
    await c.flowAction(ch, { type: 'gate', messageId, stepId: 'a', decision: 'approve' })
    await settle()
    expect(reports(c)).toEqual([
      expect.objectContaining({
        authorId: SYSTEM_AUTHOR,
        replyToId: messageId,
        text: expect.stringContaining('流程已完成，2 位成员共交付 2 步。'),
      }),
    ])
    expect(reports(c)[0].text).toMatch(/① 画师 · 贴图已导出\n② 程序员 · 按钮就绪\n.*还没验证窄屏/)
    expect(c.messages(ch).messages.at(-1)?.id).toBe(reports(c)[0].id)
    expect(sends()).toHaveLength(2)
    expect(reports(await open())).toEqual(reports(c))
  })

  it('① 交付 → ② 带着 ① 的结果开始 → ③ 打回 → ② 第 2 轮 → ③ 再审通过 → ④ 汇总 → 流程完成', async () => {
    const { c, a, b, r, ch } = await setup()
    const { messageId } = await c.flowAction(ch, {
      type: 'create',
      title: '登录页新按钮',
      steps: [
        { id: 's1', title: '画贴图', memberId: a, deps: [], kind: 'work' },
        { id: 's2', title: '写代码', memberId: b, deps: ['s1'], kind: 'work', settings: { effort: 'high' } },
        { id: 's3', title: '审查代码', memberId: r, deps: [], kind: 'review', target: 's2' },
        { id: 's4', title: '汇总', memberId: r, deps: ['s3'], kind: 'summary' },
      ],
    })
    await expect(c.flowAction(ch, { type: 'resume', messageId })).resolves.toEqual({ messageId })
    await c.flowAction(ch, { type: 'start', messageId })
    await settle()
    expect(sends()).toHaveLength(1)
    const s1 = sessionOf(c, ch, 's1')
    expect(lastTo(s1)).toMatchObject({
      text: '① 画贴图',
      origin: {
        channelId: ch,
        assigneeId: a,
        flow: { messageId, stepId: 's1', title: '登录页新按钮' },
        sources: [{ kind: 'step', authorId: SELF_ID, sourceMessageId: messageId, end: '① 画贴图'.length }],
      },
    })
    expect(promptTo(s1)).toContain('① 画贴图')
    expect(promptTo(s1)).not.toMatch(/程序员|审查员|整个流程|D:\/web|attachment_read|headline|git add -A/)
    expect(c.toolThread(s1)).toContain('① 画贴图 · 画师 · 排队中')
    const id = lastTo(s1).clientMessageId!
    c.hostEvent(
      ev(s1, { type: 'item_completed', item: { kind: 'user', id, text: '', createdAt: 0, turnId: `turn-${id}` } }),
    )
    expect(c.toolThread(s1)).toContain('① 画贴图 · 画师 · 进行中')
    expect(c.toolThread(s1)).toContain('② 写代码 · 程序员')
    expect(c.toolDone(s1, { summary: '贴图画好了', files: ['assets/btn.png'] })).toContain('已交付')
    expect(() => c.toolDone(s1, { summary: '再交一次' })).toThrow('已经交付过了')
    await endTurn(c, s1, '画好了')
    // 迟到的调用不记到别的卡上
    expect(() => c.toolDone(s1, { summary: '晚了' })).toThrow('不在流程里')
    expect(stepOf(c, ch, 's1')).toMatchObject({ status: 'delivered', result: { summary: '贴图画好了' } })

    const s2 = sessionOf(c, ch, 's2')
    expect(lastTo(s2).origin?.flow?.assignment).toEqual({
      number: 2,
      titleLength: '写代码'.length,
      deps: [{ id: 's1', number: 1, title: '画贴图', memberName: '画师' }],
    })
    expect(promptTo(s2)).toContain('① 画贴图（画师）：贴图画好了')
    expect(promptTo(s2)).toContain('assets/btn.png')
    // 这一步的临时设置用在新开的会话上
    const created = calls.filter(x => x.channel === 'engine:createSession').map(x => x.args[0] as { effort?: string })
    expect(created[1].effort).toBe('high')
    c.toolDone(s2, { summary: '按钮写好了' })
    await endTurn(c, s2, '写好了')

    const s3 = sessionOf(c, ch, 's3')
    expect(lastTo(s3).text).toBe('③ 审查代码')
    expect(promptTo(s3)).toContain('② 写代码（程序员）：按钮写好了')
    expect(promptTo(s3)).toContain('只读审查')
    expect(promptTo(s3)).not.toMatch(/git (add|commit|diff|status)|画师|贴图画好了/)
    // 审查自己跑检查、不自己改（docs/ui/channels-pipeline.md §12 第 4 条）
    expect(promptTo(s3)).toContain('不要采信前一步说的测试结果')
    expect(() => c.toolDone(s3, { summary: '有问题' })).toThrow('verdict')
    expect(() => c.toolDone(s3, { summary: '有问题', verdict: 'reject' })).toThrow('issues')
    c.toolDone(s3, { summary: '有问题', verdict: 'reject', issues: ['按钮没对齐'] })
    await endTurn(c, s3, '打回')
    expect(stepOf(c, ch, 's2')).toMatchObject({ status: 'running', rejects: 1 })
    expect(stepOf(c, ch, 's3').status).toBe('pending')
    expect(lastTo(s2)).toMatchObject({
      text: '按钮没对齐',
      origin: { round: 2, sources: [{ kind: 'revision', authorId: r }] },
    })
    expect(promptTo(s2)).toContain('1. 按钮没对齐')
    expect(promptTo(s2)).toContain('第 1 / 3 次')

    c.toolDone(s2, { summary: '对齐了' })
    await endTurn(c, s2, '改好了')
    // 再审用原来那张卡、原来的会话
    expect(tasks(c, ch).filter(t => t.flow?.stepId === 's3')).toHaveLength(1)
    expect(lastTo(s3)).toMatchObject({ text: '对齐了', origin: { sources: [{ kind: 'reviewAgain', authorId: b }] } })
    expect(promptTo(s3)).toContain('按你的意见改过了')
    expect(promptTo(s3)).toContain('对齐了')
    c.toolDone(s3, { summary: '没问题了', verdict: 'pass' })
    await endTurn(c, s3, '通过')

    const s4 = sessionOf(c, ch, 's4')
    expect(s4).not.toBe(s3)
    const prompt = promptTo(s4)
    expect(prompt).toContain('这是最后一步')
    // 汇总分开验证过的和只是声称的（§12 第 5 条）
    expect(prompt).toContain('只是声称的分开写')
    expect(prompt).toContain('贴图画好了')
    expect(prompt).toContain('对齐了')
    c.toolDone(s4, { summary: '都做完了' })
    await endTurn(c, s4, '总结')
    expect(flowOf(c, ch).status).toBe('done')
    // 步骤的回复里提到同事不另外派活
    expect(tasks(c, ch)).toHaveLength(4)
  })

  it('一步两个审核人：都审完才定，有人打回就合在一起发回去，改完两个都重审，都通过才往下', async () => {
    const { c, a, b, r, ch } = await setup()
    const { messageId } = await c.flowAction(ch, {
      type: 'create',
      title: '登录页',
      steps: [
        { id: 's1', title: '写代码', memberId: b, deps: [], kind: 'work' },
        { id: 's2', title: '审代码', memberId: r, deps: ['s1'], kind: 'review', target: 's1' },
        { id: 's3', title: '再审', memberId: a, deps: ['s1'], kind: 'review', target: 's1' },
        { id: 's4', title: '汇总', memberId: r, deps: ['s2', 's3'], kind: 'summary' },
      ],
    })
    await c.flowAction(ch, { type: 'start', messageId })
    await settle()
    const s1 = sessionOf(c, ch, 's1')
    c.toolDone(s1, { summary: '写好了' })
    await endTurn(c, s1, '好了')
    const s2 = sessionOf(c, ch, 's2')
    const s3 = sessionOf(c, ch, 's3')
    c.toolDone(s2, { summary: '不行', verdict: 'reject', issues: ['没处理空值'] })
    await endTurn(c, s2, '打回')
    // 另一个还在审：先不发回去
    expect(stepOf(c, ch, 's1').status).toBe('delivered')
    c.toolDone(s3, { summary: '可以', verdict: 'pass' })
    await endTurn(c, s3, '通过')
    expect(stepOf(c, ch, 's1')).toMatchObject({ status: 'running', rejects: 1 })
    expect(stepOf(c, ch, 's2').status).toBe('pending')
    expect(stepOf(c, ch, 's3').status).toBe('pending')
    expect(promptTo(s1)).toContain('1. 没处理空值')

    c.toolDone(s1, { summary: '补了空值' })
    await endTurn(c, s1, '改好了')
    expect(promptTo(s2)).toContain('补了空值')
    expect(promptTo(s3)).toContain('补了空值')
    c.toolDone(s2, { summary: '好了', verdict: 'pass' })
    await endTurn(c, s2, '通过')
    expect(tasks(c, ch).some(t => t.flow?.stepId === 's4')).toBe(false)
    c.toolDone(s3, { summary: '好了', verdict: 'pass' })
    await endTurn(c, s3, '通过')
    expect(tasks(c, ch).some(t => t.flow?.stepId === 's4')).toBe(true)
    expect(stepOf(c, ch, 's1').rejects).toBe(1)
  })

  it('草稿里换执行人、定审核人（可以几个，同一人可审几步）；开工后不能再这样改', async () => {
    const { c, a, b, r, ch } = await setup()
    const { messageId } = await c.flowAction(ch, {
      type: 'create',
      title: '登录页',
      steps: [
        { id: 's1', title: '写代码', memberId: b, deps: [], kind: 'work' },
        { id: 's2', title: '补测试', memberId: b, deps: ['s1'], kind: 'work' },
      ],
    })
    await c.flowAction(ch, { type: 'setMember', messageId, stepId: 's1', memberId: a })
    await c.flowAction(ch, { type: 'setReviewers', messageId, stepId: 's1', memberIds: [r, b, r] })
    await c.flowAction(ch, { type: 'setReviewers', messageId, stepId: 's2', memberIds: [r] })
    let steps = flowOf(c, ch).steps
    expect(steps.find(s => s.id === 's1')?.memberId).toBe(a)
    const reviewsOf = (id: string) => steps.filter(s => s.kind === 'review' && s.target === id)
    expect(reviewsOf('s1').map(s => s.memberId)).toEqual([r, b])
    expect(reviewsOf('s1')[0].title).toBe('审核：写代码')
    expect(reviewsOf('s2').map(s => s.memberId)).toEqual([r])
    // 下游等 s1 的全部审核
    expect(steps.find(s => s.id === 's2')?.deps.sort()).toEqual(
      reviewsOf('s1')
        .map(s => s.id)
        .sort(),
    )
    // 去掉一个：只删它
    await c.flowAction(ch, { type: 'setReviewers', messageId, stepId: 's1', memberIds: [b] })
    steps = flowOf(c, ch).steps
    expect(reviewsOf('s1').map(s => s.memberId)).toEqual([b])
    expect(steps.find(s => s.id === 's2')?.deps).toEqual([reviewsOf('s1')[0].id])
    await expect(c.flowAction(ch, { type: 'setMember', messageId, stepId: 's1', memberId: 'nobody' })).rejects.toThrow(
      '不在频道里',
    )
    await c.flowAction(ch, { type: 'start', messageId })
    await expect(c.flowAction(ch, { type: 'setReviewers', messageId, stepId: 's1', memberIds: [] })).rejects.toThrow(
      '不能再改',
    )
  })

  it('做完了没 task_done：提醒一次；第二次还没有就停下，出现在「需要你」里；继续后再提醒', async () => {
    const { c, a, ch } = await setup()
    const { messageId } = await c.flowAction(ch, {
      type: 'create',
      title: '画图',
      steps: [{ id: 's1', title: '画贴图', memberId: a, deps: [], kind: 'work' }],
    })
    await c.flowAction(ch, { type: 'start', messageId })
    await settle()
    const s1 = sessionOf(c, ch, 's1')
    await endTurn(c, s1, '画好了')
    expect(lastTo(s1).origin?.sources[0].kind).toBe('reminder')
    expect(promptTo(s1)).toContain('还没有调用 task_done')
    expect(sends()).toHaveLength(2)
    await endTurn(c, s1, '真的画好了')
    expect(sends()).toHaveLength(2)
    expect(flowOf(c, ch)).toMatchObject({ status: 'paused', paused: { reason: 'no-delivery', stepId: 's1' } })
    expect(c.state().needs?.some(n => n.kind === 'flow' && n.pause === 'no-delivery')).toBe(true)

    await c.flowAction(ch, { type: 'resume', messageId })
    await settle()
    expect(sends()).toHaveLength(3)
    c.toolDone(s1, { summary: '好了' })
    await endTurn(c, s1, '好了')
    expect(flowOf(c, ch).status).toBe('done')
  })

  it('member_ask：对方在做时等它这一轮做完再答；回答转给提问的人；对方空闲时马上答', async () => {
    const { c, a, b, ch } = await setup()
    const { messageId } = await c.flowAction(ch, {
      type: 'create',
      title: '并行',
      steps: [
        { id: 's1', title: '画贴图', memberId: a, deps: [], kind: 'work' },
        { id: 's2', title: '写代码', memberId: b, deps: [], kind: 'work' },
      ],
    })
    await c.flowAction(ch, { type: 'start', messageId })
    await settle()
    const s1 = sessionOf(c, ch, 's1')
    const s2 = sessionOf(c, ch, 's2')
    await expect(c.toolAsk(s2, '程序员', '自己问自己')).rejects.toThrow('不能交给你自己')
    expect(await c.toolAsk(s2, '画师', '按钮多大？')).toContain('问题已发给 画师')
    await expect(c.toolAsk(s2, '画师', '再问')).rejects.toThrow('已经问过')
    await endTurn(c, s2, '等回答')
    expect(stepOf(c, ch, 's2').status).toBe('asking')
    // 画师还在做：问题排在它这一轮后面
    expect(sends().filter(x => x.sessionId === s1)).toHaveLength(1)
    c.toolDone(s1, { summary: '贴图好了' })
    await endTurn(c, s1, '画好了')
    expect(lastTo(s1)).toMatchObject({
      text: '按钮多大？',
      origin: { sources: [{ kind: 'question', authorName: '程序员' }] },
    })
    expect(promptTo(s1)).toContain('程序员（流程里的另一个成员）问你')
    expect(promptTo(s1)).toContain('按钮多大？')
    // 回答的那一轮不能 task_done
    expect(() => c.toolDone(s1, { summary: 'x' })).toThrow('回答别的成员')
    await endTurn(c, s1, '48 像素')
    expect(stepOf(c, ch, 's1').status).toBe('delivered')
    expect(stepOf(c, ch, 's2').status).toBe('running')
    expect(lastTo(s2)).toMatchObject({ text: '48 像素', origin: { sources: [{ kind: 'result', authorName: '画师' }] } })
    expect(promptTo(s2)).toContain('画师 的回答')
    expect(promptTo(s2)).toContain('48 像素')

    // 画师已经交付、空闲：马上答
    const before = sends().length
    await c.toolAsk(s2, '画师', '颜色呢？')
    await settle()
    expect(sends()).toHaveLength(before + 1)
    expect(promptTo(s1)).toContain('颜色呢？')
    expect(flowOf(c, ch).asks).toHaveLength(2)
  })

  it('让成员拆流程：交回的步骤成为草稿，成员名字不对时报错让它改；SSH 之外的校验沿用草稿校验', async () => {
    const { c, a, ch } = await setup()
    const { messageId } = await c.flowAction(ch, {
      type: 'create',
      title: '登录页',
      planner: { memberId: a, request: '做一个登录页新按钮' },
    })
    await settle()
    expect(flowOf(c, ch)).toMatchObject({ status: 'planning' })
    const s = tasks(c, ch)[0].sessionId!
    expect(lastTo(s)).toMatchObject({ text: '做一个登录页新按钮', origin: { flow: { stepId: '' } } })
    expect(c.toolScope(s)).toBe('plan')
    expect(promptTo(s)).toContain('做一个登录页新按钮')
    expect(promptTo(s)).toContain('- 程序员')
    expect(() => c.toolDone(s, { summary: '拆好了', steps: [{ title: '写', member: '路人' }] })).toThrow('不在频道里')
    c.toolDone(s, {
      summary: '拆好了',
      steps: [
        { title: '写代码', member: '程序员' },
        { title: '审查', member: '审查员', kind: 'review', target: 1 },
      ],
    })
    await endTurn(c, s, '拆好了')
    const f = flowOf(c, ch)
    expect(f.status).toBe('draft')
    expect(f.steps.map(x => [x.title, x.deps])).toEqual([
      ['写代码', []],
      ['审查', ['s1']],
    ])
    await expect(c.flowAction(ch, { type: 'discard', messageId })).resolves.toEqual({ messageId })
    expect(flowOf(c, ch).status).toBe('stopped')
  })

  it('按模板拟计划：软件展开步骤；改动小、检查通过时可选的审查由软件跳过', async () => {
    const { c, a, b, r, ch } = await setup({
      runChecks: async () => ({
        id: 'k1',
        at: 0,
        status: 'done',
        items: [
          { kind: 'command', label: 'typecheck', command: 'tsc', status: 'pass', exitCode: 0, ms: 1, output: '' },
        ],
      }),
    })
    const { messageId } = await c.flowAction(ch, {
      type: 'create',
      title: '按钮',
      planner: { memberId: a, request: '加一个按钮' },
    })
    await settle()
    const plan = tasks(c, ch)[0].sessionId!
    c.toolDone(plan, {
      summary: '拆好了',
      template: 'std',
      research: [{ title: '找入口', goal: '按钮放哪' }],
      changes: [{ title: '加按钮', goal: '页面上多一个按钮', member: '程序员' }],
      review: '审查员',
    })
    await endTurn(c, plan, '拆好了')
    const f = flowOf(c, ch)
    expect(f).toMatchObject({ status: 'draft', template: 'std' })
    expect(f.steps.map(x => [x.role ?? x.kind, x.memberId, x.deps])).toEqual([
      ['research', a, []],
      ['change', b, ['s1']],
      ['review', r, ['s2']],
    ])
    await c.flowAction(ch, { type: 'start', messageId })
    await settle()
    const s1 = sessionOf(c, ch, 's1')
    expect(promptTo(s1)).toContain('只调研')
    c.toolDone(s1, { summary: '放在顶栏', files: ['src/Bar.tsx:10-20'] })
    await endTurn(c, s1, '好了')
    const s2 = sessionOf(c, ch, 's2')
    expect(promptTo(s2)).toContain('放在顶栏')
    c.toolDone(s2, { summary: '加好了' })
    await endTurn(c, s2, '好了')
    await settle()
    // 这一轮没记到改动：不用审，软件直接跳过，流程结束
    expect(stepOf(c, ch, 's3')).toMatchObject({ status: 'delivered', skipped: true })
    expect(flowOf(c, ch).status).toBe('done')
    expect(c.messages(ch).messages.at(-1)).toMatchObject({
      flowReceipt: true,
      text: expect.stringContaining('2 位成员共交付 2 步。\n跳过了 1 项可选审查。'),
    })
  })

  it('频道把打回上限设成 1：打回一次照常发回，第二次停下；改设置不影响已经建好的流程', async () => {
    const { c, a, r, ch } = await setup()
    const steps = [
      { id: 's1', title: '写代码', memberId: a, deps: [], kind: 'work' as const },
      { id: 's2', title: '审查', memberId: r, deps: [], kind: 'review' as const, target: 's1' },
    ]
    const old = await c.flowAction(ch, { type: 'create', title: '旧流程', steps })
    await c.update(ch, { maxRejects: 1 })
    const oldFlow = c.messages(ch).messages.find(m => m.id === old.messageId)
    expect(oldFlow?.kind === 'message' && oldFlow.flow?.maxRejects).toBe(3)
    const { messageId } = await c.flowAction(ch, { type: 'create', title: '新流程', steps })
    await c.flowAction(ch, { type: 'start', messageId })
    await settle()
    // 上限 1：第一次打回照常发回去，第二次停下
    const s1 = sessionOf(c, ch, 's1')
    for (let i = 0; i < 2; i++) {
      c.toolDone(s1, { summary: `第 ${i + 1} 版` })
      await endTurn(c, s1, '写好了')
      const s2 = sessionOf(c, ch, 's2')
      c.toolDone(s2, { summary: '不行', verdict: 'reject', issues: ['不对'] })
      await endTurn(c, s2, '打回')
    }
    const fresh = c.messages(ch).messages.find(m => m.id === messageId)
    expect(fresh?.kind === 'message' && fresh.flow).toMatchObject({
      maxRejects: 1,
      status: 'paused',
      paused: { reason: 'reject-limit', stepId: 's2' },
    })
  })

  it('打回到上限时你已经点了暂停：照样记成「打回到上限」，继续后再打回一次；交付后卡上的追加要求不改交付', async () => {
    const { c, a, r, ch } = await setup()
    const { messageId } = await c.flowAction(ch, {
      type: 'create',
      title: '审查循环',
      steps: [
        { id: 's1', title: '写代码', memberId: a, deps: [], kind: 'work' },
        { id: 's2', title: '审查', memberId: r, deps: [], kind: 'review', target: 's1' },
      ],
    })
    await c.flowAction(ch, { type: 'start', messageId })
    await settle()
    const s1 = sessionOf(c, ch, 's1')
    for (let i = 0; i < 4; i++) {
      c.toolDone(s1, { summary: `第 ${i + 1} 版` })
      await endTurn(c, s1, '写好了')
      const s2 = sessionOf(c, ch, 's2')
      c.toolDone(s2, { summary: '不行', verdict: 'reject', issues: ['还是不对'] })
      if (i === 3) await c.flowAction(ch, { type: 'pause', messageId })
      await endTurn(c, s2, '打回')
    }
    expect(flowOf(c, ch)).toMatchObject({ status: 'paused', paused: { reason: 'reject-limit', stepId: 's2' } })
    expect(stepOf(c, ch, 's1')).toMatchObject({ status: 'delivered', rejects: 3 })
    await c.flowAction(ch, { type: 'resume', messageId })
    await settle()
    expect(promptTo(s1)).toContain('第 4 / 4 次')
    expect(stepOf(c, ch, 's1')).toMatchObject({ status: 'running', rejects: 4 })

    c.toolDone(s1, { summary: '第 5 版' })
    await endTurn(c, s1, '写好了')
    const s2 = sessionOf(c, ch, 's2')
    c.toolDone(s2, { summary: '可以了', verdict: 'pass' })
    await endTurn(c, s2, '通过')
    expect(flowOf(c, ch).status).toBe('done')
    // 流程完成后在交付过的卡上追加要求：流程不动
    const card = tasks(c, ch).find(t => t.flow?.stepId === 's1')!
    await c.post(ch, { text: '@画师 顺便加个注释', threadId: card.id, clientId: 'more' })
    await settle()
    expect(() => c.toolDone(s1, { summary: 'x' })).toThrow('已经交付过了')
    await endTurn(c, s1, '加好了')
    expect(flowOf(c, ch).status).toBe('done')
    expect(stepOf(c, ch, 's1').result?.summary).toBe('第 5 版')
  })

  it('不是流程里的活调用 task_done 报错；草稿有问题时不能开始', async () => {
    const { c, a, ch } = await setup()
    await c.post(ch, { text: '@画师 画个图', clientId: 'x' })
    await settle()
    expect(() => c.toolDone(sends()[0].sessionId, { summary: 'x' })).toThrow('不在流程里')
    const { messageId } = await c.flowAction(ch, {
      type: 'create',
      title: '空',
      steps: [{ id: 's1', title: '', memberId: a, deps: [], kind: 'work' }],
    })
    await expect(c.flowAction(ch, { type: 'start', messageId })).rejects.toThrow('还没写要做什么')
  })
})

describe('开工后删一步', () => {
  it('删还没开始的中间一步：下游改接它的上游，审它的一起删；上游交付后下游照常开始', async () => {
    const { c, a, b, ch } = await setup()
    const { messageId } = await c.flowAction(ch, {
      type: 'create',
      title: '删一步',
      steps: [
        { id: 's1', title: '画贴图', memberId: a, deps: [], kind: 'work' },
        { id: 's2', title: '写代码', memberId: b, deps: ['s1'], kind: 'work' },
        { id: 's3', title: '审代码', memberId: a, deps: ['s2'], kind: 'review', target: 's2' },
        { id: 's4', title: '写文档', memberId: b, deps: ['s3'], kind: 'work' },
      ],
    })
    await c.flowAction(ch, { type: 'start', messageId })
    await settle()
    // 已经开始的不能删
    await expect(c.flowAction(ch, { type: 'removeStep', messageId, stepId: 's1' })).rejects.toThrow('已经开始了')
    await c.flowAction(ch, { type: 'removeStep', messageId, stepId: 's2' })
    expect(flowOf(c, ch).steps.map(s => [s.id, s.deps])).toEqual([
      ['s1', []],
      ['s4', ['s1']],
    ])
    const s1 = sessionOf(c, ch, 's1')
    c.toolDone(s1, { summary: '画好了' })
    await endTurn(c, s1, '画好了')
    await settle()
    expect(stepOf(c, ch, 's4').status).toBe('running')
  })

  it('删掉的是别人在等的最后一步：其余都交付了，流程直接完成；草稿和只剩一步时不能这样删', async () => {
    const { c, a, b, ch } = await setup()
    const { messageId } = await c.flowAction(ch, {
      type: 'create',
      title: '删末端',
      steps: [
        { id: 's1', title: '画贴图', memberId: a, deps: [], kind: 'work' },
        { id: 's2', title: '写文档', memberId: b, deps: ['s1'], kind: 'work' },
      ],
    })
    await expect(c.flowAction(ch, { type: 'removeStep', messageId, stepId: 's2' })).rejects.toThrow('草稿')
    await c.flowAction(ch, { type: 'start', messageId })
    await settle()
    const s1 = sessionOf(c, ch, 's1')
    c.toolDone(s1, { summary: '画好了' })
    await c.flowAction(ch, { type: 'pause', messageId })
    await endTurn(c, s1, '画好了')
    await c.flowAction(ch, { type: 'removeStep', messageId, stepId: 's2' })
    await c.flowAction(ch, { type: 'resume', messageId })
    await settle()
    expect(flowOf(c, ch).status).toBe('done')
  })
})

describe('流程第二批（docs/ui/channels-pipeline.md §6）', () => {
  it('人工关卡：交付后等你确认，下游不开始；打回要写原因，同一张卡再来一轮；通过后接着走', async () => {
    const { c, a, b, ch } = await setup()
    const { messageId } = await c.flowAction(ch, {
      type: 'create',
      title: '先看贴图',
      steps: [
        { id: 's1', title: '画贴图', memberId: a, deps: [], kind: 'work', gate: true },
        { id: 's2', title: '写代码', memberId: b, deps: ['s1'], kind: 'work' },
      ],
    })
    await c.flowAction(ch, { type: 'start', messageId })
    await settle()
    const s1 = sessionOf(c, ch, 's1')
    c.toolDone(s1, { summary: '三张按钮图' })
    await endTurn(c, s1, '画好了')
    expect(stepOf(c, ch, 's1').status).toBe('gated')
    expect(tasks(c, ch).some(t => t.flow?.stepId === 's2')).toBe(false)
    expect(c.state().needs?.some(n => n.pause === 'gate' && n.stepId === 's1')).toBe(true)
    await expect(c.flowAction(ch, { type: 'gate', messageId, stepId: 's1', decision: 'reject' })).rejects.toThrow(
      '写一句',
    )
    await c.flowAction(ch, { type: 'gate', messageId, stepId: 's1', decision: 'reject', note: '按钮再圆一点' })
    await settle()
    expect(promptTo(s1)).toContain('按钮再圆一点')
    expect(stepOf(c, ch, 's1').status).toBe('running')
    c.toolDone(s1, { summary: '改圆了' })
    await endTurn(c, s1, '改好了')
    expect(stepOf(c, ch, 's1').status).toBe('gated')
    // 等你确认等了很久：时长不算，通过后接着走
    now += 300 * 60_000
    await c.checkAlerts()
    expect(flowOf(c, ch).status).toBe('running')
    await c.flowAction(ch, { type: 'gate', messageId, stepId: 's1', decision: 'approve' })
    await settle()
    expect(stepOf(c, ch, 's1').status).toBe('delivered')
    expect(flowOf(c, ch).status).toBe('running')
    expect(promptTo(sessionOf(c, ch, 's2'))).toContain('改圆了')
    await expect(c.flowAction(ch, { type: 'gate', messageId, stepId: 's1', decision: 'approve' })).rejects.toThrow(
      '不在等你确认',
    )
  })

  it('停止流程时等你确认的步骤也停下', async () => {
    const { c, a, ch } = await setup()
    const { messageId } = await c.flowAction(ch, {
      type: 'create',
      title: '停',
      steps: [{ id: 's1', title: '画贴图', memberId: a, deps: [], kind: 'work', gate: true }],
    })
    await c.flowAction(ch, { type: 'start', messageId })
    await settle()
    const s1 = sessionOf(c, ch, 's1')
    c.toolDone(s1, { summary: '好了' })
    await endTurn(c, s1, '好了')
    await c.flowAction(ch, { type: 'stop', messageId })
    expect(stepOf(c, ch, 's1').status).toBe('stopped')
    expect(c.state().needs?.some(n => n.pause === 'gate')).toBe(false)
  })

  it('护栏：轮次到上限就停下，继续再给一整份；时长超了巡检时停下', async () => {
    const { c, a, b, ch } = await setup()
    const { messageId } = await c.flowAction(ch, {
      type: 'create',
      title: '护栏',
      limits: { rounds: 2, minutes: null },
      steps: [
        { id: 's1', title: '画贴图', memberId: a, deps: [], kind: 'work' },
        { id: 's2', title: '写代码', memberId: b, deps: ['s1'], kind: 'work' },
      ],
    })
    await c.flowAction(ch, { type: 'start', messageId })
    await settle()
    const s1 = sessionOf(c, ch, 's1')
    c.toolDone(s1, { summary: '好了' })
    await endTurn(c, s1, '好了')
    const s2 = sessionOf(c, ch, 's2')
    // 用了 2 轮：没交付时不再提醒，停在护栏上
    await endTurn(c, s2, '写了一半')
    expect(flowOf(c, ch)).toMatchObject({ status: 'paused', paused: { reason: 'limit', limit: 'rounds' } })
    const before = sends().length
    await c.flowAction(ch, { type: 'resume', messageId })
    await settle()
    expect(sends()).toHaveLength(before + 1)
    expect(promptTo(s2)).toContain('还没有调用 task_done')
    expect(flowOf(c, ch).since?.rounds).toBe(2)
    c.toolDone(s2, { summary: '写完了' })
    await endTurn(c, s2, '写完了')
    expect(flowOf(c, ch).status).toBe('done')

    // 没设护栏的按默认上限开始；时长到了巡检时停下
    const other = await c.flowAction(ch, {
      type: 'create',
      title: '时长',
      steps: [{ id: 's1', title: '慢活', memberId: a, deps: [], kind: 'work' }],
    })
    await c.flowAction(ch, { type: 'start', messageId: other.messageId })
    await settle()
    const f = c.messages(ch).messages.find(m => m.id === other.messageId) as ChannelTextMessage
    expect(f.flow?.limits).toEqual({ rounds: 12, minutes: 120 })
    now += 121 * 60_000
    await c.checkAlerts()
    const g = c.messages(ch).messages.find(m => m.id === other.messageId) as ChannelTextMessage
    expect(g.flow?.paused).toMatchObject({ reason: 'limit', limit: 'time' })
  })

  it('护栏的时长不算等你确认权限的时间（docs/ui/im-channel-ease.md §2 A）', async () => {
    const { c, a, ch } = await setup()
    const { messageId } = await c.flowAction(ch, {
      type: 'create',
      title: '等审批',
      limits: { rounds: null, minutes: 120 },
      steps: [{ id: 's1', title: '跑测试', memberId: a, deps: [], kind: 'work' }],
    })
    await c.flowAction(ch, { type: 'start', messageId })
    await settle()
    const s1 = sessionOf(c, ch, 's1')
    const id = lastTo(s1).clientMessageId
    c.hostEvent(
      ev(s1, {
        type: 'item_completed',
        item: { kind: 'user', id, text: '', createdAt: 0, turnId: 'turn-' + id },
      } as unknown as EngineEvent),
    )
    c.hostEvent(
      ev(s1, {
        type: 'approval_request',
        request: { requestId: 'r1', itemId: null, kind: 'command', title: 't', command: 'pnpm test', alwaysScopes: [] },
      } as unknown as EngineEvent),
    )
    await settle()
    // 等你确认了 3 个小时：巡检不停
    now += 180 * 60_000
    await c.checkAlerts()
    expect(flowOf(c, ch).status).toBe('running')
    // 答了之后计时起点往后挪这么久：再过 1 小时还没到上限，再过 1 小时多才到
    c.hostEvent(ev(s1, { type: 'approval_resolved', requestId: 'r1' }))
    await settle()
    now += 60 * 60_000
    await c.checkAlerts()
    expect(flowOf(c, ch).status).toBe('running')
    now += 61 * 60_000
    await c.checkAlerts()
    expect(flowOf(c, ch)).toMatchObject({ status: 'paused', paused: { reason: 'limit', limit: 'time' } })
  })

  it('并行的步骤各用一个副本；汇总在主目录合并；做完删副本；交付的文件规整成相对路径', async () => {
    const created: { name: string; branch: string; base: string }[] = []
    const removed: string[] = []
    const { c, a, b, r, ch } = await setup({
      copies: {
        create: async (_projectId, input) => {
          created.push(input)
          return { id: `c${created.length}`, branch: input.branch, path: `D:/copies/${input.name}` }
        },
        remove: async id => void removed.push(id),
        dirty: async () => false,
      },
    })
    const { messageId } = await c.flowAction(ch, {
      type: 'create',
      title: '并行',
      steps: [
        { id: 's1', title: '画贴图', memberId: a, deps: [], kind: 'work' },
        { id: 's2', title: '写代码', memberId: b, deps: [], kind: 'work' },
        { id: 's3', title: '合并汇总', memberId: r, deps: ['s1', 's2'], kind: 'summary' },
      ],
    })
    await c.flowAction(ch, { type: 'start', messageId })
    await settle()
    const tag = messageId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 6)
    expect(created.map(x => [x.branch, x.base])).toEqual([
      [`pixelsky/flow-${tag}-a`, ''],
      [`pixelsky/flow-${tag}-b`, ''],
    ])
    const sessionsMade = calls
      .filter(x => x.channel === 'engine:createSession')
      .map(x => x.args[0] as { copyId?: string })
    expect(sessionsMade.map(x => x.copyId)).toEqual(['c1', 'c2'])
    const s1 = sessionOf(c, ch, 's1')
    expect(promptTo(s1)).toContain(`分支 pixelsky/flow-${tag}-a`)
    expect(stepOf(c, ch, 's1').copy).toMatchObject({ id: 'c1' })
    const reply = c.toolDone(s1, {
      summary: '图好了',
      files: [`D:/copies/flow-${tag}-a/img/btn.png`, '../x', 'C:/other/y'],
    })
    expect(reply).toContain('没有记下')
    await endTurn(c, s1, '好了')
    expect(stepOf(c, ch, 's1').result?.files).toEqual(['img/btn.png'])
    const s2 = sessionOf(c, ch, 's2')
    c.toolDone(s2, { summary: '代码好了' })
    await endTurn(c, s2, '好了')
    const s3 = sessionOf(c, ch, 's3')
    const last = calls.filter(x => x.channel === 'engine:createSession').at(-1)!.args[0] as { copyId?: string }
    expect(last.copyId).toBeUndefined()
    expect(promptTo(s3)).toContain(`pixelsky/flow-${tag}-a`)
    expect(promptTo(s3)).toContain('git merge --no-ff')
    expect(promptTo(s3).split('这是最后一步').length).toBe(2)
    c.toolDone(s3, { summary: '合好了' })
    await endTurn(c, s3, '合好了')
    expect(flowOf(c, ch).status).toBe('done')
    expect(flowOf(c, ch).land).toBeUndefined()
    await settle()
    expect(removed.sort()).toEqual(['c1', 'c2'])
  })

  it('汇合时主目录有你自己没提交的改动：不停下，在副本里合并；做完自动合并回主目录，合不进去等你点', async () => {
    let dirty = false
    const created: { name: string; branch: string; base: string }[] = []
    const removed: string[] = []
    const merges: { branch: string; message: string }[] = []
    const commits: string[] = []
    let mainDirty = true
    const { c, a, b, r, ch } = await setup({
      copies: {
        create: async (_projectId, input) => {
          created.push(input)
          return { id: `c${created.length}`, branch: input.branch, path: `D:/copies/${input.name}` }
        },
        remove: async id => void removed.push(id),
        dirty: async () => dirty,
        commit: async sessionId => void commits.push(sessionId),
        squashMerge: async (_projectId, branch, message) => {
          merges.push({ branch, message })
          return mainDirty
            ? { ok: false, failure: { kind: 'dirty', action: 'merge', detail: '', remedies: [] }, status: null }
            : { ok: true, commit: 'abcdef1234', merged: true, status: {} as never }
        },
      },
    })
    const { messageId } = await c.flowAction(ch, {
      type: 'create',
      title: '并行',
      steps: [
        { id: 's1', title: '画贴图', memberId: a, deps: [], kind: 'work' },
        { id: 's2', title: '写代码', memberId: b, deps: [], kind: 'work' },
        { id: 's3', title: '合并汇总', memberId: r, deps: ['s1', 's2'], kind: 'summary' },
      ],
    })
    await c.flowAction(ch, { type: 'start', messageId })
    await settle()
    const tag = messageId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 6)
    for (const id of ['s1', 's2']) {
      const s = sessionOf(c, ch, id)
      c.toolDone(s, { summary: `${id} 好了` })
      dirty = id === 's2'
      await endTurn(c, s, '好了')
    }
    // 主目录脏：汇合这一步照常开始，在新副本（基于主目录当前提交）里合并前面两个分支
    expect(flowOf(c, ch).status).toBe('running')
    expect(created.at(-1)).toEqual({ name: `flow-${tag}-c`, branch: `pixelsky/flow-${tag}-c`, base: '' })
    const last = calls.filter(x => x.channel === 'engine:createSession').at(-1)!.args[0] as { copyId?: string }
    expect(last.copyId).toBe('c3')
    expect(stepOf(c, ch, 's3')).toMatchObject({ copy: { id: 'c3' }, mergeFrom: ['s1', 's2'] })
    expect(flowOf(c, ch).land).toMatchObject({ status: 'pending', branch: `pixelsky/flow-${tag}-c`, path: 'D:/web' })
    const s3 = sessionOf(c, ch, 's3')
    const text = promptTo(s3)
    expect(text).toContain(`分支 pixelsky/flow-${tag}-c`)
    expect(text).toContain(`pixelsky/flow-${tag}-a`)
    expect(text).toContain(`pixelsky/flow-${tag}-b`)
    expect(text).toContain('git merge --no-ff')
    c.toolDone(s3, { summary: '合好了' })
    await endTurn(c, s3, '合好了')
    await settle()
    // 流程做完：替汇合提交、删副本，试着合并回主目录；主目录还脏，留在 pending 等你点
    expect(flowOf(c, ch).status).toBe('done')
    expect(commits).toContain(s3)
    expect(removed.sort()).toEqual(['c1', 'c2', 'c3'])
    expect(merges).toEqual([{ branch: `pixelsky/flow-${tag}-c`, message: '并行\n\n合好了' }])
    expect(flowOf(c, ch).land?.status).toBe('pending')
    await expect(c.flowAction(ch, { type: 'land', messageId })).rejects.toThrow('主目录有没提交的改动')
    mainDirty = false
    await c.flowAction(ch, { type: 'land', messageId })
    expect(flowOf(c, ch).land).toMatchObject({ status: 'merged', commit: 'abcdef1234' })
    await expect(c.flowAction(ch, { type: 'land', messageId })).rejects.toThrow('不用合并')
  })

  it('先定接口再并行（同一项目）：①自己在副本里做；交付后替它提交，②③从①的分支分出去；主目录有你的改动只提示，不停下', async () => {
    const created: { name: string; branch: string; base: string }[] = []
    const commits: string[] = []
    const { c, a, b, r, ch } = await setup({
      copies: {
        create: async (_projectId, input) => {
          created.push(input)
          return { id: `c${created.length}`, branch: input.branch, path: `D:/copies/${input.name}` }
        },
        remove: async () => {},
        // 主目录一直有你自己没提交的改动
        dirty: async () => true,
        commit: async sessionId => void commits.push(sessionId),
      },
    })
    const { messageId } = await c.flowAction(ch, {
      type: 'create',
      title: '先定接口',
      steps: [
        { id: 's1', title: '定共用接口', memberId: a, deps: [], kind: 'work' },
        { id: 's2', title: '主进程实现', memberId: b, deps: ['s1'], kind: 'work' },
        { id: 's3', title: '界面实现', memberId: r, deps: ['s1'], kind: 'work' },
      ],
    })
    await c.flowAction(ch, { type: 'start', messageId })
    await settle()
    const tag = messageId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 6)
    // ① 是分叉点：一开始就建自己的副本，基于主目录的当前提交
    expect(created).toEqual([expect.objectContaining({ branch: `pixelsky/flow-${tag}-a`, base: '' })])
    expect(flowOf(c, ch).wip).toBe('D:/web')
    const s1 = sessionOf(c, ch, 's1')
    expect(promptTo(s1)).toContain(`分支 pixelsky/flow-${tag}-a`)
    c.toolDone(s1, { summary: '接口定好了' })
    await endTurn(c, s1, '好了')
    // 不停下；②③从 ① 的分支分出去，分之前替 ① 提交了一次
    expect(flowOf(c, ch).status).toBe('running')
    expect(commits).toContain(s1)
    expect(created.slice(1).map(x => x.base)).toEqual([`pixelsky/flow-${tag}-a`, `pixelsky/flow-${tag}-a`])
    expect(stepOf(c, ch, 's2').status).toBe('running')
    expect(stepOf(c, ch, 's3').status).toBe('running')
  })

  it('不同项目的并行步骤：不建副本、不查主目录、不让前一步提交，直接各自开工', async () => {
    projects.push({ id: 'p2', name: 'core', path: 'D:/core' } as ProjectRecord)
    try {
      const created: unknown[] = []
      let asked = 0
      const c = await open({
        copies: {
          create: async (_projectId, input) => {
            created.push(input)
            return { id: 'x', branch: input.branch, path: 'D:/x' }
          },
          remove: async () => {},
          dirty: async () => (asked++, true),
        },
      })
      const a = await c.saveMember(null, agent('架构'))
      const r = await c.saveMember(null, agent('界面'))
      const core = await c.saveMember(null, { ...agent('Core'), projectId: 'p2' })
      const ch = await c.create({ name: 'mods', memberIds: [a, r, core] })
      const { messageId } = await c.flowAction(ch, {
        type: 'create',
        title: '跨项目',
        steps: [
          { id: 's1', title: '定共用接口', memberId: a, deps: [], kind: 'work' },
          { id: 's2', title: 'Core 侧实现', memberId: core, deps: ['s1'], kind: 'work' },
          { id: 's3', title: '界面实现', memberId: r, deps: ['s1'], kind: 'work' },
        ],
      })
      await c.flowAction(ch, { type: 'start', messageId })
      await settle()
      const s1 = sessionOf(c, ch, 's1')
      expect(promptTo(s1)).not.toContain('后面的步骤会从这个目录')
      c.toolDone(s1, { summary: '接口定好了' })
      await endTurn(c, s1, '好了')
      expect(flowOf(c, ch).status).toBe('running')
      expect(stepOf(c, ch, 's2').status).toBe('running')
      expect(stepOf(c, ch, 's3').status).toBe('running')
      expect(created).toEqual([])
      expect(asked).toBe(0)
    } finally {
      projects.pop()
    }
  })

  it('汇合前算出几个分支都改了的文件；交付的要点、要定的事和「没做完」交给后面的步骤', async () => {
    const changed: Record<string, string[]> = {}
    const { c, a, b, r, ch } = await setup({
      copies: {
        create: async (_projectId, input) => ({
          id: input.name,
          branch: input.branch,
          path: `D:/copies/${input.name}`,
        }),
        remove: async () => {},
        dirty: async () => false,
        changed: async (_projectId, branch) => changed[branch] ?? [],
      },
    })
    const { messageId } = await c.flowAction(ch, {
      type: 'create',
      title: '导出',
      steps: [
        { id: 's1', title: '主进程', memberId: a, deps: [], kind: 'work' },
        { id: 's2', title: '界面', memberId: b, deps: [], kind: 'work' },
        { id: 's3', title: '合并汇总', memberId: r, deps: ['s1', 's2'], kind: 'summary' },
      ],
    })
    await c.flowAction(ch, { type: 'start', messageId })
    await settle()
    const tag = messageId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 6)
    changed[`pixelsky/flow-${tag}-a`] = ['src/main/export.ts', 'src/shared/types.ts', 'src/preload/index.ts']
    changed[`pixelsky/flow-${tag}-b`] = ['src/shared/types.ts', 'src/renderer/Export.tsx', 'src/preload/index.ts']
    const s1 = sessionOf(c, ch, 's1')
    c.toolDone(s1, {
      summary: '通道写好了',
      points: ['导出走 `export:run`', ''],
      open: ['大文件分块写没做', ' ', 42],
      decide: ['默认存到哪'],
    })
    await endTurn(c, s1, '好了')
    expect(stepOf(c, ch, 's1').result).toMatchObject({
      points: ['导出走 `export:run`'],
      open: ['大文件分块写没做'],
      decide: ['默认存到哪'],
    })
    const s2 = sessionOf(c, ch, 's2')
    c.toolDone(s2, { summary: '按钮好了' })
    await endTurn(c, s2, '好了')
    expect(stepOf(c, ch, 's2').result?.open).toBeUndefined()
    expect(stepOf(c, ch, 's2').result?.points).toBeUndefined()
    expect(stepOf(c, ch, 's3').overlap).toEqual([
      { path: 'src/shared/types.ts', steps: ['s1', 's2'] },
      { path: 'src/preload/index.ts', steps: ['s1', 's2'] },
    ])
    const prompt = promptTo(sessionOf(c, ch, 's3'))
    expect(prompt).toContain('- src/shared/types.ts（①、②）')
    expect(prompt).toContain('· 导出走 `export:run`')
    expect(prompt).toContain('没做完 / 没验证：默认存到哪；大文件分块写没做')
  })
})

describe('流程第三批（docs/ui/channels-pipeline.md §8）', () => {
  it('任务卡记下真正开始的时间（第一轮，不含排队）', async () => {
    const { c, a, ch } = await setup()
    const { messageId } = await c.flowAction(ch, {
      type: 'create',
      title: '计时',
      steps: [{ id: 's1', title: '画贴图', memberId: a, deps: [], kind: 'work' }],
    })
    await c.flowAction(ch, { type: 'start', messageId })
    await settle()
    const s1 = sessionOf(c, ch, 's1')
    expect(tasks(c, ch)[0].startedAt ?? null).toBeNull()
    c.toolDone(s1, { summary: '好了' })
    await endTurn(c, s1, '好了')
    const card = tasks(c, ch)[0]
    expect(card.startedAt).toBeGreaterThan(card.at)
    expect(card.endedAt).toBeGreaterThan(card.startedAt!)
  })

  it('牵头设成一直用同一个会话：拆流程发进那个会话，每轮临时切计划模式、结束切回；会话正忙时照旧新开（D368）', async () => {
    const { c, ch } = await setup()
    const lead = await c.saveMember(null, { ...agent('牵头'), mode: 'shared', settings: { permissionMode: 'edits' } })
    await c.addMember(ch, lead)
    await c.update(ch, { lead })
    // 先 @ 它聊一轮：建出共用会话
    await c.post(ch, { text: '@牵头 先看看登录页的代码', clientId: 'q0' })
    await settle()
    const shared = tasks(c, ch)[0].sessionId!
    await endTurn(c, shared, '看完了')
    const modes = () =>
      calls
        .filter(x => x.channel === 'engine:updateSession' && x.args[0] === shared)
        .map(x => (x.args[1] as { permissionMode?: string }).permissionMode)
    const created = calls.filter(x => x.channel === 'engine:createSession').length

    await c.post(ch, { text: '帮我把登录页改成两步验证', clientId: 'q1', plan: true })
    await c.post(ch, { text: '顺便把注册页也改了吧谢谢', clientId: 'q2' })
    await settle()
    const plan = tasks(c, ch).at(-1)!
    expect(plan.flow?.stepId).toBe('')
    expect(plan.sessionId).toBe(shared)
    expect(calls.filter(x => x.channel === 'engine:createSession')).toHaveLength(created)
    expect(promptTo(shared)).toContain('先拟计划，不要动手')
    // 切计划模式排在发消息前面
    const at = (pred: (x: (typeof calls)[number]) => boolean) => calls.findIndex(pred)
    expect(
      at(x => x.channel === 'engine:updateSession' && x.args[0] === shared) <
        at(
          x =>
            x.channel === 'engine:send' &&
            (x.args[1] as MessageInput).channelPrompt?.includes('先拟计划，不要动手') === true,
        ),
    ).toBe(true)
    expect(modes()).toEqual(['plan'])

    // 接着说的那一轮：先切回，再切计划模式发；结束后切回原来的权限
    await endTurn(c, shared, '两步验证用短信验证码就行。')
    expect(lastTo(shared)).toMatchObject({
      text: '顺便把注册页也改了吧谢谢',
      origin: { round: 2, sources: [{ kind: 'followUp', authorId: SELF_ID }] },
    })
    expect(promptTo(shared)).toContain('顺便把注册页也改了吧谢谢')
    expect(modes()).toEqual(['plan', 'edits', 'plan'])
    await endTurn(c, shared, '注册页也一样。')
    expect(modes()).toEqual(['plan', 'edits', 'plan', 'edits'])
    expect(sessions.find(s => s.record.id === shared)?.record.permissionMode).toBe('edits')

    // 共用会话正在跑（你自己在里面聊）：照旧新开计划会话，共用会话的权限不动
    sessions.find(s => s.record.id === shared)!.state = 'running'
    await c.post(ch, { text: '做一个新的设置页并且审查一遍', clientId: 'q3', plan: true })
    await settle()
    const fresh = tasks(c, ch).at(-1)!
    expect(fresh.sessionId).not.toBe(shared)
    expect(calls.filter(x => x.channel === 'engine:createSession').at(-1)?.args[0]).toMatchObject({
      permissionMode: 'plan',
    })
    expect(modes()).toHaveLength(4)
    // 切过去、切回来都不记成新会话的默认权限
    expect(
      calls
        .filter(x => x.channel === 'engine:updateSession' && x.args[0] === shared)
        .every(x => (x.args[1] as { rememberChoices?: boolean }).rememberChoices === false),
    ).toBe(true)
  })

  it('拟计划那一轮按原来的权限答：原来完全放行的命令直接放行、计划确认拒绝、提问照常弹；原来不是完全放行的照常弹（D373）', async () => {
    const { c, ch } = await setup()
    const ask = (s: string, requestId: string, request: Record<string, unknown>) =>
      c.hostEvent(
        ev(s, {
          type: 'approval_request',
          request: { requestId, itemId: null, title: 't', alwaysScopes: [], ...request },
        } as unknown as EngineEvent),
      )
    // 这一轮开始了（用户条目出现）才认权限请求
    const begin = (s: string) =>
      c.hostEvent(
        ev(s, {
          type: 'item_completed',
          item: {
            kind: 'user',
            id: lastTo(s).clientMessageId,
            text: '',
            createdAt: 0,
            turnId: 'turn-' + lastTo(s).clientMessageId,
          },
        }),
      )
    const answers = () =>
      calls
        .filter(x => x.channel === 'engine:answer')
        .map(x => [x.args[1], (x.args[2] as { type: string }).type] as const)
    const lead = await c.saveMember(null, { ...agent('牵头'), mode: 'shared', settings: { permissionMode: 'full' } })
    await c.addMember(ch, lead)
    await c.update(ch, { lead })
    await c.post(ch, { text: '@牵头 先看看登录页的代码', clientId: 'u0' })
    await settle()
    const shared = tasks(c, ch)[0].sessionId!
    // 不是拟计划的活：不代答
    begin(shared)
    ask(shared, 'r-chat', { kind: 'command', command: 'git log' })
    await endTurn(c, shared, '看完了')
    expect(answers()).toEqual([])

    await c.post(ch, { text: '帮我把登录页改成两步验证', clientId: 'u1', plan: true })
    await settle()
    expect(tasks(c, ch).at(-1)?.sessionId).toBe(shared)
    begin(shared)
    ask(shared, 'r1', { kind: 'command', command: 'git log --oneline' })
    ask(shared, 'r2', { kind: 'tool', toolName: 'WebFetch' })
    ask(shared, 'r3', { kind: 'plan', plan: '# 计划' })
    ask(shared, 'r4', { kind: 'question', questions: [] })
    await settle()
    expect(answers()).toEqual([
      ['r1', 'allow'],
      ['r2', 'allow'],
      ['r3', 'deny'],
    ])
    expect(
      (calls.find(x => x.channel === 'engine:answer' && x.args[1] === 'r3')!.args[2] as { message: string }).message,
    ).toContain('task_done')
    // 提问照常挂在卡上等你
    expect(
      storeOf(c)
        .runs.get(tasks(c, ch).at(-1)!.id)
        ?.requests.map(r => r.requestId),
    ).toEqual(['r4'])
    c.hostEvent(ev(shared, { type: 'approval_resolved', requestId: 'r4' }))
    await endTurn(c, shared, '只是个问题')

    // 原来是「自动改文件」的成员：新开的计划会话里照常弹
    const other = await c.saveMember(null, { ...agent('写手'), settings: { permissionMode: 'edits' } })
    await c.addMember(ch, other)
    await c.update(ch, { lead: other })
    await c.post(ch, { text: '做一个新的设置页并且审查一遍', clientId: 'u2', plan: true })
    await settle()
    const fresh = tasks(c, ch).at(-1)!.sessionId!
    expect(fresh).not.toBe(shared)
    begin(fresh)
    ask(fresh, 'r5', { kind: 'command', command: 'git status' })
    await settle()
    expect(answers().map(a => a[0])).not.toContain('r5')
    await endTurn(c, fresh, '只是个问题')

    // 一直用同一个会话、成员设置是「自动改文件」，但你在会话里切成了完全放行；会话正忙另开了计划会话：按那个会话的档放行
    const third = await c.saveMember(null, { ...agent('三号'), mode: 'shared', settings: { permissionMode: 'edits' } })
    await c.addMember(ch, third)
    await c.update(ch, { lead: third })
    await c.post(ch, { text: '@三号 先看看注册页的代码', clientId: 'u3' })
    await settle()
    const own = tasks(c, ch).at(-1)!.sessionId!
    await endTurn(c, own, '看完了')
    const rec = sessions.find(s => s.record.id === own)!
    rec.record = { ...rec.record, permissionMode: 'full' }
    rec.state = 'running'
    await c.post(ch, { text: '把注册页也改成两步验证吧', clientId: 'u4', plan: true })
    await settle()
    const side = tasks(c, ch).at(-1)!.sessionId!
    expect(side).not.toBe(own)
    begin(side)
    ask(side, 'r6', { kind: 'command', command: 'git log' })
    await settle()
    expect(answers().at(-1)).toEqual(['r6', 'allow'])
  })

  it('「拟计划」开关：频道启用后第一次默认开、之后默认关；关着接着它上一件（做完了接着用对话、在做就追加进那一轮）；@ 它同一套', async () => {
    const { c, ch } = await setup()
    const lead = await c.saveMember(null, { ...agent('牵头'), settings: { permissionMode: 'edits' } })
    await c.addMember(ch, lead)
    await c.update(ch, { planFirst: true, lead })
    const flows = () => c.messages(ch).messages.filter((m): m is ChannelTextMessage => m.kind === 'message' && !!m.flow)
    // 第一次：默认开，拟计划；它直接回答了（流程停下、没有步骤）
    expect(c.route(ch, { text: '帮我看看登录页为什么这么慢' })).toEqual({
      kind: 'lead',
      memberId: lead,
      plan: { on: true, last: null },
    })
    await c.post(ch, { text: '帮我看看登录页为什么这么慢', clientId: 'f1' })
    await settle()
    expect(flows()).toHaveLength(1)
    const planned = tasks(c, ch).at(-1)!
    await endTurn(c, planned.sessionId!, '是图片太大了，已经说明原因。')
    expect(flows()[0].flow?.status).toBe('stopped')

    // 之后默认关：普通任务卡、按成员的权限开会话（计划模式的会话不接着用），不再拟计划
    expect(c.route(ch, { text: '那就把图片压缩一下吧' })).toMatchObject({ kind: 'lead', plan: { on: false } })
    await c.post(ch, { text: '那就把图片压缩一下吧', clientId: 'f2' })
    await settle()
    expect(flows()).toHaveLength(1)
    const next = tasks(c, ch).at(-1)!
    expect(next.assigneeId).toBe(lead)
    expect(next.flow ?? null).toBeNull()
    expect(next.sessionId).not.toBe(planned.sessionId)
    expect(calls.filter(x => x.channel === 'engine:createSession').at(-1)?.args[0]).toMatchObject({
      permissionMode: 'edits',
    })

    // 还在做时接着说：追加进这一轮，不另开卡，消息下面标「已交给」
    expect(c.route(ch, { text: '旧的图先别删，加个备份' })).toMatchObject({
      plan: { on: false, last: { title: next.title, running: true } },
    })
    const { message, tasks: sent } = await c.post(ch, { text: '旧的图先别删，加个备份', clientId: 'f3' })
    await settle()
    expect(sent).toEqual([next.id])
    expect(message.handed).toEqual({ memberId: lead, round: 1 })
    expect(tasks(c, ch)).toHaveLength(2)
    await endTurn(c, next.sessionId!, '压缩好了')
    expect(lastTo(next.sessionId!).text).toContain('旧的图先别删，加个备份')
    await endTurn(c, next.sessionId!, '备份好了')

    // 做完了再说：新开一张卡，接着用上一件的对话
    await c.post(ch, { text: '顺便把首页的图也压一下', clientId: 'f4' })
    await settle()
    const third = tasks(c, ch).at(-1)!
    expect(third.id).not.toBe(next.id)
    expect(third.sessionId).toBe(next.sessionId)
    await endTurn(c, next.sessionId!, '也压好了')

    // @ 牵头同一套：默认关，接着做；它还在做时 @ 它是另派一件，排在后面另开一张卡（不并进正在做的）
    await c.post(ch, { text: '@牵头 再看看注册页的图', clientId: 'f5' })
    await settle()
    expect(flows()).toHaveLength(1)
    const fourth = tasks(c, ch).at(-1)!
    expect(fourth.sessionId).toBe(next.sessionId)
    const { tasks: queued } = await c.post(ch, { text: '@牵头 还有设置页的图', clientId: 'f5b' })
    await settle()
    expect(queued).toHaveLength(1)
    expect(queued[0]).not.toBe(fourth.id)
    await endTurn(c, next.sessionId!, '看完了')
    await settle()
    await endTurn(c, next.sessionId!, '也看完了')

    // 打开开关：这一条照常拟计划（不管隔多久，默认都不变）
    now += 24 * 60 * 60_000
    expect(c.route(ch, { text: '做一个新的设置页并且审查一遍' })).toMatchObject({ plan: { on: false } })
    await c.post(ch, { text: '做一个新的设置页并且审查一遍', clientId: 'f6', plan: true })
    await settle()
    expect(flows()).toHaveLength(2)
    expect(flows()[1].flow).toMatchObject({ status: 'planning', planner: { mention: true } })

    // 频道关了「第一次先出计划」：新成员第一次也默认关
    await c.update(ch, { planFirst: false })
    const other = await c.saveMember(null, agent('新人'))
    await c.addMember(ch, other)
    expect(c.route(ch, { text: '@新人 帮忙看一下这个报错' })).toMatchObject({ plan: { on: false } })
  })

  it('牵头在共用会话里的上一项活刚结束（宿主还没标成空闲）：排着的拆流程照样发进共用会话（D368）', async () => {
    const { c, ch } = await setup()
    const lead = await c.saveMember(null, { ...agent('牵头'), mode: 'shared', settings: { permissionMode: 'edits' } })
    await c.addMember(ch, lead)
    await c.update(ch, { lead })
    await c.post(ch, { text: '@牵头 先看看登录页的代码', clientId: 'r0' })
    await settle()
    const shared = tasks(c, ch)[0].sessionId!
    const s = sessions.find(x => x.record.id === shared)!
    s.state = 'running'
    // 牵头手上有活：拆流程排在后面
    await c.post(ch, { text: '帮我把登录页改成两步验证', clientId: 'r1', plan: true })
    await settle()
    expect(tasks(c, ch).at(-1)?.sessionId ?? null).toBeNull()
    // 宿主先通知这一轮结束、随后才标成空闲：结束那一刻会话还是「在跑」
    await endTurn(c, shared, '看完了')
    const plan = tasks(c, ch).at(-1)!
    expect(plan.flow?.stepId).toBe('')
    expect(plan.sessionId).toBe(shared)
    expect(s.record.permissionMode).toBe('plan')
  })

  it('牵头成员：不带 @ 的需求自动拆成流程；一次只拆一个；@、只记一笔、斜杠、讨论串不触发；直接回答时不留草稿', async () => {
    const { c, a, b, ch } = await setup()
    await expect(c.update(ch, { lead: 'nobody' })).rejects.toThrow('牵头成员')
    // 没设牵头：只是留言
    await c.post(ch, { text: '帮我把登录页改成两步验证', clientId: 'p0' })
    await settle()
    expect(sends()).toHaveLength(0)

    await c.update(ch, { planFirst: true, lead: a })
    expect(c.state().channels.find(x => x.id === ch)?.lead).toBe(a)
    await c.post(ch, { text: '好的', clientId: 'p1', route: 'note' })
    await c.post(ch, { text: '/compact 现在整理一下上下文', clientId: 'p2' })
    await settle()
    expect(sends()).toHaveLength(0)

    await c.post(ch, { text: '帮我把登录页改成两步验证', clientId: 'p3' })
    await c.post(ch, { text: '顺便把注册页也改了吧谢谢', clientId: 'p4' })
    await settle()
    const flows = () => c.messages(ch).messages.filter((m): m is ChannelTextMessage => m.kind === 'message' && !!m.flow)
    expect(flows()).toHaveLength(1)
    expect(flows()[0].flow).toMatchObject({ status: 'planning', planner: { memberId: a, auto: true } })
    expect(tasks(c, ch)[0].title).toContain('牵头处理')
    const s = tasks(c, ch)[0].sessionId!
    expect(promptTo(s)).toContain('你是这个频道的牵头成员')

    // 拆的时候接着说的（p4）排在这一轮后面，交给牵头一起看
    await endTurn(c, s, '两步验证用短信验证码就行。')
    expect(flows()[0].flow?.status).toBe('planning')
    expect(lastTo(s).text).toContain('顺便把注册页也改了吧谢谢')
    // 只是问题：不调 task_done 直接回答，流程不留草稿
    await endTurn(c, s, '注册页也一样。')
    expect(flows()[0].flow?.status).toBe('stopped')

    // 有 @ 的照常派活，不交给牵头
    await c.post(ch, { text: '@程序员 写一下单元测试吧', clientId: 'p5', plan: false })
    await settle()
    expect(flows()).toHaveLength(1)
    expect(tasks(c, ch).at(-1)?.assigneeId).toBe(b)

    // 再来一条需求：这次拆成几步，变成草稿等你确认（只拆出一步的直接派活，见下一个用例）
    await c.post(ch, { text: '做一个新的设置页并且审查一遍', clientId: 'p6', plan: true })
    await settle()
    const planning = tasks(c, ch).at(-1)!
    expect(planning.assigneeId).toBe(a)
    c.toolDone(planning.sessionId!, {
      summary: '拆好了',
      steps: [
        { title: '写设置页', member: '程序员' },
        { title: '审查', member: '审查员', deps: [1] },
      ],
    })
    await endTurn(c, planning.sessionId!, '拆好了')
    expect(flows().at(-1)?.flow?.status).toBe('draft')

    // 讨论串里的不触发
    await c.post(ch, { text: '这个设置页也要支持深色主题', threadId: planning.id, clientId: 'p7' })
    await settle()
    expect(flows()).toHaveLength(2)

    // 牵头被移出频道：设置清掉
    await c.removeMember(ch, a)
    expect(c.state().channels.find(x => x.id === ch)?.lead).toBeNull()
  })

  it('回归：牵头拟计划失败关掉提案写明原因；旧提案不再吞之后的话，补充的消息标出补到哪份', async () => {
    const { c, a, b, ch } = await setup()
    await c.update(ch, { planFirst: true, lead: a })
    const flows = () => c.messages(ch).messages.filter((m): m is ChannelTextMessage => m.kind === 'message' && !!m.flow)
    const msg = (text: string) =>
      c.messages(ch).messages.find((m): m is ChannelTextMessage => m.kind === 'message' && m.text === text)!

    // 拟计划那一轮失败：提案关掉、写明原因，不留空草稿
    await c.post(ch, { text: '帮我把登录页改成两步验证', clientId: 'p1' })
    await settle()
    const s1 = tasks(c, ch)[0].sessionId!
    const x = lastTo(s1)
    c.hostEvent(
      ev(s1, {
        type: 'item_completed',
        item: { kind: 'user', id: x.clientMessageId, text: '', createdAt: 0, turnId: 'k' },
      }),
    )
    c.hostEvent(ev(s1, { type: 'turn_completed', turnId: 'k', outcome: 'failed', error: '额度不足' }))
    // 宿主每轮结束都紧跟一个队列事件；不在队列里（没有自动重连）才算失败
    c.hostEvent(ev(s1, { type: 'queue', items: [], paused: true }))
    await settle()
    expect(flows()[0].flow).toMatchObject({ status: 'stopped', planFailed: { error: '额度不足' } })

    // 接着说的另开一份；拟的期间紧接着说的算补充，消息上标出补到哪份
    await c.post(ch, { text: '再把注册页也改成两步验证', clientId: 'p2', plan: true })
    await c.post(ch, { text: '注册页要支持手机号登录', clientId: 'p3' })
    await settle()
    expect(flows()).toHaveLength(2)
    const second = flows()[1]
    expect(msg('再把注册页也改成两步验证').refined ?? null).toBeNull()
    expect(msg('注册页要支持手机号登录').refined).toEqual({ messageId: second.id, title: second.flow!.title })
    const planner = tasks(c, ch).at(-1)!
    c.toolDone(planner.sessionId!, {
      summary: '拆好了',
      steps: [
        { title: '改注册页', member: '程序员' },
        { title: '审查', member: '审查员', deps: [1] },
      ],
    })
    await endTurn(c, planner.sessionId!, '拆好了')
    // 排在后面的补充（手机号登录）接着看一轮，没改就还是这份草稿
    expect(lastTo(planner.sessionId!).text).toContain('注册页要支持手机号登录')
    await endTurn(c, planner.sessionId!, '手机号登录已经包含在第一步里')
    expect(flows()[1].flow?.status).toBe('draft')

    // 中间聊了别的：草稿不再接话，新的需求交给牵头另开一张卡
    await c.post(ch, { text: '@程序员 看一下 README 有没有错字', clientId: 'p4', plan: false })
    await settle()
    expect(tasks(c, ch).at(-1)?.assigneeId).toBe(b)
    await c.post(ch, { text: '首页的按钮也改成蓝色的吧', clientId: 'p5', plan: true })
    await settle()
    expect(flows()).toHaveLength(3)
    expect(msg('首页的按钮也改成蓝色的吧').refined ?? null).toBeNull()
    expect(flows()[1].flow?.status).toBe('draft')

    // 回复旧草稿卡：照样补充到那份（后面有更新的提案也一样）
    await c.post(ch, { text: '第二步换成画师来审', replyToId: second.id, clientId: 'p6' })
    await settle()
    expect(msg('第二步换成画师来审').refined?.messageId).toBe(second.id)
    expect(flows()[1].flow?.status).toBe('planning')
    expect(flows()).toHaveLength(3)

    // 几份同时在拟：最新一条是哪份的（这里是第二份拟计划成员的回复），接着说的就补到哪份，不按最新的那份
    await endTurn(c, planner.sessionId!, '好的，第二步改成画师')
    await c.post(ch, { text: '审查时顺便看看深色模式', clientId: 'p7' })
    await settle()
    expect(msg('审查时顺便看看深色模式').refined?.messageId).toBe(second.id)
    expect(flows()).toHaveLength(3)
  })

  it('回归：补充的话写盘期间提案被丢弃：撤掉「已补充到」，照常交给牵头另开', async () => {
    const { c, a, ch } = await setup()
    await c.update(ch, { planFirst: true, lead: a })
    const flows = () => c.messages(ch).messages.filter((m): m is ChannelTextMessage => m.kind === 'message' && !!m.flow)
    await c.post(ch, { text: '帮我把登录页改成两步验证', clientId: 'p1' })
    await settle()
    const first = flows()[0]
    const release = holdAppend(c, m => m.kind === 'message' && m.text === '登录失败时要提示剩余次数')
    const posting = c.post(ch, { text: '登录失败时要提示剩余次数', clientId: 'p2', plan: true })
    await settle()
    await c.flowAction(ch, { type: 'discard', messageId: first.id })
    release()
    await posting
    await settle()
    const m = c
      .messages(ch)
      .messages.find((x): x is ChannelTextMessage => x.kind === 'message' && x.text === '登录失败时要提示剩余次数')!
    expect(m.refined ?? null).toBeNull()
    expect(flows()).toHaveLength(2)
    expect(flows()[1].flow).toMatchObject({ status: 'planning', planner: { mention: true } })
  })

  it('聊天里 @ 一个成员：流程卡和拟计划的卡都带来源，开工后每一步也带', async () => {
    const { c, ch } = await setup({ planFirst: true, defaultMode: () => 'ask' })
    const { message, root } = await c.post(ch, { text: '@画师 帮我设计一个数据中心', clientId: 'p1' }, undefined, 'qq')
    expect(root).toBe(message.id)
    await settle()
    const f = c.messages(ch).messages.find((m): m is ChannelTextMessage => m.kind === 'message' && !!m.flow)!
    expect(f.chat).toEqual({ via: 'qq', root: message.id })
    const planner = tasks(c, ch)[0]
    expect(planner.chat?.root).toBe(message.id)
    c.toolDone(planner.sessionId!, { summary: '拆好了', steps: [{ title: '做', member: '程序员' }] })
    await endTurn(c, planner.sessionId!, '好了')
    await c.flowAction(ch, { type: 'start', messageId: f.id })
    await settle()
    expect(tasks(c, ch).at(-1)).toMatchObject({ flow: { messageId: f.id }, chat: { root: message.id } })
  })

  it('聊天里的需求：牵头只拆出一步、那个成员不是询问模式，不直接派，留成草稿', async () => {
    const { c, a, ch } = await setup({ defaultMode: () => 'full' })
    await c.update(ch, { planFirst: true, lead: a })
    const { message, root } = await c.post(
      ch,
      { text: '登录页按钮在深色模式下看不清', clientId: 'q1' },
      undefined,
      'qq',
    )
    expect(root).toBe(message.id)
    await settle()
    const lead = tasks(c, ch).at(-1)!
    c.toolDone(lead.sessionId!, { summary: '样式问题', steps: [{ title: '改按钮', member: '程序员' }] })
    await endTurn(c, lead.sessionId!, '交给程序员')
    expect(flowOf(c, ch)).toMatchObject({ status: 'draft' })
    expect(tasks(c, ch).filter(t => !t.flow)).toHaveLength(0)
  })

  it('电脑上开的提案在聊天里接着说：提案也算聊天的，root 是这条消息', async () => {
    const { c, a, ch } = await setup({ defaultMode: () => 'ask' })
    await c.update(ch, { planFirst: true, lead: a })
    await c.post(ch, { text: '登录页按钮在深色模式下看不清，要重新设计', clientId: 'q1' })
    await settle()
    const lead = tasks(c, ch).at(-1)!
    c.toolDone(lead.sessionId!, {
      summary: '拆好了',
      steps: [
        { title: '一', member: '程序员' },
        { title: '二', member: '程序员' },
      ],
    })
    await endTurn(c, lead.sessionId!, '好了')
    const { message, root } = await c.post(ch, { text: '第二步先不做了吧', clientId: 'q2' }, undefined, 'wechat')
    expect(root).toBe(message.id)
    const f = c.messages(ch).messages.find((m): m is ChannelTextMessage => m.kind === 'message' && !!m.flow)!
    expect(f.chat).toEqual({ via: 'wechat', root: message.id })
  })

  it('牵头分派（docs/ui/channels-auto-route.md）：只拆出一步就直接派给那个成员；能改派；关掉这一档照旧出草稿', async () => {
    const { c, a, b, r, ch } = await setup()
    await c.update(ch, { planFirst: true, lead: a })
    expect(c.state().channels.find(x => x.id === ch)?.leadRoute).toBe(true)
    await c.post(ch, { text: '登录页按钮在深色模式下看不清', clientId: 'q1' })
    await settle()
    const lead = tasks(c, ch).at(-1)!
    expect(promptTo(lead.sessionId!)).toContain('changes 只写一项')
    c.toolDone(lead.sessionId!, {
      summary: '样式问题',
      steps: [{ title: '改按钮对比度：样式归程序员', member: '程序员' }],
    })
    await endTurn(c, lead.sessionId!, '交给程序员')
    const flows = () => c.messages(ch).messages.filter((m): m is ChannelTextMessage => m.kind === 'message' && !!m.flow)
    expect(flows().at(-1)?.flow?.status).toBe('stopped')
    const routed = tasks(c, ch).at(-1)!
    expect(routed).toMatchObject({ assigneeId: b, routedBy: { memberId: a, note: '改按钮对比度：样式归程序员' } })
    const source = c.messages(ch).messages.find(m => m.kind === 'message' && m.text === '登录页按钮在深色模式下看不清')
    expect(routed.sourceMessageId).toBe(source?.id)

    // 改派：原来的卡停下 / 取消，原消息交给审查员，新卡标「你改派的」
    await settle()
    await c.taskAction(routed.id, 'reassign', r)
    await settle()
    expect(tasks(c, ch).find(t => t.id === routed.id)?.status).toBe('stopped')
    expect(tasks(c, ch).at(-1)).toMatchObject({ assigneeId: r, routedBy: { memberId: a, moved: true } })
    await expect(c.taskAction(routed.id, 'reassign', 'nobody')).rejects.toThrow('不在频道里')
    // 改派走的旧卡已经停下：不能再改派（不然同一件事派出两份）
    await expect(c.taskAction(routed.id, 'reassign', a)).rejects.toThrow('已经结束')

    // 关掉这一档：只拆出一步也出草稿
    await c.update(ch, { leadRoute: false })
    await c.post(ch, { text: '注册页按钮也一样看不清', clientId: 'q2', plan: true })
    await settle()
    const lead2 = tasks(c, ch).at(-1)!
    expect(lead2.assigneeId).toBe(a)
    expect(promptTo(lead2.sessionId!)).not.toContain('changes 只写一项')
    c.toolDone(lead2.sessionId!, { summary: '样式', steps: [{ title: '改注册页按钮', member: '程序员' }] })
    await endTurn(c, lead2.sessionId!, '拆好了')
    expect(flows().at(-1)?.flow?.status).toBe('draft')
  })
})

describe('流程第四批（docs/ui/channels-pipeline.md §10）', () => {
  /** 这个会话最后一轮的用量记录 */
  const record = (s: string, costUsd: number | null, input = 100): UsageRecord =>
    ({
      id: `${s}:turn-${lastTo(s).clientMessageId}:m`,
      sessionId: s,
      turnId: `turn-${lastTo(s).clientMessageId}`,
      model: 'm',
      engine: 'claude',
      input,
      cacheRead: 0,
      cacheWrite: 0,
      output: 10,
      costUsd,
      costSource: costUsd === null ? null : 'estimate',
    }) as unknown as UsageRecord

  it('用量：步骤记下跑过的轮次，按轮次从用量记录算 token 和花费；按会话取、带 sessionId 走本机', async () => {
    const { c, a, b, ch } = await setup()
    const { messageId } = await c.flowAction(ch, {
      type: 'create',
      title: '用量',
      steps: [
        { id: 's1', title: '画贴图', memberId: a, deps: [], kind: 'work' },
        { id: 's2', title: '写代码', memberId: b, deps: ['s1'], kind: 'work' },
      ],
    })
    await c.flowAction(ch, { type: 'start', messageId })
    await settle()
    const s1 = sessionOf(c, ch, 's1')
    usage.push(record(s1, 0.25))
    await endTurn(c, s1, '还没好')
    usage.push(record(s1, null, 50))
    c.toolDone(s1, { summary: '好了' })
    await endTurn(c, s1, '好了')
    expect(stepOf(c, ch, 's1').turns).toHaveLength(2)
    await c.refreshUsage()
    expect(stepOf(c, ch, 's1').usage).toMatchObject({
      input: 150,
      output: 20,
      costUsd: 0.25,
      costKnown: 1,
      records: 2,
      turns: 2,
      unrecorded: 0,
    })
    const q = calls.find(x => x.channel === 'engine:usageList')!.args[0] as Record<string, unknown>
    expect(q).toMatchObject({ sessionId: s1, filter: { session: s1 } })
    // 还没有记录的轮次算「没记录」；没变不重写
    const s2 = sessionOf(c, ch, 's2')
    await endTurn(c, s2, '写了一半')
    await c.refreshUsage()
    expect(stepOf(c, ch, 's2').usage).toMatchObject({ records: 0, turns: 1, unrecorded: 1 })
    const before = JSON.stringify(flowOf(c, ch))
    await c.refreshUsage()
    expect(JSON.stringify(flowOf(c, ch))).toBe(before)
    // 记录超出 30 天取不到了：留着原来的
    usage = []
    await c.refreshUsage()
    expect(stepOf(c, ch, 's1').usage).toMatchObject({ costUsd: 0.25, records: 2 })
  })

  it('成员和频道的用量：按任务卡记下的轮次汇总，别的会话的记录不算；档案带今天一格的走势', async () => {
    const { c, a, b, ch } = await setup()
    const { messageId } = await c.flowAction(ch, {
      type: 'create',
      title: '用量',
      steps: [{ id: 's1', title: '画贴图', memberId: a, deps: [], kind: 'work' }],
    })
    await c.flowAction(ch, { type: 'start', messageId })
    await settle()
    const s1 = sessionOf(c, ch, 's1')
    usage.push({ ...record(s1, 0.5), endedAt: now, durationMs: 1200 } as UsageRecord)
    usage.push({ ...record(s1, 9), id: 'other:t:m', sessionId: 'other', turnId: 't', endedAt: now } as UsageRecord)
    c.toolDone(s1, { summary: '好了' })
    await endTurn(c, s1, '好了')
    expect(tasks(c, ch)[0].turns).toHaveLength(1)
    await c.refreshMemberUsage()
    const view = (id: string) => c.state().members.find(m => m.id === id) as AgentMember
    expect(view(a).usage).toMatchObject({ ms: 1200, month: { costUsd: 0.5, records: 1 }, today: { costUsd: 0.5 } })
    expect(view(b).usage).toBeNull()
    expect(view(a).stats?.days).toHaveLength(30)
    expect(view(a).stats?.days?.at(-1)).toBe(1)
    expect(c.state().channels.find(x => x.id === ch)?.usage).toMatchObject({ costUsd: 0.5 })
  })

  it('成员用量读一次失败：之后照常刷新，不会一直卡住', async () => {
    let fail = true
    const { c, a, ch } = await setup({
      usageRecords: async () => {
        if (fail) throw new Error('读不到')
        return usage
      },
    })
    const { messageId } = await c.flowAction(ch, {
      type: 'create',
      title: '用量',
      steps: [{ id: 's1', title: '画贴图', memberId: a, deps: [], kind: 'work' }],
    })
    await c.flowAction(ch, { type: 'start', messageId })
    await settle()
    const s1 = sessionOf(c, ch, 's1')
    usage.push({ ...record(s1, 0.5), endedAt: now } as UsageRecord)
    c.toolDone(s1, { summary: '好了' })
    await endTurn(c, s1, '好了')
    await expect(c.refreshMemberUsage()).rejects.toThrow('读不到')
    fail = false
    await c.refreshMemberUsage()
    expect((c.state().members.find(m => m.id === a) as AgentMember).usage).toMatchObject({ month: { costUsd: 0.5 } })
  })

  it('花费上限：已知花费到了就停下；继续后从当时的花费再给一整份', async () => {
    const { c, a, b, ch } = await setup()
    const { messageId } = await c.flowAction(ch, {
      type: 'create',
      title: '花费',
      limits: { rounds: null, minutes: null, costUsd: 1 },
      steps: [
        { id: 's1', title: '画贴图', memberId: a, deps: [], kind: 'work' },
        { id: 's2', title: '写代码', memberId: b, deps: ['s1'], kind: 'work' },
      ],
    })
    await c.flowAction(ch, { type: 'start', messageId })
    await settle()
    const s1 = sessionOf(c, ch, 's1')
    usage.push(record(s1, 1.2))
    c.toolDone(s1, { summary: '好了' })
    await endTurn(c, s1, '好了')
    await c.refreshUsage()
    expect(flowOf(c, ch)).toMatchObject({ status: 'paused', paused: { reason: 'limit', limit: 'cost' } })
    await c.flowAction(ch, { type: 'resume', messageId })
    await settle()
    expect(flowOf(c, ch)).toMatchObject({ status: 'running', since: { cost: 1.2 } })
    await c.refreshUsage()
    expect(flowOf(c, ch).status).toBe('running')
  })

  it('定时运行：到点开一条流程，同一天不重复；上一次没结束就跳过；没开成记原因；没有能计价的成员不能存', async () => {
    const at = (d: number, h: number, m = 0) => new Date(2026, 9, d, h, m).getTime()
    now = at(25, 8)
    const { c, a, ch } = await setup()
    const schedule = {
      title: '早巡检',
      hour: 9,
      enabled: true,
      limits: { rounds: 5, minutes: 30, costUsd: 2 },
      steps: [{ id: 's1', title: '巡检', memberId: a, deps: [], kind: 'work' as const }],
    }
    await c.update(ch, { schedules: [schedule] })
    const saved = c.state().channels.find(x => x.id === ch)!.schedules![0]
    expect(saved).toMatchObject({ title: '早巡检', lastFlowMessageId: null })
    await c.checkAlerts()
    expect(c.messages(ch).messages.some(m => m.kind === 'message' && m.flow)).toBe(false)

    now = at(25, 9, 5)
    // 两次巡检重叠也只开一条
    await Promise.all([c.checkAlerts(), c.checkAlerts()])
    await settle()
    expect(flowOf(c, ch)).toMatchObject({ title: '早巡检', status: 'running', limits: schedule.limits })
    const first = c.state().channels.find(x => x.id === ch)!.schedules![0]
    expect(first.lastFlowMessageId).toBeTruthy()
    // 同一天不再开；改设置保留运行时的字段
    await c.update(ch, { schedules: [{ ...schedule, id: first.id, title: '早巡检2' }] })
    await c.checkAlerts()
    const flows = () => c.messages(ch).messages.filter(m => m.kind === 'message' && m.flow)
    expect(flows()).toHaveLength(1)
    expect(c.state().channels.find(x => x.id === ch)!.schedules![0].lastFlowMessageId).toBe(first.lastFlowMessageId)

    // 第二天上一次还在跑：跳过，记原因
    now = at(26, 10)
    await c.checkAlerts()
    expect(flows()).toHaveLength(1)
    expect(c.state().channels.find(x => x.id === ch)!.schedules![0].lastError).toContain('还没结束')

    // 第三天上一次结束了，但成员被移出频道：没开成，草稿丢掉，记原因
    const s1 = sessionOf(c, ch, 's1')
    c.toolDone(s1, { summary: '好了' })
    await endTurn(c, s1, '好了')
    await c.removeMember(ch, a)
    now = at(27, 9)
    await c.checkAlerts()
    await settle()
    expect(flows()).toHaveLength(1)
    expect(c.state().channels.find(x => x.id === ch)!.schedules![0].lastError).toBeTruthy()
    // 成员删掉了：步骤没改的旧定时照样能关
    await c.deleteMember(a)
    await c.update(ch, { schedules: [{ ...schedule, id: first.id, enabled: false }] })
    expect(c.state().channels.find(x => x.id === ch)!.schedules![0].enabled).toBe(false)

    // 只有 Codex（不报价格）的不能定时
    const x = await c.saveMember(null, { ...agent('跑腿'), engine: 'codex' })
    await expect(
      c.update(ch, { schedules: [{ ...schedule, steps: [{ ...schedule.steps[0], memberId: x }] }] }),
    ).rejects.toThrow('花费上限不会起作用')
    await expect(
      c.update(ch, { schedules: [{ ...schedule, limits: { ...schedule.limits, costUsd: null } }] as never }),
    ).rejects.toThrow('都要设')
  })
})

describe('频道问题修复（docs/ui/channels-features.md §8）', () => {
  const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
  const image = {
    id: 'i',
    name: 'i.png',
    mediaType: 'image/png' as const,
    bytes: 70,
    width: 1,
    height: 1,
    dataBase64: PNG,
  }

  it('建会话期间追加的要求不丢：这一轮做完接着发', async () => {
    const { c, a, ch } = await setup()
    let release!: () => void
    slowCreate = new Promise(r => (release = r))
    const { tasks: ids } = await c.post(ch, { text: '@画师 画个按钮', clientId: '1' })
    await settle()
    await c.post(ch, { text: '顺便加个阴影', replyToId: ids[0], clientId: '2' })
    release()
    await settle()
    const s = tasks(c, ch)[0].sessionId!
    expect(sends().filter(x => x.sessionId === s)).toHaveLength(1)
    await endTurn(c, s, '画好了')
    expect(lastTo(s).text).toContain('顺便加个阴影')
    expect(a).toBeTruthy()
  })

  it('上次退出时正在建会话：重启后放回排队重新开始，成员不被卡住', async () => {
    const { c, ch } = await setup()
    slowCreate = new Promise(() => {})
    await c.post(ch, { text: '@画师 画个按钮', clientId: '1' })
    await settle()
    ;(c as unknown as { saveRuns: () => void }).saveRuns()
    await c.dispose()
    opened = opened.filter(x => x !== c)
    slowCreate = null
    const again = await open()
    await again.reconcile()
    await settle()
    expect(tasks(again, ch)[0].sessionId).toBeTruthy()
    expect(sends().some(x => x.sessionId === tasks(again, ch)[0].sessionId)).toBe(true)
  })

  it('步骤失败后你在它的会话里接着说：这一轮算回这一步，交付后流程接着走', async () => {
    const { c, a, b, ch } = await setup()
    const { messageId } = await c.flowAction(ch, {
      type: 'create',
      title: '手动恢复',
      steps: [
        { id: 's1', title: '画贴图', memberId: a, deps: [], kind: 'work' },
        { id: 's2', title: '写代码', memberId: b, deps: ['s1'], kind: 'work' },
      ],
    })
    await c.flowAction(ch, { type: 'start', messageId })
    await settle()
    const s1 = sessionOf(c, ch, 's1')
    const x = lastTo(s1)
    const turn = `turn-${x.clientMessageId}`
    c.hostEvent(
      ev(s1, {
        type: 'item_completed',
        item: { kind: 'user', id: x.clientMessageId, text: '', createdAt: 0, turnId: turn },
      }),
    )
    c.hostEvent(ev(s1, { type: 'turn_completed', turnId: turn, outcome: 'failed', error: '连不上模型服务' }))
    c.hostEvent(ev(s1, { type: 'queue', items: [], paused: false }))
    await settle()
    expect(stepOf(c, ch, 's1').status).toBe('failed')
    expect(flowOf(c, ch).status).toBe('paused')
    // 你在会话窗口里发「继续」
    c.hostEvent(
      ev(s1, {
        type: 'item_completed',
        item: { kind: 'user', id: 'u-manual', text: '继续', createdAt: 0, turnId: 'turn-manual' },
      }),
    )
    await settle()
    expect(stepOf(c, ch, 's1').status).toBe('running')
    expect(flowOf(c, ch).status).toBe('running')
    expect(c.toolDone(s1, { summary: '贴图画好了' })).toContain('已交付')
    c.hostEvent(ev(s1, { type: 'turn_completed', turnId: 'turn-manual', outcome: 'completed', error: null }))
    await settle()
    expect(stepOf(c, ch, 's1').status).toBe('delivered')
    expect(stepOf(c, ch, 's2').status).toBe('running')
  })

  it('已停止的流程里重试步骤卡：卡片自己再做一轮，步骤不被拉回进行中', async () => {
    const { c, a, ch } = await setup()
    const { messageId } = await c.flowAction(ch, {
      type: 'create',
      title: '停止',
      steps: [{ id: 's1', title: '画贴图', memberId: a, deps: [], kind: 'work' }],
    })
    await c.flowAction(ch, { type: 'start', messageId })
    await settle()
    await c.flowAction(ch, { type: 'stop', messageId })
    await settle()
    expect(stepOf(c, ch, 's1').status).toBe('stopped')
    await c.taskAction(tasks(c, ch)[0].id, 'retry')
    await settle()
    expect(flowOf(c, ch).status).toBe('stopped')
    expect(stepOf(c, ch, 's1').status).toBe('stopped')
  })

  it('发带附件的消息期间改了频道设置、或删了频道：不被旧的频道对象改回 / 复活', async () => {
    const { c, ch } = await setup()
    const p = c.post(ch, { text: '看图', clientId: '1', attachments: [image] })
    await c.update(ch, { topic: '新主题' })
    await p
    expect(c.state().channels.find(x => x.id === ch)?.topic).toBe('新主题')
    const q = c.post(ch, { text: '再看', clientId: '2', attachments: [{ ...image, id: 'j' }] })
    await c.delete(ch)
    await q.catch(() => undefined)
    expect(c.state().channels.some(x => x.id === ch)).toBe(false)
  })
})

describe('频道问题修复第二轮（复审）', () => {
  it('建会话期间点停止：取消这项活，建好会话后也不发', async () => {
    const { c, ch } = await setup()
    let release!: () => void
    slowCreate = new Promise(r => (release = r))
    const { tasks: ids } = await c.post(ch, { text: '@画师 画个按钮', clientId: '1' })
    await settle()
    await c.taskAction(ids[0], 'stop')
    release()
    await settle()
    expect(tasks(c, ch)[0].status).toBe('stopped')
    expect(sends()).toHaveLength(0)
  })

  it('重启时流程恢复刚开始的步骤不被当成上次没建完的：只建一个会话', async () => {
    const { c, a, b, ch } = await setup()
    const { messageId } = await c.flowAction(ch, {
      type: 'create',
      title: '重启',
      steps: [
        { id: 's1', title: '画贴图', memberId: a, deps: [], kind: 'work' },
        { id: 's2', title: '写代码', memberId: b, deps: ['s1'], kind: 'work' },
      ],
    })
    await c.flowAction(ch, { type: 'start', messageId })
    await settle()
    const s1 = sessionOf(c, ch, 's1')
    c.toolDone(s1, { summary: '好了' })
    await endTurn(c, s1, '好了')
    // 退出前 ② 还没来得及开始：回到没开始、没有运行记录
    const inner = c as unknown as {
      store: ChannelStore
      updateFlow: (ch: string, id: string, fn: (f: ChannelFlow) => ChannelFlow) => void
      saveRuns: () => void
    }
    const s2Task = stepOf(c, ch, 's2').taskId!
    inner.updateFlow(ch, messageId, f => ({
      ...f,
      steps: f.steps.map(s => (s.id === 's2' ? { ...s, status: 'pending', taskId: null } : s)),
    }))
    inner.store.runs.delete(s2Task)
    inner.saveRuns()
    await c.dispose()
    opened = opened.filter(x => x !== c)
    let release!: () => void
    slowCreate = new Promise(r => (release = r))
    const before = calls.filter(x => x.channel === 'engine:createSession').length
    const again = await open()
    await again.reconcile()
    release()
    await settle()
    expect(calls.filter(x => x.channel === 'engine:createSession').length - before).toBe(1)
  })
})

describe('频道问题修复第二轮复审', () => {
  it('建会话期间停止又马上重试：旧的那一轮不再发，只发新的一轮', async () => {
    const { c, ch } = await setup()
    let release!: () => void
    slowCreate = new Promise(r => (release = r))
    const { tasks: ids } = await c.post(ch, { text: '@画师 画个按钮', clientId: '1' })
    await settle()
    await c.taskAction(ids[0], 'stop')
    await c.taskAction(ids[0], 'retry')
    await settle()
    release()
    await settle()
    expect(sends()).toHaveLength(1)
    expect(sends()[0].clientMessageId).toContain('-2')
  })
})

describe('分工提案和问用户', () => {
  it('提案带要点；草稿期间不带 @ 的话交给牵头改、不派活；必答没定不能开工；要点写进步骤提示词', async () => {
    const { c, a, b, ch } = await setup()
    await c.update(ch, { planFirst: true, lead: a })
    await c.post(ch, { text: '做个新法术万剑归宗：飞剑环绕自己自动攻击', clientId: 'p1' })
    await settle()
    const plan = tasks(c, ch)[0]
    const s = plan.sessionId!
    expect(promptTo(s)).toContain('brief')
    c.toolDone(s, {
      summary: '拆好了',
      steps: [
        { title: '定数值', member: '画师' },
        { title: '实现', member: '程序员', deps: [1] },
      ],
      brief: {
        goal: '万剑归宗',
        facts: [{ k: '效果', v: '飞剑环绕', by: '画师' }],
        open: [
          { q: '持续时间（建议 8 秒）', required: true },
          { q: '特效谁出', required: false },
        ],
      },
    })
    await endTurn(c, s, '拆好了')
    const messageId = c.messages(ch).messages.find(m => m.kind === 'message' && m.flow)!.id
    // 成员交回的「谁定的」不认，记成你
    expect(flowOf(c, ch)).toMatchObject({
      status: 'draft',
      rev: 1,
      brief: { goal: '万剑归宗', facts: [{ k: '效果', v: '飞剑环绕', by: SELF_ID }] },
    })
    await expect(c.flowAction(ch, { type: 'start', messageId })).rejects.toThrow('还有要先定的：持续时间（建议 8 秒）')

    // 接着说：不另开流程、不派活，交给牵头改
    const before = sends().length
    await c.post(ch, { text: '持续 8 秒，特效小李出', clientId: 'p2' })
    await settle()
    expect(c.messages(ch).messages.filter(m => m.kind === 'message' && m.flow)).toHaveLength(1)
    expect(tasks(c, ch)).toHaveLength(1)
    expect(flowOf(c, ch).status).toBe('planning')
    expect(sends().length).toBe(before + 1)
    expect(promptTo(s)).toContain('持续 8 秒，特效小李出')
    expect(promptTo(s)).toContain('1. 定数值 · 画师')
    await expect(c.flowAction(ch, { type: 'start', messageId })).rejects.toThrow('只有草稿能开始')
    c.toolDone(s, {
      summary: '改好了',
      steps: [
        { title: '定数值', member: '画师' },
        { title: '实现', member: '程序员', deps: [1] },
      ],
      brief: {
        goal: '万剑归宗',
        facts: [
          { k: '效果', v: '飞剑环绕' },
          { k: '持续时间', v: '8 秒' },
        ],
        open: [{ q: '攻击间隔', required: true }],
      },
    })
    await endTurn(c, s, '改好了')
    expect(flowOf(c, ch)).toMatchObject({ status: 'draft', rev: 2 })
    expect(flowOf(c, ch).brief?.facts.map(f => f.k)).toEqual(['效果', '持续时间'])

    // 只是闲聊：牵头不交回，提案原样留着（不会像头一回那样被当成直接回答而停掉）
    await c.post(ch, { text: '辛苦了，这个提案挺好', clientId: 'p3' })
    await settle()
    await endTurn(c, s, '不客气')
    expect(flowOf(c, ch)).toMatchObject({ status: 'draft', rev: 2 })
    expect(flowOf(c, ch).steps).toHaveLength(2)

    // @ 的照常直接派
    await c.post(ch, { text: '@程序员 先看看现有的法术代码', clientId: 'p4' })
    await settle()
    expect(tasks(c, ch).at(-1)?.assigneeId).toBe(b)
    expect(flowOf(c, ch).status).toBe('draft')

    // 剩下的交给 AI 定（必答改成非必答）：能开工，要点写进步骤提示词
    await c.flowAction(ch, {
      type: 'update',
      messageId,
      brief: { ...flowOf(c, ch).brief!, open: [{ q: '攻击间隔', required: false }] },
    })
    await c.flowAction(ch, { type: 'start', messageId })
    await settle()
    const s1 = sessionOf(c, ch, 's1')
    expect(promptTo(s1)).toContain('频道里大家定下来的要点')
    expect(promptTo(s1)).toContain('- 持续时间：8 秒')
    expect(promptTo(s1)).toContain('还没定的（按合理默认值定，交付时写明你定了什么）：攻击间隔')
    expect(promptTo(s1)).toContain('user_ask')
  })

  it('user_ask：一步问你，卡上等你回答；回答记进要点、发回给它接着做；这一轮没结束时先存着', async () => {
    const { c, a, ch } = await setup()
    const { messageId } = await c.flowAction(ch, {
      type: 'create',
      title: '问用户',
      steps: [{ id: 's1', title: '做法术', memberId: a, deps: [], kind: 'work' }],
    })
    await c.flowAction(ch, { type: 'start', messageId })
    await settle()
    const s1 = sessionOf(c, ch, 's1')
    await expect(c.flowAction(ch, { type: 'answer', messageId, stepId: 's1', text: '8 秒' })).rejects.toThrow(
      '这一步没在等你回答',
    )
    await c.toolUserAsk(s1, '持续时间多少？')
    await expect(c.toolUserAsk(s1, '再问一个')).rejects.toThrow('已经问过')
    await endTurn(c, s1, '等你回答')
    expect(stepOf(c, ch, 's1')).toMatchObject({ status: 'asking', question: { text: '持续时间多少？' } })
    // 问题也记在这一步的讨论串里
    const card = tasks(c, ch)[0]
    expect(
      c.messages(ch).messages.some(m => m.kind === 'message' && m.threadId === card.id && m.text === '持续时间多少？'),
    ).toBe(true)
    await expect(c.flowAction(ch, { type: 'answer', messageId, stepId: 's1', text: '  ' })).rejects.toThrow(
      '写一句回答',
    )
    await c.flowAction(ch, { type: 'answer', messageId, stepId: 's1', text: '8 秒' })
    await settle()
    expect(stepOf(c, ch, 's1')).toMatchObject({ status: 'running', question: null })
    expect(flowOf(c, ch).brief?.facts).toEqual([{ k: '持续时间多少？', v: '8 秒', by: SELF_ID }])
    expect(lastTo(s1).text).toContain('8 秒')

    // 这一轮还没结束就答了：先存着，这一轮结束后发给它
    await c.toolUserAsk(s1, '攻击间隔呢？')
    await c.flowAction(ch, { type: 'answer', messageId, stepId: 's1', text: '0.5 秒' })
    await settle()
    expect(stepOf(c, ch, 's1').question).toBeNull()
    await endTurn(c, s1, '先做了别的部分')
    expect(stepOf(c, ch, 's1').status).toBe('running')
    expect(lastTo(s1).text).toContain('0.5 秒')
    expect(flowOf(c, ch).brief?.facts.map(f => f.v)).toEqual(['8 秒', '0.5 秒'])
  })

  it('回归：回答写进讨论串的同时这一轮结束了：照样把回答发给它，运行记录不被改回旧的', async () => {
    const { c, a, ch } = await setup()
    const { messageId } = await c.flowAction(ch, {
      type: 'create',
      title: '问用户',
      steps: [{ id: 's1', title: '做法术', memberId: a, deps: [], kind: 'work' }],
    })
    await c.flowAction(ch, { type: 'start', messageId })
    await settle()
    const s1 = sessionOf(c, ch, 's1')
    await c.toolUserAsk(s1, '持续时间多少？')
    // 回答写进讨论串那一下卡住，这期间这一轮结束
    const store = (c as unknown as { store: ChannelStore }).store
    let release!: () => void
    const gate = new Promise<void>(resolve => (release = resolve))
    const append = store.append.bind(store)
    vi.spyOn(store, 'append').mockImplementationOnce(async m => {
      await gate
      return append(m)
    })
    const answering = c.flowAction(ch, { type: 'answer', messageId, stepId: 's1', text: '8 秒' })
    await endTurn(c, s1, '等你回答')
    release()
    await answering
    await settle()
    expect(stepOf(c, ch, 's1')).toMatchObject({ status: 'running', question: null })
    expect(lastTo(s1).text).toContain('8 秒')
  })

  it('回归：回答写进讨论串期间停止了流程：之后不再发新一轮，停止能取消它', async () => {
    const { c, a, ch } = await setup()
    const { messageId } = await c.flowAction(ch, {
      type: 'create',
      title: '问用户',
      steps: [{ id: 's1', title: '做法术', memberId: a, deps: [], kind: 'work' }],
    })
    await c.flowAction(ch, { type: 'start', messageId })
    await settle()
    const s1 = sessionOf(c, ch, 's1')
    await c.toolUserAsk(s1, '持续时间多少？')
    await endTurn(c, s1, '等你回答')
    const release = holdAppend(c, m => m.kind === 'message' && !!m.threadId)
    const answering = c.flowAction(ch, { type: 'answer', messageId, stepId: 's1', text: '8 秒' })
    await c.flowAction(ch, { type: 'stop', messageId })
    release()
    await answering
    await settle()
    expect(flowOf(c, ch).status).toBe('stopped')
    expect(stepOf(c, ch, 's1').status).toBe('stopped')
    expect(storeOf(c).runs.get(tasks(c, ch)[0].id)?.phase).toBe('ended')
  })
})

describe('@ 派活先出计划', () => {
  it('@ 一个 AI：它先一次问完，答完一次出完整计划；不派活；问过就不再问', async () => {
    const { c, a, b, ch } = await setup({ planFirst: true })
    await c.post(ch, { text: '@画师 帮我设计一个数据中心', clientId: 'p1' })
    await settle()
    const flows = () => c.messages(ch).messages.filter((m): m is ChannelTextMessage => m.kind === 'message' && !!m.flow)
    expect(flows()).toHaveLength(1)
    expect(flows()[0].flow).toMatchObject({
      title: '帮我设计一个数据中心',
      status: 'planning',
      planner: { memberId: a, mention: true },
    })
    // 没有直接派活：只有拟计划那一张卡
    expect(tasks(c, ch)).toHaveLength(1)
    const s = tasks(c, ch)[0].sessionId!
    expect(promptTo(s)).toContain('用户点名把这件事交给你')
    expect(promptTo(s)).toContain('questions')
    const messageId = flows()[0].id

    expect(
      c.toolDone(s, {
        summary: '先问两件事',
        questions: [
          { q: '哪种数据中心？', options: ['游戏内', '机房', '管理软件', '多余的', '再多余'] },
          { q: '主要解决什么问题？' },
        ],
      }),
    ).toContain('问题已交给用户')
    await endTurn(c, s, '先问两件事')
    expect(flowOf(c, ch)).toMatchObject({ status: 'draft', steps: [] })
    expect(flowOf(c, ch).questions).toEqual([
      { q: '哪种数据中心？', options: ['游戏内', '机房', '管理软件', '多余的'] },
      { q: '主要解决什么问题？', options: [] },
    ])
    await expect(c.flowAction(ch, { type: 'start', messageId })).rejects.toThrow()
    await expect(c.flowAction(ch, { type: 'answers', messageId, answers: ['管理软件'] })).rejects.toThrow(
      '每个问题都要回答',
    )
    await c.flowAction(ch, { type: 'answers', messageId, answers: ['管理软件', '资产管理'] })
    await settle()
    expect(flowOf(c, ch).status).toBe('planning')
    // 回答作为你的一条消息留在频道里，计划卡记下它
    const reply = c.messages(ch).messages.find(x => x.id === flowOf(c, ch).answersId) as ChannelTextMessage
    expect(reply).toMatchObject({ authorId: SELF_ID, text: '1. 管理软件\n2. 资产管理' })
    expect(tasks(c, ch)).toHaveLength(1)
    expect(lastTo(s).text).toBe(reply.text)
    expect(promptTo(s)).toContain('1. 哪种数据中心？')
    expect(promptTo(s)).toContain('回答: 管理软件')
    await expect(c.flowAction(ch, { type: 'answers', messageId, answers: ['a', 'b'] })).rejects.toThrow('没在等你回答')

    expect(() => c.toolDone(s, { summary: '再问', questions: [{ q: '再问一个？' }] })).toThrow('已经问过一轮了')
    c.toolDone(s, {
      summary: '计划好了',
      steps: [
        { title: '定数据模型和接口', member: '画师', effort: 'high' },
        { title: '写后端', member: '程序员', deps: [1], effort: '超强' },
      ],
      brief: {
        goal: '数据中心管理软件',
        facts: [
          { k: '类型', v: '管理软件' },
          { k: '技术栈', v: 'React + FastAPI', suggested: true },
        ],
      },
    })
    await endTurn(c, s, '计划好了')
    const f = flowOf(c, ch)
    expect(f).toMatchObject({ status: 'draft', rev: 1 })
    expect(f.steps[0].settings).toEqual({ effort: 'high' })
    expect(f.steps[1].settings ?? null).toBeNull()
    expect(f.brief?.facts).toEqual([
      { k: '类型', v: '管理软件', by: SELF_ID },
      { k: '技术栈', v: 'React + FastAPI', by: a, suggested: true },
    ])
    expect(tasks(c, ch).some(t => t.assigneeId === b)).toBe(false)
  })

  it('换拟计划的成员、模型和推理强度：停掉正在拟的那一轮，由新的接手（带上回答），新会话按设置开', async () => {
    const { c, a, b, ch } = await setup({ planFirst: true })
    await c.post(ch, { text: '@画师 帮我设计一个数据中心', clientId: 'p1' })
    await settle()
    const messageId = c.messages(ch).messages.find(m => m.kind === 'message' && m.flow)!.id
    const first = tasks(c, ch)[0]
    await expect(c.flowAction(ch, { type: 'replan', messageId, memberId: 'nobody' })).rejects.toThrow('不在频道里')
    await c.flowAction(ch, {
      type: 'replan',
      messageId,
      memberId: b,
      settings: { model: 'big', effort: 'xhigh', junk: 1 },
    })
    await settle()
    expect(flowOf(c, ch)).toMatchObject({
      status: 'planning',
      planner: { memberId: b, mention: true, settings: { model: 'big', effort: 'xhigh' } },
    })
    const second = tasks(c, ch).at(-1)!
    expect(second.id).not.toBe(first.id)
    expect(second.assigneeId).toBe(b)
    expect(second.title).toContain('出计划')
    const created = calls.filter(x => x.channel === 'engine:createSession').at(-1)!.args[0] as Record<string, unknown>
    // 拟计划一律在计划模式里（只读）
    expect(created).toMatchObject({ model: 'big', effort: 'xhigh', permissionMode: 'plan' })
    // 旧的那一轮迟到的交付不算数
    expect(() => c.toolDone(first.sessionId!, { summary: 'x', steps: [{ title: 'x', member: '画师' }] })).toThrow()

    // 新的先问、答完再换人：交接里带上回答
    const s2 = second.sessionId!
    c.toolDone(s2, { summary: '问', questions: [{ q: '哪种？' }] })
    await endTurn(c, s2, '问')
    await c.flowAction(ch, { type: 'answers', messageId, answers: ['管理软件'] })
    await settle()
    await c.flowAction(ch, { type: 'replan', messageId, memberId: a })
    await settle()
    expect(promptTo(tasks(c, ch).at(-1)!.sessionId!)).toContain('哪种？：管理软件')
  })

  it('拟计划在计划模式里用频道工具不用你批准：自动放行；别的工具照常等你确认', async () => {
    const { c, ch } = await setup({ planFirst: true })
    await c.post(ch, { text: '@画师 帮我设计一个数据中心', clientId: 'p1' })
    await settle()
    const task = () => tasks(c, ch)[0]
    const s = task().sessionId!
    const ask = (id: string, toolName: string) =>
      c.hostEvent(
        ev(s, {
          type: 'approval_request',
          request: { requestId: id, itemId: null, kind: 'tool', title: `使用 ${toolName}`, toolName, alwaysScopes: [] },
        }),
      )
    // 这一轮开始了（引擎回显了发出去的那条）
    const x = lastTo(s)
    c.hostEvent(
      ev(s, {
        type: 'item_completed',
        item: { kind: 'user', id: x.clientMessageId, text: '', createdAt: 0, turnId: 't1' },
      }),
    )
    ask('r1', 'mcp__pixelsky_channel__task_done')
    await settle()
    expect(calls.filter(x => x.channel === 'engine:answer').map(x => x.args)).toEqual([[s, 'r1', { type: 'allow' }]])
    expect(task().request ?? null).toBeNull()
    ask('r2', 'Write')
    await settle()
    expect(calls.filter(x => x.channel === 'engine:answer')).toHaveLength(1)
    expect(task().request?.requestId).toBe('r2')
  })

  it('拿不到 task_done 时把 JSON 写在回复里也认（计划模式里的 Codex）；短标题替换原话', async () => {
    const { c, ch } = await setup({ planFirst: true })
    await c.post(ch, { text: '我想设计一个数据中心', clientId: 'p0' })
    await c.post(ch, { text: '@画师', clientId: 'p1' })
    await settle()
    // 只发了 @：前面那句一起交给它，也拿来当标题
    expect(flowOf(c, ch)).toMatchObject({ title: '我想设计一个数据中心', status: 'planning' })
    const s = tasks(c, ch)[0].sessionId!
    expect(promptTo(s)).toContain('我想设计一个数据中心')
    await endTurn(
      c,
      s,
      '当前环境没有 task_done 工具。\n```json\n{"summary":"先问","questions":[{"q":"哪种数据中心？","options":["游戏内","机房"]}]}\n```',
    )
    expect(flowOf(c, ch)).toMatchObject({
      status: 'draft',
      questions: [{ q: '哪种数据中心？', options: ['游戏内', '机房'] }],
    })
    const messageId = c.messages(ch).messages.find(m => m.kind === 'message' && m.flow)!.id
    await c.flowAction(ch, { type: 'answers', messageId, answers: ['机房'] })
    await settle()
    // 不合格的（成员名字不对）不认，草稿也不留空步骤
    await endTurn(c, s, '{"summary":"计划","steps":[{"title":"x","member":"没这个人"}]}')
    expect(flowOf(c, ch).steps).toHaveLength(0)
  })

  it('task_done 带短标题：计划卡标题换成它', async () => {
    const { c, ch } = await setup({ planFirst: true })
    await c.post(ch, { text: '@画师 两个任务，一个是检查为什么不亮灯，另一个是加字节显示', clientId: 'p1' })
    await settle()
    const s = tasks(c, ch)[0].sessionId!
    c.toolDone(s, { summary: '好了', title: '不亮灯 + 字节显示', steps: [{ title: '查原因', member: '画师' }] })
    await endTurn(c, s, '好了')
    expect(flowOf(c, ch)).toMatchObject({ status: 'draft', title: '不亮灯 + 字节显示' })
  })

  it('带截图 @ 也先出计划：图片跟着交给拟计划的成员', async () => {
    const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
    const image = {
      id: 'i',
      name: 'i.png',
      mediaType: 'image/png' as const,
      bytes: 70,
      width: 1,
      height: 1,
      dataBase64: PNG,
    }
    const { c, a, b, ch } = await setup({ planFirst: true })
    await c.post(ch, { text: '@画师 看图，这个界面怎么改', clientId: 'p1', attachments: [image] })
    await settle()
    expect(flowOf(c, ch)).toMatchObject({ status: 'planning', planner: { memberId: a, mention: true } })
    const sent = lastTo(tasks(c, ch)[0].sessionId!) as unknown as { attachments?: unknown[] }
    expect(sent.attachments).toHaveLength(1)

    // 换人拟计划：新成员也收到原消息带的图（回归：以前只有文字）
    const messageId = c.messages(ch).messages.find(m => m.kind === 'message' && m.flow)!.id
    await c.flowAction(ch, { type: 'replan', messageId, memberId: b })
    await settle()
    const again = lastTo(tasks(c, ch).at(-1)!.sessionId!) as unknown as { text: string; attachments?: unknown[] }
    expect(again.text).toContain('看图，这个界面怎么改')
    expect(again.attachments).toHaveLength(1)
  })

  it('回归：拟计划期间补充的要求，换人拟计划后新成员照样看得到（排着没处理的也不丢）', async () => {
    const { c, b, ch } = await setup({ planFirst: true })
    await c.post(ch, { text: '@画师 先设计一个界面', clientId: 'p1' })
    await settle()
    const messageId = c.messages(ch).messages.find(m => m.kind === 'message' && m.flow)!.id
    // 画师这一轮还没结束：补充排在后面
    await c.post(ch, { text: '必须支持离线运行，数据不能上传到服务器', clientId: 'p2' })
    await settle()
    await c.flowAction(ch, { type: 'replan', messageId, memberId: b })
    await settle()
    const text = promptTo(tasks(c, ch).at(-1)!.sessionId!)
    expect(text).toContain('先设计一个界面')
    expect(text).toContain('必须支持离线运行，数据不能上传到服务器')
  })

  /** @画师 拟计划，交回一个问题后流程是草稿 */
  async function asked() {
    const x = await setup({ planFirst: true })
    await x.c.post(x.ch, { text: '@画师 帮我设计一个数据中心', clientId: 'p1' })
    await settle()
    const messageId = x.c.messages(x.ch).messages.find(m => m.kind === 'message' && m.flow)!.id
    const first = tasks(x.c, x.ch)[0]
    x.c.toolDone(first.sessionId!, { summary: '问', questions: [{ q: '哪种数据中心？' }] })
    await endTurn(x.c, first.sessionId!, '问')
    expect(flowOf(x.c, x.ch).status).toBe('draft')
    // 你的回答那条消息写盘卡住
    const release = holdAppend(x.c, m => m.kind === 'message' && m.authorId === SELF_ID && !m.flow)
    return { ...x, messageId, first, release }
  }

  it('回归：计划问题的回答写盘期间丢弃了草稿：流程还是停止，不再发给拟计划的成员', async () => {
    const { c, ch, messageId, first, release } = await asked()
    const answering = c.flowAction(ch, { type: 'answers', messageId, answers: ['管理软件'] })
    await c.flowAction(ch, { type: 'discard', messageId })
    release()
    await answering
    await settle()
    expect(flowOf(c, ch).status).toBe('stopped')
    expect(storeOf(c).runs.get(first.id)?.phase).toBe('ended')
  })

  it('回归：计划问题的回答写盘期间换了拟计划的成员：新成员拿到回答，旧成员不再开', async () => {
    const { c, b, ch, messageId, first, release } = await asked()
    const answering = c.flowAction(ch, { type: 'answers', messageId, answers: ['管理软件'] })
    await c.flowAction(ch, { type: 'replan', messageId, memberId: b })
    release()
    await answering
    await settle()
    const next = tasks(c, ch).at(-1)!
    expect(next.assigneeId).toBe(b)
    expect(flowOf(c, ch).planner?.taskId).toBe(next.id)
    expect(promptTo(next.sessionId!)).toContain('哪种数据中心？：管理软件')
    expect(storeOf(c).runs.get(first.id)?.phase).toBe('ended')
  })

  it('回归：换拟计划的成员、停旧的那一轮期间丢弃了草稿：不再派新的', async () => {
    const { c, b, ch } = await setup({ planFirst: true })
    await c.post(ch, { text: '@画师 帮我设计一个数据中心', clientId: 'p1' })
    await settle()
    const messageId = c.messages(ch).messages.find(m => m.kind === 'message' && m.flow)!.id
    const g = gate()
    slowCancel = g.wait
    const replanning = c.flowAction(ch, { type: 'replan', messageId, memberId: b })
    const discarding = c.flowAction(ch, { type: 'discard', messageId })
    g.release()
    await Promise.all([replanning, discarding])
    await settle()
    expect(flowOf(c, ch).status).toBe('stopped')
    expect(tasks(c, ch)).toHaveLength(1)
  })

  it('换了人拟计划：旧的那一项还在跑时交回，报错而不是回「已交回」', async () => {
    const { c, b, ch } = await setup({ planFirst: true })
    await c.post(ch, { text: '@画师 帮我设计一个数据中心', clientId: 'p1' })
    await settle()
    const messageId = c.messages(ch).messages.find(m => m.kind === 'message' && m.flow)!.id
    const first = tasks(c, ch)[0]
    // 旧的那一轮已经开始：中断发出去了，引擎回「结束」之前它还在跑
    const store = storeOf(c)
    store.runs.set(first.id, { ...store.runs.get(first.id)!, started: true, turnId: 't1' })
    await c.flowAction(ch, { type: 'replan', messageId, memberId: b })
    await settle()
    expect(store.runs.get(first.id)?.phase).toBe('sent')
    expect(() => c.toolDone(first.sessionId!, { summary: 'x', steps: [{ title: 'x', member: '画师' }] })).toThrow(
      '已经换别的成员拟计划了',
    )
  })

  it('不先出计划的情况：频道关了、@ 了两个；只是问题时它直接回答，流程不留', async () => {
    const { c, a, b, ch } = await setup({ planFirst: true })
    const flows = () => c.messages(ch).messages.filter(m => m.kind === 'message' && m.flow)
    await c.post(ch, { text: '@画师 @程序员 一起看看', clientId: 'p1' })
    await settle()
    expect(flows()).toHaveLength(0)
    expect(tasks(c, ch).map(t => t.assigneeId)).toEqual([a, b])
    for (const t of tasks(c, ch)) await endTurn(c, t.sessionId!, '看了')

    await c.post(ch, { text: '@画师 这个函数是干嘛的', clientId: 'p2', plan: true })
    await settle()
    expect(flows()).toHaveLength(1)
    const s = tasks(c, ch).at(-1)!.sessionId!
    await endTurn(c, s, '它是算价格的。')
    expect(flowOf(c, ch).status).toBe('stopped')

    await c.update(ch, { planFirst: false })
    expect(c.state().channels.find(x => x.id === ch)?.planFirst).toBe(false)
    await c.post(ch, { text: '@画师 直接改一下', clientId: 'p3' })
    await settle()
    expect(flows()).toHaveLength(1)
    expect(tasks(c, ch).at(-1)?.title).toContain('直接改一下')
  })
})

describe('单张任务卡合并（docs/ui/channels-local-rest.md §3.1）', () => {
  it('开了每项活一个副本：建副本、做完提交；合并按顺序删副本删分支写结果，之后不能追加；冲突不删副本', async () => {
    const log: string[] = []
    let conflict = false
    const c = await open({
      copies: {
        create: async (_p, input) => {
          log.push(`create ${input.branch}`)
          return { id: 'cp1', branch: input.branch, path: 'D:/copies/t' }
        },
        remove: async id => void log.push(`remove ${id}`),
        dirty: async () => false,
        commit: async () => void log.push('commit'),
        head: async () => ({ branch: 'main', head: 'abc' }),
        squashMerge: async (_p, branch) => {
          log.push(`merge ${branch}`)
          return conflict
            ? {
                ok: false,
                failure: { kind: 'conflict', action: 'merge', detail: '', remedies: [], files: ['a.txt'] },
                status: null,
              }
            : { ok: true, commit: 'def', merged: true, status: null as never }
        },
        deleteBranch: async (_p, b) => void log.push(`delete ${b}`),
      },
    })
    const a = await c.saveMember(null, { ...agent('画师'), copyPerTask: true })
    const ch = await c.create({ name: 'web', memberIds: [a] })
    await c.post(ch, { text: '@画师 画个图', clientId: 'x' })
    await settle()
    const card = () => tasks(c, ch)[0]
    expect(card().copy).toMatchObject({ id: 'cp1', baseBranch: 'main', baseCommit: 'abc' })
    const created = calls.find(x => x.channel === 'engine:createSession')!.args[0] as { copyId?: string }
    expect(created.copyId).toBe('cp1')
    await endTurn(c, card().sessionId!, '画好了')
    expect(card().status).toBe('done')
    conflict = true
    await c.taskAction(card().id, 'merge')
    expect(card().land).toMatchObject({ kind: 'conflict', files: ['a.txt'] })
    expect(log).not.toContain('remove cp1')
    conflict = false
    log.length = 0
    await c.taskAction(card().id, 'merge')
    expect(log).toEqual([
      'commit',
      'merge pixelsky/task-' +
        card()
          .id.replace(/[^a-zA-Z0-9]/g, '')
          .slice(0, 6),
      'remove cp1',
      'delete ' + card().copy!.branch,
    ])
    expect(card()).toMatchObject({ land: { kind: 'merged', commit: 'def', base: 'main' }, copyRemoved: true })
    await expect(c.taskAction(card().id, 'retry')).rejects.toThrow('合并回去')
    // 回复已合并的卡：写进频道之前就拦下，不留一条没人接的消息
    const before = c.messages(ch).messages.length
    await expect(c.post(ch, { text: '再改一下', replyToId: card().id, clientId: 'late' })).rejects.toThrow('合并回去')
    expect(c.messages(ch).messages).toHaveLength(before)
  })
})

describe('牵头唤醒和同一目录排队（docs/multica-learn.md §11.2）', () => {
  const texts = (c: Channels, id: string) =>
    c.messages(id).messages.filter((m): m is ChannelTextMessage => m.kind === 'message')

  /** 牵头（画师）把活交给程序员：返回牵头那张卡和程序员那张卡 */
  async function handed(c: Channels, ch: string, text = '@程序员 把首页按钮改成蓝色') {
    await c.post(ch, { text: '@画师 安排一下首页', clientId: `q-${now}` })
    await settle()
    const lead = tasks(c, ch).at(-1)!
    await endTurn(c, lead.sessionId!, text)
    return { lead, work: tasks(c, ch).at(-1)! }
  }

  it('牵头经手的活：成员交回结果、没 @ 别人时叫牵头；回 [silent] 不发消息', async () => {
    const { c, a, b, ch } = await setup()
    await c.update(ch, { lead: a, relay: true })
    expect(c.state().channels[0]).toMatchObject({ leadWake: true, leadDispatchOnly: false })
    const { lead, work } = await handed(c, ch)
    expect(work).toMatchObject({ assigneeId: b, relay: { chain: lead.id, hop: 1 } })
    await endTurn(c, work.sessionId!, '改好了，按钮现在是蓝色。')
    const wake = tasks(c, ch).at(-1)!
    expect(wake).toMatchObject({
      assigneeId: a,
      authorId: b,
      title: '牵头接手：把首页按钮改成蓝色',
      wake: { from: ['程序员'] },
      relay: { chain: lead.id, hop: 2, held: null },
    })
    expect(lastTo(wake.sessionId!).text).toBe('改好了，按钮现在是蓝色。')
    const prompt = lastTo(wake.sessionId!).channelPrompt
    expect(prompt).toContain('你是这个频道的牵头')
    expect(prompt).toContain('> 改好了，按钮现在是蓝色。')
    expect(prompt).not.toContain('只负责分派和协调')
    const before = texts(c, ch).length
    await endTurn(c, wake.sessionId!, ' [silent] ')
    expect(tasks(c, ch).find(t => t.id === wake.id)).toMatchObject({ status: 'done', summary: '没有要说的' })
    expect(texts(c, ch)).toHaveLength(before)
    expect(tasks(c, ch)).toHaveLength(3)
  })

  it('牵头只派活不动手：唤醒提示词里写明；牵头再派出去的活做完还会叫它', async () => {
    const { c, a, ch } = await setup()
    await c.update(ch, { lead: a, relay: true, leadDispatchOnly: true })
    const { work } = await handed(c, ch)
    await endTurn(c, work.sessionId!, '改好了。')
    const wake = tasks(c, ch).at(-1)!
    expect(lastTo(wake.sessionId!).channelPrompt).toContain('只负责分派和协调')
    await endTurn(c, wake.sessionId!, '@审查员 看一下按钮')
    const review = tasks(c, ch).at(-1)!
    await endTurn(c, review.sessionId!, '没问题。')
    expect(tasks(c, ch).at(-1)).toMatchObject({ assigneeId: a, wake: { from: ['审查员'] } })
  })

  it('不叫牵头：你直接 @ 成员问的、成员要你决定的、牵头自己的回复、没开互相派活、关掉了', async () => {
    const { c, a, ch } = await setup()
    await c.update(ch, { lead: a, relay: true })
    await c.post(ch, { text: '@程序员 首页用的什么框架', clientId: 'q1' })
    await settle()
    await endTurn(c, tasks(c, ch).at(-1)!.sessionId!, 'React。')
    expect(tasks(c, ch)).toHaveLength(1)
    const one = await handed(c, ch)
    await endTurn(c, one.work.sessionId!, '需要你决定：蓝色还是绿色？')
    expect(tasks(c, ch)).toHaveLength(3)
    // 牵头自己回复没 @ 人
    await c.post(ch, { text: '@画师 首页好了吗', clientId: 'q3' })
    await settle()
    await endTurn(c, tasks(c, ch).at(-1)!.sessionId!, '好了。')
    expect(tasks(c, ch)).toHaveLength(4)
    await c.update(ch, { leadWake: false })
    expect(c.state().channels[0].leadWake).toBe(false)
    const two = await handed(c, ch)
    await endTurn(c, two.work.sessionId!, '改好了。')
    expect(tasks(c, ch).at(-1)!.id).toBe(two.work.id)
    await c.update(ch, { leadWake: true, relay: false })
    await c.post(ch, { text: '@画师 再安排', clientId: 'q5' })
    await settle()
    await endTurn(c, tasks(c, ch).at(-1)!.sessionId!, '@程序员 改一下')
    // 没开互相派活：@ 只是文字，也不会叫牵头
    expect(tasks(c, ch).at(-1)!.assigneeId).toBe(a)
  })

  it('牵头在这件事上已有没做完的唤醒卡：新的结果并进去（做着的记成追加要求），不另开卡', async () => {
    const c = await open()
    const together = (name: string): AgentInput => ({ ...agent(name), sameDir: 'together' })
    const a = await c.saveMember(null, together('画师'))
    const b = await c.saveMember(null, together('程序员'))
    const r = await c.saveMember(null, together('审查员'))
    const ch = await c.create({ name: 'web', memberIds: [a, b, r] })
    await c.update(ch, { lead: a, relay: true })
    await c.post(ch, { text: '@画师 安排一下首页', clientId: 'q1' })
    await settle()
    const lead = tasks(c, ch).at(-1)!
    await endTurn(c, lead.sessionId!, '@程序员 改按钮\n\n@审查员 看文案')
    const [, coder, reviewer] = tasks(c, ch)
    await endTurn(c, coder.sessionId!, '按钮改好了。')
    const wake = tasks(c, ch).at(-1)!
    expect(wake.wake).toEqual({ from: ['程序员'] })
    await endTurn(c, reviewer.sessionId!, '文案没问题。')
    expect(tasks(c, ch)).toHaveLength(4)
    expect(tasks(c, ch).find(t => t.id === wake.id)?.wake).toEqual({ from: ['程序员', '审查员'] })
    // 这一轮做完接着发并进来的结果
    await endTurn(c, wake.sessionId!, '还差文案那边的结果。')
    expect(lastTo(wake.sessionId!).text).toBe('文案没问题。')
    expect(lastTo(wake.sessionId!).channelPrompt).toContain('审查员 做完「看文案」后把活交给了你。')
    expect(tasks(c, ch).find(t => t.id === wake.id)?.round).toBe(2)
  })

  it('同一目录：默认排队等前面那项做完自动开始；照常一起跑、每次都问的成员不排', async () => {
    const c = await open()
    const a = await c.saveMember(null, agent('画师'))
    const b = await c.saveMember(null, agent('程序员'))
    const t = await c.saveMember(null, { ...agent('测试'), sameDir: 'together' })
    const q = await c.saveMember(null, { ...agent('问问'), settings: { permissionMode: 'ask' } })
    const ch = await c.create({ name: 'web', memberIds: [a, b, t, q] })
    await c.post(ch, { text: '@画师 改首页', clientId: '1' })
    await settle()
    await c.post(ch, { text: '@程序员 改登录页', clientId: '2' })
    await settle()
    const [first, second] = tasks(c, ch)
    expect(first.sessionId).toBeTruthy()
    expect(second).toMatchObject({ status: 'queued', dirWait: { memberId: a, title: '改首页', canCopy: false } })
    expect(second.sessionId ?? null).toBeNull()
    await c.post(ch, { text: '@测试 跑一下', clientId: '3' })
    await c.post(ch, { text: '@问问 看看', clientId: '4' })
    await settle()
    expect(tasks(c, ch)[2].sessionId).toBeTruthy()
    expect(tasks(c, ch)[3].sessionId).toBeTruthy()
    await endTurn(c, first.sessionId!, '首页好了。')
    // 「测试」照常一起跑，但它会改文件：还在做时程序员接着等它
    expect(tasks(c, ch)[1]).toMatchObject({ dirWait: { memberId: t } })
    await endTurn(c, tasks(c, ch)[2].sessionId!, '跑完了。')
    expect(tasks(c, ch)[1]).toMatchObject({ dirWait: null, sessionId: expect.any(String) })
  })

  it('同一牵头成员跨频道拟计划：不同项目各开会话，同目录按成员设置排队或并行', async () => {
    const core = { id: 'p2', name: 'core', path: 'D:/core' } as ProjectRecord
    const c = await open({ projects: () => [...projects, core] })
    const plan = async (lead: string, name: string, projectId: string) => {
      const ch = await c.create({ name, projectId, memberIds: [lead] })
      await c.update(ch, { lead })
      await c.post(ch, { text: '请检查项目的依赖版本', clientId: name, plan: true })
      await settle()
      const [task] = tasks(c, ch)
      expect(task?.flow?.stepId).toBe('')
      return task
    }
    const lead = await c.saveMember(null, agent('任务分配'))
    const web = await plan(lead, 'web', 'p1')
    const app = await plan(lead, 'app', 'p2')
    expect(await plan(lead, 'core', 'p2')).toMatchObject({ status: 'queued', sessionId: null })
    const other = await c.saveMember(null, { ...agent('审查'), sameDir: 'together' })
    const first = await plan(other, 'review', 'p1')
    const second = await plan(other, 'docs', 'p1')
    const ids = [web, app, first, second].map(t => t.sessionId)
    expect(new Set(ids).size).toBe(4)
    expect(sends().map(s => s.sessionId)).toEqual(ids)
  })

  it('同一个成员被几个频道同时叫：照常一起跑的各开会话同时做；排队等的一项一项做；一直用同一个会话的照旧排队', async () => {
    const c = await open()
    const t = await c.saveMember(null, { ...agent('测试'), sameDir: 'together' })
    const q = await c.saveMember(null, agent('画师'))
    const s = await c.saveMember(null, { ...agent('共用'), sameDir: 'together', mode: 'shared' })
    const web = await c.create({ name: 'web', memberIds: [t, q, s] })
    const app = await c.create({ name: 'app', memberIds: [t, q, s] })
    await c.post(web, { text: '@测试 跑网页', clientId: '1' })
    await c.post(app, { text: '@测试 跑应用', clientId: '2' })
    await settle()
    const [w1] = tasks(c, web)
    const [a1] = tasks(c, app)
    expect(w1.sessionId).toBeTruthy()
    expect(a1.sessionId).toBeTruthy()
    expect(a1.sessionId).not.toBe(w1.sessionId)
    // 一直用同一个会话：同时只能做一项
    await c.post(web, { text: '@共用 看一下', clientId: '5' })
    await c.post(app, { text: '@共用 也看一下', clientId: '6' })
    await settle()
    expect(tasks(c, web)[1].sessionId).toBeTruthy()
    expect(tasks(c, app)[1]).toMatchObject({ status: 'queued', ahead: 1 })
    // 别人都做完，目录空出来：排队等的画师第一项开始，第二项等它
    await endTurn(c, w1.sessionId!, '网页跑完了。')
    await endTurn(c, a1.sessionId!, '应用跑完了。')
    await endTurn(c, tasks(c, web)[1].sessionId!, '看完了。')
    await endTurn(c, tasks(c, app)[1].sessionId!, '也看完了。')
    await c.post(web, { text: '@画师 改首页', clientId: '3' })
    await c.post(app, { text: '@画师 改图标', clientId: '4' })
    await settle()
    const first = tasks(c, web).at(-1)!
    expect(first.sessionId).toBeTruthy()
    expect(tasks(c, app).at(-1)).toMatchObject({ status: 'queued', ahead: 1 })
    await endTurn(c, first.sessionId!, '首页好了。')
    expect(tasks(c, app).at(-1)!.sessionId).toBeTruthy()
  })

  it('用 Git 副本并行：给这张卡建副本马上开始；排队的卡点「改用副本马上开始」', async () => {
    const created: string[] = []
    const c = await open({
      copies: {
        create: async (_p, input) => {
          created.push(input.name)
          return { id: `c${created.length}`, branch: input.branch, path: `D:/copies/${input.name}` }
        },
        remove: async () => {},
        dirty: async () => false,
      },
    })
    const a = await c.saveMember(null, agent('画师'))
    const b = await c.saveMember(null, { ...agent('程序员'), sameDir: 'copy' })
    const d = await c.saveMember(null, agent('设计'))
    const ch = await c.create({ name: 'web', memberIds: [a, b, d] })
    await c.post(ch, { text: '@画师 改首页', clientId: '1' })
    await settle()
    await c.post(ch, { text: '@程序员 改登录页', clientId: '2' })
    await settle()
    expect(tasks(c, ch)[1]).toMatchObject({ copy: { id: 'c1' }, sessionId: expect.any(String) })
    expect(calls.filter(x => x.channel === 'engine:createSession').at(-1)?.args[0]).toMatchObject({ copyId: 'c1' })
    await c.post(ch, { text: '@设计 出图', clientId: '3' })
    await settle()
    const waiting = tasks(c, ch)[2]
    expect(waiting.dirWait).toMatchObject({ canCopy: true })
    await c.taskAction(waiting.id, 'copyNow')
    await settle()
    expect(tasks(c, ch)[2]).toMatchObject({ dirWait: null, copy: { id: 'c2' }, sessionId: expect.any(String) })
    // 不在等目录的卡：copyNow 不起作用
    await c.taskAction(tasks(c, ch)[0].id, 'copyNow')
    expect(created).toHaveLength(2)
  })

  it('交付带 headline 和「｜」选项的 decide；点按钮拍板后记进步骤结果和要点', async () => {
    const { c, a, b, ch } = await setup()
    const { messageId } = await c.flowAction(ch, {
      type: 'create',
      title: '闭环向导',
      steps: [
        { id: 's1', title: '调研', memberId: a, deps: [], kind: 'work' },
        { id: 's2', title: '修改', memberId: b, deps: ['s1'], kind: 'work' },
      ],
    })
    await c.flowAction(ch, { type: 'start', messageId })
    await settle()
    const s1 = sessionOf(c, ch, 's1')
    c.toolDone(s1, {
      headline: '调研完了：向导做成报告里的子界面。',
      summary: '调研完成。',
      decide: ['上传成功后自动重算报告吗？｜要（建议）｜不要'],
    })
    await endTurn(c, s1, '好了')
    const r1 = stepOf(c, ch, 's1').result
    expect(r1?.headline).toBe('调研完了：向导做成报告里的子界面。')
    expect(r1?.decisions).toEqual([{ q: '上传成功后自动重算报告吗？', options: ['要（建议）', '不要'], suggested: 0 }])
    await c.flowAction(ch, { type: 'decide', messageId, stepId: 's1', index: 0, choice: '要（建议）' })
    expect(stepOf(c, ch, 's1').result?.decisions?.[0].answer).toBe('要（建议）')
    const msg = (await c.page(ch, null, null)).messages.find(m => m.id === messageId)
    expect(msg?.kind === 'message' && msg.flow?.brief?.facts).toContainEqual({
      k: '上传成功后自动重算报告吗？',
      v: '要（建议）',
      by: 'you',
    })
  })
})
