// 牵头派活自动放行（docs/ui/channels-lead-auto-approve.md）：只认牵头本人、到上限转回提议卡、
// 同时开工数、接着用同一个对话、一批交回后叫一次牵头、全局策略
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { EngineConfig, MessageInput } from '@pixelsky/protocol'
import type { EngineEvent, HostEvent, ProjectRecord, SessionSummary, UsageRecord } from '@pixelsky/protocol'
import type { AgentInput, ChannelTask, ChannelTextMessage } from '../../../shared/types/channels'
import {
  DEFAULT_LEAD_AUTO,
  DEFAULT_LEAD_REVIEW,
  cleanLeadAuto,
  cleanLeadAutoPolicy,
  leadAutoOf,
} from '../../../shared/types/channels'
import { ChannelStore } from './store'
import { Channels, type ChannelsDeps } from './service'

const projects: ProjectRecord[] = [{ id: 'p1', name: 'pixel-web', path: 'D:/web' } as ProjectRecord]

let dir: string
let now: number
let opened: Channels[]
let calls: { channel: string; args: unknown[] }[]
let sessions: SessionSummary[]
/** engine:openSession 回的上下文占用（按会话） */
let context: Record<string, { used: number; window: number }>
/** engine:createSession 存下的会话记录 */
let records: Record<string, Record<string, unknown>>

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
        const id = `s${++n}`
        // 会话记录按开的时候的设置存（引擎、成员设置）
        const record = { model: null, ...(args[0] as Record<string, unknown>), id }
        records[id] = record
        sessions.push({ record, state: 'idle' } as SessionSummary)
        return { id }
      }
      if (channel === 'engine:openSession') {
        const id = args[0] as string
        const u = context[id] ?? { used: 10_000, window: 200_000 }
        return {
          snapshot: {
            record: records[id] ?? { id, projectId: 'p1', engine: 'claude', model: null },
            usage: { contextTokens: u.used, contextWindow: u.window },
            items: [],
            pending: [],
          },
        }
      }
      if (channel === 'engine:send')
        return { queueId: (args[1] as { clientMessageId: string }).clientMessageId, status: 'queued' }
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
    planFirst: false,
    alertTimer: false,
    ...extra,
  })
  opened.push(c)
  return c
}

const agent = (name: string, patch: Partial<AgentInput> = {}): AgentInput => ({
  name,
  engine: 'claude',
  projectId: 'p1',
  copyId: null,
  settings: {},
  instructions: '',
  mode: 'per-task',
  sameDir: 'together',
  ...patch,
})
const sends = () =>
  calls
    .filter(c => c.channel === 'engine:send')
    .map(c => ({ sessionId: c.args[0] as string, ...(c.args[1] as MessageInput) }))
const created = () => calls.filter(c => c.channel === 'engine:createSession').length
const tasks = (c: Channels, id: string) => c.messages(id).messages.filter((m): m is ChannelTask => m.kind === 'task')
const texts = (c: Channels, id: string) =>
  c.messages(id).messages.filter((m): m is ChannelTextMessage => m.kind === 'message')
const ev = (sessionId: string, event: EngineEvent): HostEvent => ({ kind: 'session', sessionId, seq: 0, event })

/** 某次发出去的那一轮做完 */
function finish(c: Channels, s: { sessionId: string; clientMessageId: string }, reply: string): void {
  const turn = `turn-${s.clientMessageId}`
  c.hostEvent(
    ev(s.sessionId, {
      type: 'item_completed',
      item: { kind: 'user', id: s.clientMessageId, text: '', createdAt: 0, turnId: turn },
    }),
  )
  c.hostEvent(
    ev(s.sessionId, {
      type: 'item_completed',
      item: { kind: 'assistant', id: `a-${turn}`, text: reply, status: 'completed' },
    }),
  )
  c.hostEvent(ev(s.sessionId, { type: 'turn_completed', turnId: turn, outcome: 'completed', error: null }))
}

/** 一个有牵头的频道：牵头、前端、后端、文档；牵头接了一项活，返回牵头的会话 */
async function withLead(c: Channels, patch: Partial<AgentInput> = {}) {
  const lead = await c.saveMember(null, agent('牵头'))
  const fe = await c.saveMember(null, agent('前端'))
  const be = await c.saveMember(null, agent('后端'))
  const doc = await c.saveMember(null, agent('文档', patch))
  const ch = await c.create({ name: 'web', memberIds: [lead, fe, be, doc] })
  await c.update(ch, { lead })
  await c.post(ch, { text: '@牵头 登录改成验证码', clientId: 'go' })
  await settle()
  return { ch, lead, fe, be, doc, s: sends()[0] }
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'pixelsky-leadauto-'))
  now = 1_000_000
  opened = []
  calls = []
  sessions = []
  context = {}
  records = {}
})
afterEach(async () => {
  for (const c of opened) await c.dispose()
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
})

describe('牵头回顾', () => {
  const engineConfig = () => ({ claude: { peekSessions: 'all', peerSend: true } }) as EngineConfig
  const rules = { ...DEFAULT_LEAD_REVIEW, scope: 'all' as const, send: true, excluded: ['hidden'] }

  it('共用会话的当前轮次才有权限，交接后不能凭旧卡继续读，新牵头也不继承', async () => {
    const c = await open({ engineConfig })
    const lead = await c.saveMember(null, agent('牵头', { mode: 'shared' }))
    const next = await c.saveMember(null, agent('前端'))
    const ch = await c.create({ name: 'web', memberIds: [lead, next] })
    await c.update(ch, { lead, leadReview: rules })
    await c.post(ch, { text: '@牵头 看进展', clientId: 'lead' })
    await settle()
    const s = sends()[0]
    expect(s.channelPrompt).toContain('list_threads')
    expect(c.leadReviewFor(s.sessionId)).toBeNull()
    c.hostEvent(
      ev(s.sessionId, {
        type: 'item_completed',
        item: { kind: 'user', id: s.clientMessageId, text: '', createdAt: now },
      }),
    )
    expect(c.leadReviewFor(s.sessionId)).toMatchObject({ ...rules, turn: s.clientMessageId })
    await c.update(ch, { lead: next })
    expect(c.leadReviewFor(s.sessionId)).toBeNull()
    expect(c.state().channels.find(x => x.id === ch)?.leadReview).toBeUndefined()
    await expect(c.update(ch, { leadReview: { ...rules, days: 0 } })).rejects.toThrow('回顾')
  })

  it('/回顾 单开计划会话，不使用频道工具或外派，报告引用成员名也不会触发接力', async () => {
    const c = await open({ engineConfig })
    const { ch, lead, s } = await withLead(c)
    finish(c, s, '完成')
    await settle()
    const input = { text: '回顾近期对话', review: true, route: lead, clientId: 'review' }
    await expect(c.post(ch, input)).rejects.toThrow('回顾')
    await c.update(ch, { leadReview: rules, relay: true })
    await c.post(ch, input)
    await settle()
    const r = sends()[1]
    expect(r.sessionId).not.toBe(s.sessionId)
    expect(records[r.sessionId].permissionMode).toBe('plan')
    expect(c.sessionMember(r.sessionId)).toMatchObject({ review: true })
    expect(c.leadReviewFor(r.sessionId, true)).toMatchObject({ send: false })
    expect(r.channelPrompt).not.toContain('send_thread')
    finish(c, r, '@前端 上次说还有问题')
    await settle()
    expect(sends()).toHaveLength(2)
    expect(c.leadReviewFor(r.sessionId)).toBeNull()
  })

  it('每日汇总在本机按范围统计，同一天并发巡检只发一次，不带原文或错误', async () => {
    const c = await open({ engineConfig })
    const lead = await c.saveMember(null, agent('牵头'))
    const ch = await c.create({ name: 'web', memberIds: [lead] })
    await c.update(ch, { lead, leadReview: { ...rules, daily: true }, digestHour: 8 })
    now = new Date(2026, 11, 27, 9).getTime()
    for (const projectId of ['p1', 'hidden'])
      sessions.push({
        record: {
          id: projectId,
          projectId,
          title: '私密任务',
          lastReply: '敏感回复',
          updatedAt: now,
          lastOutcome: 'failed',
          lastError: '错误详情',
        },
        state: 'idle',
      } as SessionSummary)
    await Promise.all([c.checkAlerts(), c.checkAlerts()])
    const reports = texts(c, ch).filter(m => m.text.includes('会话回顾'))
    expect(reports).toHaveLength(1)
    expect(reports[0].text).toContain('pixel-web')
    expect(reports[0].text).toContain('共 1 个会话')
    expect(reports[0].text).toContain('1 个待跟进')
    expect(reports[0].text).not.toMatch(/私密|敏感|错误详情/)
    expect(sends()).toHaveLength(0)
  })
})

describe('主 Agent 自主协作', () => {
  it('只读比较三名成员的额度，共用订阅只取一次，绑定账号用于实际派活且不泄露身份', async () => {
    const current = 'a_000000000001'
    const other = 'a_000000000002'
    const reads: string[] = []
    const c = await open({
      currentAccountId: () => current,
      memberQuota: async (provider, account) => {
        reads.push(`${provider}/${account}`)
        return {
          provider,
          accountId: account,
          account: 'private@example.com',
          plan: null,
          status: 'ok',
          windows: [
            { id: '5h', durationMins: 300, usedPercent: account === current ? 99 : 40, resetsAt: null },
            { id: '7d', durationMins: 10080, usedPercent: 86, resetsAt: null },
          ],
          extras: {},
          blocked: null,
          source: 'usage',
          observedAt: now,
          fetchedAt: now,
          refreshable: true,
          error: null,
        }
      },
    })
    const [lead, peer, last] = await Promise.all(
      ['Team1', 'Team2', 'Team3'].map(name => c.saveMember(null, agent(name, { engine: 'codex' }))),
    )
    const ch = await c.create({ name: '测试', memberIds: [lead, peer, last] })
    await c.update(ch, { lead })
    await c.post(ch, { text: '帮我看看谁的额度最多', clientId: 'quota' })
    await settle()
    const [{ sessionId }] = sends()
    const result = await c.toolQuota(sessionId)
    expect(result).toContain('Team1、Team2、Team3（共用额度）')
    expect(result).toContain('5h 剩余 1% · 7d 剩余 14%')
    expect(reads).toEqual([`chatgpt/${current}`])
    expect(result).not.toMatch(/a_0000|private@/)
    expect(created()).toBe(1)
    expect(texts(c, ch).some(t => t.proposal)).toBe(false)
    const subscription = { engine: 'codex', id: other } as const
    await c.saveMember(null, agent('Team3', { id: last, engine: 'codex', settings: { subscription } }))
    const roster = await c.toolMembers(sessionId, 'Team1')
    expect(roster).toContain('与 Team2 共用额度')
    expect(roster).not.toMatch(/Team3|a_0000|private@/)
    expect(await c.toolQuota(sessionId, 'Team3')).toContain('Team3 · chatgpt · 5h 剩余 60%')
    expect(reads.at(-1)).toBe(`chatgpt/${other}`)
    await c.toolPropose(sessionId, 'Team3', '检查文档', true)
    await settle()
    const child = sends()[1].sessionId
    expect(records[child].subscription).toEqual(subscription)
    await expect(c.toolQuota(child)).rejects.toThrow('主 Agent')
    await expect(c.toolQuota(sessionId, '频道外')).rejects.toThrow('频道里没有')
    await expect(c.saveMember(null, agent('Team3', { id: last, settings: { subscription } }))).rejects.toThrow('不匹配')
  })

  it('按主会话实际运行账号读取，查询中途更换全局账号时丢弃旧结果', async () => {
    let current = 'a_000000000001'
    const reads: (string | undefined)[] = []
    const c = await open({
      currentAccountId: () => current,
      memberQuota: async (_, account) => {
        reads.push(account)
        return null
      },
    })
    const { s } = await withLead(c)
    const active = sessions.find(x => x.record.id === s.sessionId)!
    active.activeRoute = { engine: 'claude', accountId: 'a_000000000002', platform: null, model: null, effort: null }
    const pending = c.toolQuota(s.sessionId)
    current = 'a_000000000003'
    await expect(pending).rejects.toThrow('额度来源发生变化')
    expect(reads).toEqual(['a_000000000002', 'a_000000000001'])
    expect(await c.toolQuota(s.sessionId, '牵头')).toContain('暂无可用额度数据')
    expect(reads.at(-1)).toBe('a_000000000002')
  })

  it('切换和解除主成员的固定订阅后，新需求不再复用原账号会话', async () => {
    const c = await open()
    const { ch, lead, s } = await withLead(c)
    finish(c, s, '已完成')
    const subscription = { engine: 'claude', id: 'a_000000000002' } as const
    await c.saveMember(null, agent('牵头', { id: lead, settings: { subscription } }))
    await c.post(ch, { text: '新需求', clientId: 'bound' })
    await settle()
    const bound = sends()[1]
    expect(bound.sessionId).not.toBe(s.sessionId)
    expect(records[bound.sessionId].subscription).toEqual(subscription)
    finish(c, bound, '已完成')
    await c.saveMember(null, agent('牵头', { id: lead }))
    await c.post(ch, { text: '另一项需求', clientId: 'follow' })
    await settle()
    expect(sends()[2].sessionId).not.toBe(bound.sessionId)
    expect(records[sends()[2].sessionId].subscription).toBeUndefined()
  })

  it('待确认提议能查、能等待、不会重复创建，批准后只显示真实任务，回传唤醒同一主会话', async () => {
    const c = await open({ defaultMode: () => 'full' })
    const { ch, s } = await withLead(c)
    const receipt = await c.toolPropose(s.sessionId, '前端', '检查页面', true)
    const proposal = texts(c, ch).at(-1)!
    expect(receipt).toContain(`proposal_id=${proposal.id}`)
    expect(receipt).toContain('pending_approval')
    expect(c.toolStatus(s.sessionId)).toBe(receipt)
    expect(await c.toolPropose(s.sessionId, '前端', '检查页面', true)).toBe(receipt)
    expect(texts(c, ch).filter(t => t.proposal)).toHaveLength(1)
    const waiting = c.toolWait(s.sessionId, [proposal.id])
    await c.proposalAll(ch, proposal.id, true)
    const child = tasks(c, ch)[1]
    expect(await waiting).toContain(`task_id=${child.id}`)
    expect(c.toolStatus(s.sessionId, proposal.id)).toContain('approved')
    expect(c.toolStatus(s.sessionId)).not.toContain('proposal_id')
    finish(c, s, '等待结果')
    await settle()
    expect(tasks(c, ch)[0]).toMatchObject({ status: 'waiting', assignmentWait: 'results' })
    finish(c, sends()[1], '页面正常')
    await settle()
    expect(sends()[2]).toMatchObject({ sessionId: s.sessionId, text: expect.stringContaining('页面正常') })
    finish(c, sends()[2], '已汇总')
    expect(tasks(c, ch)[0]).toMatchObject({ status: 'done', assignmentWait: null })
  })

  it('两项提议分批放行，等回传时改绑主账号，仍在原任务汇总且不再使用旧订阅', async () => {
    const c = await open({ defaultMode: () => 'full' })
    const { ch, s, lead } = await withLead(c)
    await c.toolPropose(s.sessionId, '前端', '检查页面', true)
    await c.toolPropose(s.sessionId, '后端', '核对接口', true)
    const [a, b] = texts(c, ch).filter(t => t.proposal)
    finish(c, s, '等待放行')
    const parent = tasks(c, ch)[0]
    await c.proposal(ch, a.id, true)
    expect(tasks(c, ch)[0].assignmentWait).toBe('approval')
    await c.proposalAll(ch, b.id, true)
    await settle()
    expect(tasks(c, ch)[0].assignmentWait).toBe('results')
    const subscription = { engine: 'claude', id: 'a_000000000002' } as const
    await c.saveMember(null, agent('牵头', { id: lead, settings: { subscription } }))
    finish(c, sends()[1], '页面正常')
    await settle()
    const resume = sends()[3]
    expect(resume.sessionId).not.toBe(s.sessionId)
    expect(records[resume.sessionId].subscription).toEqual(subscription)
    expect(resume.text).toContain('页面正常')
    expect(tasks(c, ch)[0]).toMatchObject({ id: parent.id, sessionId: resume.sessionId, assignmentWait: null })
    finish(c, resume, '等待后端')
    expect(tasks(c, ch)[0].assignmentWait).toBe('results')
    finish(c, sends()[2], '接口正常')
    await settle()
    expect(sends()[4].sessionId).toBe(resume.sessionId)
    finish(c, sends()[4], '汇总完成')
    expect(tasks(c, ch)[0].status).toBe('done')
  })

  it('主会话退出后保留待审批状态，拒绝会唤醒原会话，停止后不再唤醒', async () => {
    const c = await open({ defaultMode: () => 'full' })
    const { ch, s } = await withLead(c)
    await c.toolPropose(s.sessionId, '前端', '检查页面', true)
    const proposal = texts(c, ch).at(-1)!
    finish(c, s, '等待批准')
    await settle()
    const parent = tasks(c, ch)[0]
    expect(parent).toMatchObject({ status: 'waiting', assignmentWait: 'approval', endedAt: null })
    await c.proposal(ch, proposal.id, false)
    await settle()
    expect(sends()[1]).toMatchObject({ sessionId: s.sessionId, text: expect.stringContaining('rejected') })
    expect(c.toolStatus(s.sessionId)).toContain('用户已拒绝')
    await c.toolPropose(s.sessionId, '后端', '检查接口', true)
    finish(c, sends()[1], '等待确认')
    await c.taskAction(parent.id, 'stop')
    await settle()
    expect(tasks(c, ch)[0].status).toBe('stopped')
    expect(texts(c, ch).some(m => m.proposal?.state === 'open')).toBe(false)
    expect(sends()).toHaveLength(2)
  })

  it('普通消息直接开工，成员信息按需读取；更新计划不会进入只读流程或触发派活', async () => {
    const c = await open({ planFirst: undefined })
    const lead = await c.saveMember(null, agent('主理人'))
    const peer = await c.saveMember(null, agent('同事', { instructions: '检查兼容性' }))
    const ch = await c.create({ name: 'web', memberIds: [lead, peer] })
    await c.update(ch, { lead, roles: { [peer]: { duty: '审核补丁' } } })
    await c.post(ch, { text: '继续', clientId: 'short' })
    await settle()
    const [s] = sends()
    expect(c.toolScope(s.sessionId)).toBe('lead')
    expect(s.text).toBe('继续')
    expect(s.origin).toMatchObject({
      channelId: ch,
      lead: true,
      round: 1,
      assigneeId: lead,
      sources: [{ authorName: '林夏', kind: 'proposal' }],
    })
    expect(s.channelPrompt).toContain('主 Agent')
    expect(s.channelPrompt).not.toMatch(/同事|检查兼容性|可用成员|get_quota|task_done|模板|计划模式|task_propose/)
    expect(await c.toolMembers(s.sessionId)).toContain('职责：审核补丁')
    expect(s.channelPrompt).not.toContain('审核补丁')
    expect(records[s.sessionId].permissionMode).not.toBe('plan')
    const steps = [{ text: '收集信息', status: 'in_progress' }]
    c.toolUpdatePlan(s.sessionId, steps)
    expect(tasks(c, ch)[0].agentPlan).toEqual(steps)
    expect(() => c.toolUpdatePlan(s.sessionId, [{ text: '编译', status: 'wrong' }])).toThrow()
    c.toolUpdatePlan(s.sessionId, [])
    expect(tasks(c, ch)[0].agentPlan).toEqual([])
    finish(c, s, '已经完成')
    await settle()
    expect(texts(c, ch).some(t => t.flow)).toBe(false)
    expect(sends()).toHaveLength(1)
    await expect(c.toolPropose(s.sessionId, '同事', '修改', true)).rejects.toThrow('主 Agent')
  })

  it('普通对话可以直接出一张流程草稿，开着自动放行和接力也要等用户开始', async () => {
    const c = await open()
    const { ch, lead, fe, be, s } = await withLead(c)
    await c.update(ch, { relay: true, leadAuto: { ...DEFAULT_LEAD_AUTO, free: true } })
    const steps = [
      { member: '后端', title: '实现验证码接口' },
      { member: '前端', title: '登录页接入', deps: [1] },
      { member: '文档', title: '检查登录流程', kind: 'review', target: 2 },
    ]
    await expect(c.toolDraftFlow(s.sessionId, '登录', [{ ...steps[0], member: '其他频道' }])).rejects.toThrow(
      '不在频道里',
    )
    await expect(c.toolDraftFlow(s.sessionId, '登录', [{ ...steps[0], deps: [2] }, steps[1]])).rejects.toThrow(
      '绕成了圈',
    )
    const receipt = await c.toolDraftFlow(s.sessionId, '验证码登录', steps, { goal: '用验证码登录' })
    const card = texts(c, ch).find(m => m.flow)!
    expect(receipt).toContain(card.id)
    expect(card).toMatchObject({
      authorId: lead,
      replyToId: tasks(c, ch)[0].id,
      flow: {
        status: 'draft',
        planner: { memberId: lead, taskId: null },
        brief: { goal: '用验证码登录' },
        steps: [
          { memberId: be, deps: [], status: 'pending' },
          { memberId: fe, deps: ['s1'], status: 'pending' },
          { kind: 'review', target: 's2', deps: ['s2'] },
        ],
      },
    })
    expect(await c.toolDraftFlow(s.sessionId, '验证码登录', steps)).toContain(card.id)
    finish(c, s, '@后端 接口，@前端 登录页，等你确认')
    await settle()
    expect(texts(c, ch).filter(m => m.flow)).toHaveLength(1)
    expect(tasks(c, ch)).toHaveLength(1)
    expect(sends()).toHaveLength(1)
    await expect(c.toolDraftFlow(s.sessionId, '登录', steps)).rejects.toThrow('主 Agent')
    await c.flowAction(ch, { type: 'start', messageId: card.id })
    await settle()
    expect(tasks(c, ch).slice(1)).toMatchObject([{ assigneeId: be, flow: { messageId: card.id, stepId: 's1' } }])
    expect(c.toolScope(sends()[1].sessionId)).toBe('flow')
    expect(sends()[1]).toMatchObject({
      text: '① 实现验证码接口',
      origin: {
        assigneeId: be,
        lead: false,
        flow: { title: '验证码登录', messageId: card.id, at: card.at },
        sources: [{ kind: 'step', authorId: lead }],
      },
      channelPrompt: expect.stringContaining('用验证码登录'),
    })
    expect(sends()[1].channelPrompt).not.toMatch(/前端|登录页接入|检查登录流程|assign_task|task_propose/)
    await expect(c.toolDraftFlow(sends()[1].sessionId, '登录', steps)).rejects.toThrow('主 Agent')
  })

  it('派活后可追加消息，成员最终结果回到原会话；同一回复里提及成员也不重复派活', async () => {
    const c = await open()
    const { ch, s } = await withLead(c)
    await c.update(ch, { relay: true })
    const receipt = await c.toolPropose(s.sessionId, '前端', '检查按钮', true)
    await settle()
    const [parent, child] = tasks(c, ch)
    expect(c.toolScope(child.sessionId!)).toBe('member')
    expect(child.parentTaskId).toBe(parent.id)
    expect(receipt).toContain(child.id)
    expect(c.toolStatus(s.sessionId)).toContain(child.id)
    await expect(c.toolStop(s.sessionId, parent.id)).rejects.toThrow('当前任务')
    await expect(c.toolStop(child.sessionId!, child.id)).rejects.toThrow('主 Agent')
    await c.toolSendMessage(s.sessionId, child.id, '也检查深色模式')
    finish(c, s, '已请 @前端 检查')
    finish(c, sends()[1], '检查完了')
    await settle()
    expect(sends()).toHaveLength(3)
    expect(sends()[2]).toMatchObject({ sessionId: child.sessionId, text: expect.stringContaining('也检查深色模式') })
    finish(c, sends()[2], '深色模式正常')
    await settle()
    expect(sends()).toHaveLength(4)
    expect(sends()[3]).toMatchObject({ sessionId: s.sessionId, text: expect.stringContaining('深色模式正常') })
    expect(tasks(c, ch)).toHaveLength(2)
    expect(tasks(c, ch)[0]).toMatchObject({ id: parent.id, round: 2 })
    expect(c.toolStatus(s.sessionId, child.id)).toContain('done')
  })

  it('成员还没交回时，用户追问仍能管理原任务，失败回执进入同一会话', async () => {
    const c = await open()
    const { ch, s } = await withLead(c)
    await c.toolPropose(s.sessionId, '前端', '运行构建', true)
    await settle()
    const [parent, child] = tasks(c, ch)
    expect(texts(c, ch).find(m => m.proposal?.taskId === child.id)?.threadId).toBe(parent.id)
    finish(c, s, '等构建结果')
    const posted = await c.post(ch, { text: '进度呢', clientId: 'follow' })
    await settle()
    expect(posted.tasks).toEqual([parent.id])
    expect(c.toolStatus(s.sessionId, child.id)).toContain('运行构建')
    finish(c, sends()[2], '正在构建')
    const member = sends()[1]
    c.hostEvent(
      ev(member.sessionId, {
        type: 'item_completed',
        item: { kind: 'user', id: member.clientMessageId, text: '', createdAt: 0, turnId: 'build' },
      }),
    )
    c.hostEvent(
      ev(member.sessionId, { type: 'turn_completed', turnId: 'build', outcome: 'failed', error: '构建工具不可用' }),
    )
    c.hostEvent(ev(member.sessionId, { type: 'queue', items: [], paused: true }))
    await settle()
    expect(sends()[3]).toMatchObject({ sessionId: s.sessionId, text: expect.stringContaining('构建工具不可用') })
    expect(tasks(c, ch)).toHaveLength(2)
  })

  it('停止主任务后，迟到的成员结果只留在频道，不重新开工', async () => {
    const c = await open()
    const { ch, s } = await withLead(c)
    await c.toolPropose(s.sessionId, '后端', '检查服务', true)
    await settle()
    await c.taskAction(tasks(c, ch)[0].id, 'stop')
    finish(c, sends()[1], '检查完毕')
    await settle()
    expect(tasks(c, ch).map(t => t.status)).toEqual(['stopped', 'done'])
    expect(sends()).toHaveLength(2)
  })

  it('等待期间直接收到结果，退出等待后不再触发第二次唤醒', async () => {
    const c = await open()
    const { ch, s } = await withLead(c)
    await c.toolPropose(s.sessionId, '前端', '检查界面', true)
    await settle()
    const child = tasks(c, ch)[1]
    const waiting = c.toolWait(s.sessionId, [child.id])
    finish(c, sends()[1], '没有问题')
    expect(await waiting).toContain('没有问题')
    finish(c, s, '都好了')
    await settle()
    expect(sends()).toHaveLength(2)
  })

  it('人工放行仍关联原任务，子任务被取消时通知主 Agent，不新增唤醒卡', async () => {
    const c = await open()
    const { ch, s } = await withLead(c)
    await c.setLeadAutoPolicy('locked')
    expect(await c.toolPropose(s.sessionId, '前端', '看一下日志', true)).toContain('等用户决定')
    const proposal = texts(c, ch).at(-1)!
    expect(tasks(c, ch)).toHaveLength(1)
    const child = await c.proposal(ch, proposal.id, true)
    await settle()
    await c.toolStop(s.sessionId, child!)
    finish(c, s, '等待回传')
    await settle()
    expect(tasks(c, ch)[1].status).toBe('stopped')
    expect(sends().at(-1)).toMatchObject({ sessionId: s.sessionId, text: expect.stringContaining('stopped') })
  })
})

describe('牵头派活自动放行', () => {
  it('新频道按全局策略默认开；牵头的提议直接派出，挂在牵头这张卡的接力链上；别的成员照旧出提议卡', async () => {
    const c = await open()
    const { ch, lead, fe, be, s } = await withLead(c)
    expect(c.state().channels.find(x => x.id === ch)?.leadAuto?.on).toBe(true)
    const [leadTask] = tasks(c, ch)
    expect(await c.toolPropose(s.sessionId, '前端', '改登录页')).toContain('已派给 前端')
    await settle()
    const sent = tasks(c, ch).find(t => t.assigneeId === fe)!
    expect(sent).toMatchObject({
      authorId: lead,
      routedBy: { memberId: lead, auto: true },
      batch: `${leadTask.id}:1`,
      relay: { chain: leadTask.id, hop: 1, held: null },
    })
    expect(texts(c, ch).at(-1)?.proposal).toMatchObject({ state: 'sent', auto: true, taskId: sent.id })
    expect(texts(c, ch).at(-1)?.mentions).toEqual([])
    // 前端做的时候提议：不是牵头，照旧等你
    const feSend = sends().find(x => x.sessionId !== s.sessionId)!
    expect(await c.toolPropose(feSend.sessionId, '后端', '加接口')).toContain('等用户决定')
    expect(texts(c, ch).at(-1)?.proposal).toMatchObject({ assigneeId: be, state: 'open' })
    expect(texts(c, ch).at(-1)?.proposal?.auto).toBeUndefined()
  })

  it('同一个成员手上有同样的活不再派；关掉开关、全局一律人工复核时照旧出提议卡', async () => {
    const c = await open()
    const { ch, fe, s } = await withLead(c)
    await c.toolPropose(s.sessionId, '前端', '改登录页')
    expect(await c.toolPropose(s.sessionId, '前端', '改 登录页！')).toContain('手上已经有同样的活')
    expect(tasks(c, ch).filter(t => t.assigneeId === fe)).toHaveLength(1)

    await c.update(ch, { leadAuto: { ...DEFAULT_LEAD_AUTO, on: false } })
    expect(await c.toolPropose(s.sessionId, '后端', '加接口')).toContain('等用户决定')
    await c.update(ch, { leadAuto: DEFAULT_LEAD_AUTO })
    await c.setLeadAutoPolicy('locked')
    expect(c.state().channels.find(x => x.id === ch)?.leadAuto?.on).toBe(false)
    expect(await c.toolPropose(s.sessionId, '文档', '写说明')).toContain('等用户决定')
    await expect(c.update(ch, { leadAuto: DEFAULT_LEAD_AUTO })).rejects.toThrow('一律人工复核')
    // 一律人工复核、默认关：新频道都是关的
    const off = await c.create({ name: 'off' })
    expect(c.state().channels.find(x => x.id === off)?.leadAuto?.on).toBe(false)
  })

  it('牵头被结果叫醒后接着派算下一轮：到上限转回等你，你放行后重新数', async () => {
    const c = await open()
    const { ch, s } = await withLead(c)
    // 不允许互相派活也叫醒牵头：只叫自动派出的活
    await c.update(ch, { leadAuto: { ...DEFAULT_LEAD_AUTO, rounds: 1 } })
    await c.toolPropose(s.sessionId, '前端', '改登录页')
    finish(c, s, '分好了')
    await settle()
    finish(c, sends().at(-1)!, '改好了')
    await settle()
    // 牵头被叫醒（回到原来的对话），在唤醒卡上接着派：第 2 轮
    expect(tasks(c, ch).filter(t => t.wake)).toHaveLength(1)
    // 回复里 @ 不会派活：叫醒时让牵头用 assign_task 接着派
    expect(sends().at(-1)!.channelPrompt).toContain('用 assign_task 派给对应的成员')
    expect(await c.toolPropose(s.sessionId, '后端', '加日志')).toContain('派活的轮数')
    const held = texts(c, ch).at(-1)!
    expect(held.proposal).toMatchObject({ state: 'open', held: 'rounds' })
    await c.proposal(ch, held.id, true)
    expect(await c.toolPropose(s.sessionId, '文档', '写说明')).toContain('已派给')
    // 你放行的那项交回：不允许互相派活时不叫牵头
    await settle()
    const accepted = tasks(c, ch).find(t => t.sourceMessageId === held.id)!
    expect(accepted.routedBy?.auto).toBeFalsy()
    const send = sends().find(x => x.sessionId === accepted.sessionId)!
    finish(c, send, '加好了')
    await settle()
    expect(tasks(c, ch).filter(t => t.wake)).toHaveLength(1)
  })

  it('到上限转回提议卡并写明原因：一次几项、完全放行的成员、每小时用量', async () => {
    let records: UsageRecord[] = []
    const c = await open({ usageRecords: async () => records })
    const { ch, s } = await withLead(c, { settings: { permissionMode: 'full' } })
    await c.update(ch, { leadAuto: { ...DEFAULT_LEAD_AUTO, perBatch: 1, concurrent: 10 } })
    expect(await c.toolPropose(s.sessionId, '文档', '写说明')).toContain('完全放行')
    expect(texts(c, ch).at(-1)?.proposal).toMatchObject({ state: 'open', held: 'full' })
    await c.toolPropose(s.sessionId, '前端', '改登录页')
    expect(await c.toolPropose(s.sessionId, '后端', '加接口')).toContain('这一轮自动派出的已经到')
    expect(texts(c, ch).at(-1)?.proposal).toMatchObject({ state: 'open', held: 'batch' })

    // 每小时用量：自动派出的卡跑过的轮次这一小时用满了
    const auto = tasks(c, ch).filter(t => t.routedBy?.auto)
    const fe = sends().find(x => x.sessionId !== s.sessionId)!
    finish(c, fe, '改好了')
    await settle()
    const turns = tasks(c, ch).find(t => t.id === auto[0].id)!.turns ?? []
    expect(turns.length).toBeGreaterThan(0)
    records = turns.map(
      key =>
        ({
          sessionId: key.slice(0, key.lastIndexOf(':')),
          turnId: key.slice(key.lastIndexOf(':') + 1),
          endedAt: now,
          input: 400_000,
          output: 100_000,
          cacheRead: 9_000_000,
          cacheWrite: 1,
        }) as UsageRecord,
    )
    await c.update(ch, { leadAuto: { ...DEFAULT_LEAD_AUTO, perBatch: 50 } })
    expect(await c.toolPropose(s.sessionId, '前端', '改注册页')).toContain('token 到了')
    expect(texts(c, ch).at(-1)?.proposal).toMatchObject({ held: 'hour' })
  })

  it('派活不用我确认：完全放行、轮数、项数都不拦；关掉回到原来的设置；一律人工复核时打不开', async () => {
    const c = await open()
    const { ch, s } = await withLead(c, { settings: { permissionMode: 'full' } })
    const base = { ...DEFAULT_LEAD_AUTO, on: false, perBatch: 1, rounds: 1 }
    await c.update(ch, { leadAuto: { ...base, free: true } })
    for (const [who, what] of [
      ['文档', '写说明'],
      ['前端', '改登录页'],
      ['后端', '加接口'],
      ['前端', '改注册页'],
      ['后端', '加日志'],
      ['文档', '写更新说明'],
    ])
      expect(await c.toolPropose(s.sessionId, who, what)).toContain('已派给')
    // 界面看到的 on 还是原来的
    expect(c.state().channels.find(x => x.id === ch)?.leadAuto).toMatchObject({ on: false, free: true })
    await c.update(ch, { leadAuto: { ...base, free: false } })
    await c.update(ch, { leadAuto: base })
    expect(leadAutoOf({ leadAuto: base }, 'on').on).toBe(false)
    await c.setLeadAutoPolicy('locked')
    expect(leadAutoOf({ leadAuto: { ...base, free: true } }, 'locked').on).toBe(false)
    await expect(c.update(ch, { leadAuto: { ...base, free: true } })).rejects.toThrow('一律人工复核')
  })

  it('停在那里的提议一起派出：按自动派出算；连点两下不派重；这小时用量到上限只问一次，继续后不再问', async () => {
    let records: UsageRecord[] = []
    const c = await open({ usageRecords: async () => records })
    const { ch, lead, doc, s } = await withLead(c, { settings: { permissionMode: 'full' } })
    await c.toolPropose(s.sessionId, '文档', '写说明')
    await c.toolPropose(s.sessionId, '文档', '写更新说明')
    await c.toolPropose(s.sessionId, '文档', '早就不要的')
    const [stale] = texts(c, ch).filter(m => m.proposal?.request === '早就不要的')
    // 标过已处理的不跟着一起派出
    await c.markNeeds([{ channelId: ch, key: `proposal:${stale.id}`, sig: 'open' }], true)
    const old = texts(c, ch).filter(m => m.proposal?.held === 'full' && m.id !== stale.id)
    expect(old).toHaveLength(2)
    await c.update(ch, { leadAuto: { ...DEFAULT_LEAD_AUTO, free: true } })
    expect(await Promise.all([c.proposalAll(ch, old[0].id, true), c.proposalAll(ch, old[0].id, true)])).toEqual([2, 0])
    const docTasks = tasks(c, ch).filter(t => t.assigneeId === doc)
    expect(docTasks).toHaveLength(2)
    expect(docTasks[0]).toMatchObject({ authorId: lead, routedBy: { memberId: lead, auto: true } })
    expect(docTasks[0].batch).toBe(docTasks[1].batch)

    // 用满这小时的用量
    await settle()
    const first = sends().find(x => x.sessionId !== s.sessionId)!
    finish(c, first, '写好了')
    await settle()
    const key = tasks(c, ch).find(t => t.assigneeId === doc && t.turns?.length)!.turns![0]
    records = [
      {
        sessionId: key.slice(0, key.lastIndexOf(':')),
        turnId: key.slice(key.lastIndexOf(':') + 1),
        endedAt: now,
        input: 600_000,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
      } as UsageRecord,
    ]
    await c.toolPropose(s.sessionId, '前端', '改登录页')
    await c.toolPropose(s.sessionId, '后端', '加接口')
    const hour = texts(c, ch).filter(m => m.proposal?.held === 'hour')
    expect(hour.map(m => m.mentions?.length)).toEqual([1, 0])
    const asked = c.state().needs!.filter(n => n.kind === 'proposal')
    expect(asked).toHaveLength(1)
    expect(asked[0]).toMatchObject({ messageId: hour[0].id, count: 2 })
    // 标为已处理后又停下新的：重新出现、重新 @你
    await c.markNeeds(asked, true)
    expect(c.state().needs!.filter(n => n.kind === 'proposal')).toEqual([])
    await c.toolPropose(s.sessionId, '前端', '改空状态')
    expect(texts(c, ch).at(-1)!.mentions).toHaveLength(1)
    expect(c.state().needs!.find(n => n.kind === 'proposal')).toMatchObject({ messageId: hour[0].id, count: 3 })
    // 「一律人工复核」：不合成一件，逐条显示
    await c.setLeadAutoPolicy('locked')
    expect(
      c
        .state()
        .needs!.filter(n => n.kind === 'proposal')
        .map(n => n.count),
    ).toEqual([undefined, undefined, undefined])
    await c.setLeadAutoPolicy('on')
    expect(await c.proposalAll(ch, hour[0].id, true)).toBe(3)
    expect(c.state().needs!.filter(n => n.kind === 'proposal')).toEqual([])
    expect(await c.toolPropose(s.sessionId, '前端', '改注册页')).toContain('已派给')
  })

  it('成员交回的结果超过 4000 字：牵头收到的写明怎么读全文，牵头读得到', async () => {
    const c = await open()
    const { ch, fe, s } = await withLead(c)
    await c.toolPropose(s.sessionId, '前端', '写评估')
    await settle()
    const member = sends().at(-1)!
    finish(c, s, '派好了')
    await settle()
    finish(c, member, `# 评估\n\n${'字'.repeat(5000)}结尾`)
    await settle()
    const report = texts(c, ch).find(m => m.authorId === fe && m.text.includes('结尾'))!
    const wake = sends().at(-1)!
    expect(wake.channelPrompt).toContain('你是这个频道的牵头')
    expect(wake.origin?.sources[0]).toMatchObject({ kind: 'result', authorId: fe, sourceMessageId: report.id })
    expect(wake.text).not.toContain('结尾')
    expect(wake.channelPrompt).toContain(`（全文 ${report.text.length} 字，用 thread_read(id="${report.id}") 读）`)
    const first = c.toolThread(wake.sessionId, report.id)
    expect(Buffer.byteLength(first)).toBeLessThan(10_000)
    const offset = Number(first.match(/offset=(\d+)/)?.[1])
    expect(offset).toBeGreaterThan(0)
    expect(first).toContain(report.text.slice(0, offset))
    expect(c.toolThread(wake.sessionId, report.id, offset)).toContain(report.text.slice(offset))
  })

  it('聊天派来的活：聊天不能派的成员照旧等你，「一起派出」也不带上它', async () => {
    const c = await open()
    const { ch, doc } = await withLead(c, { settings: { permissionMode: 'full' } })
    await c.update(ch, { leadAuto: { ...DEFAULT_LEAD_AUTO, free: true } })
    // 牵头手上这件事是从聊天里来的
    const store = (c as unknown as { store: ChannelStore }).store
    const [leadTask] = tasks(c, ch)
    store.task(leadTask.id)!.chat = { via: 'qq', root: 'm1' } as ChannelTask['chat']
    const s = sends()[0]
    expect(await c.toolPropose(s.sessionId, '文档', '写说明')).toContain('从聊天里派来')
    const held = texts(c, ch).at(-1)!
    expect(held.proposal).toMatchObject({ state: 'open', held: 'chat' })
    await expect(c.proposalAll(ch, held.id, true)).rejects.toThrow('单独处理')
    // 电脑上开的提案、在聊天里补充的：来源只在流程消息上，也算聊天来的
    delete store.task(leadTask.id)!.chat
    const card = store.task(leadTask.id)!
    card.flow = { messageId: 'f1', stepId: null } as unknown as ChannelTask['flow']
    store.messages.get(ch)!.push({
      kind: 'message',
      id: 'f1',
      channelId: ch,
      at: now,
      authorId: 'you',
      text: '',
      flow: { title: '', steps: [], status: 'done' },
      chat: { via: 'qq', root: 'm1' },
    } as unknown as ChannelTextMessage)
    expect(await c.toolPropose(s.sessionId, '文档', '写更新说明')).toContain('从聊天里派来')
    delete card.flow
    expect(tasks(c, ch).some(t => t.assigneeId === doc)).toBe(false)
    // 询问模式的成员聊天能派：照样直接派出
    await c.saveMember(ch, agent('审查', { settings: { permissionMode: 'ask' } }))
    expect(await c.toolPropose(s.sessionId, '审查', '看一下登录页')).toContain('已派给')
  })

  it('同时开工数满了排着等空位；同一个成员接着用最近的对话（缓存还在、上下文不大），太久、太大的新开', async () => {
    const c = await open()
    const { ch, fe, be, s } = await withLead(c)
    await c.update(ch, { leadAuto: { ...DEFAULT_LEAD_AUTO, concurrent: 1 } })
    await c.toolPropose(s.sessionId, '前端', '改登录页')
    await c.toolPropose(s.sessionId, '后端', '加接口')
    await settle()
    const feTask = tasks(c, ch).find(t => t.assigneeId === fe)!
    const beTask = tasks(c, ch).find(t => t.assigneeId === be)!
    // 牵头、前端发出去了；后端排着
    expect(sends()).toHaveLength(2)
    expect(feTask.sessionId).toBeTruthy()
    expect(beTask).toMatchObject({ status: 'queued', autoQueued: true, sessionId: null })
    const feSend = sends().at(-1)!

    // 前端做完：后端开工；前端再接一项，接着用刚才的对话
    finish(c, feSend, '改好了')
    await settle()
    expect(tasks(c, ch).find(t => t.id === beTask.id)).toMatchObject({ autoQueued: false })
    const beSend = sends().at(-1)!
    finish(c, beSend, '加好了')
    await settle()
    const before = created()
    await c.toolPropose(s.sessionId, '前端', '改错误提示')
    await settle()
    expect(created()).toBe(before)
    expect(sends().at(-1)!.sessionId).toBe(feSend.sessionId)
    expect(tasks(c, ch).at(-1)).toMatchObject({ assigneeId: fe, reused: { context: 5 } })

    // 上下文到了一半：新开
    finish(c, sends().at(-1)!, '改好了')
    await settle()
    context[feSend.sessionId] = { used: 120_000, window: 200_000 }
    await c.toolPropose(s.sessionId, '前端', '改空状态')
    await settle()
    expect(created()).toBe(before + 1)
    expect(tasks(c, ch).at(-1)?.reused).toBeUndefined()

    // 放了一个多小时：缓存过期，新开
    finish(c, sends().at(-1)!, '改好了')
    await settle()
    now += 31 * 60_000
    await c.toolPropose(s.sessionId, '前端', '改深色主题')
    await settle()
    expect(created()).toBe(before + 2)

    // 回归：成员改了权限，按旧设置开的会话不接着用；会话里被改过权限的也不用
    const fresh = sends().at(-1)!
    finish(c, fresh, '改好了')
    await settle()
    await c.saveMember(null, { ...agent('前端'), id: fe, settings: { permissionMode: 'edits' } })
    await c.toolPropose(s.sessionId, '前端', '改按钮颜色')
    await settle()
    expect(created()).toBe(before + 3)
    expect(tasks(c, ch).at(-1)?.reused).toBeUndefined()
    const edits = sends().at(-1)!
    finish(c, edits, '改好了')
    await settle()
    records[edits.sessionId].permissionMode = 'full'
    await c.toolPropose(s.sessionId, '前端', '改图标')
    await settle()
    expect(created()).toBe(before + 4)
  })

  it('回归：上一项活被停下的，那段对话不接着用', async () => {
    const c = await open()
    const { ch, fe, s } = await withLead(c)
    await c.toolPropose(s.sessionId, '前端', '改登录页')
    await settle()
    const first = tasks(c, ch).find(t => t.assigneeId === fe)!
    await c.taskAction(first.id, 'stop')
    await settle()
    expect(tasks(c, ch).find(t => t.id === first.id)?.status).toBe('stopped')
    const before = created()
    await c.toolPropose(s.sessionId, '前端', '改错误提示')
    await settle()
    expect(created()).toBe(before + 1)
    expect(tasks(c, ch).at(-1)?.reused).toBeUndefined()
  })

  it('一批都交回后才叫牵头一次，两份结果并在同一张唤醒卡上；牵头回到派活的那个对话', async () => {
    const c = await open()
    const { ch, lead, s } = await withLead(c)
    await c.update(ch, { relay: true })
    await c.toolPropose(s.sessionId, '前端', '改登录页')
    await c.toolPropose(s.sessionId, '后端', '加接口')
    finish(c, s, '分好了，等结果')
    await settle()
    const [feSend, beSend] = sends().filter(x => x.sessionId !== s.sessionId)
    finish(c, feSend, '登录页改好了')
    await settle()
    expect(tasks(c, ch).filter(t => t.wake)).toHaveLength(0)
    finish(c, beSend, '接口加好了')
    await settle()
    const wakes = tasks(c, ch).filter(t => t.wake)
    expect(wakes).toHaveLength(1)
    expect(wakes[0]).toMatchObject({ assigneeId: lead, wake: { from: ['前端', '后端'] }, reused: { context: 5 } })
    expect(sends().at(-1)!).toMatchObject({
      sessionId: s.sessionId,
      text: '登录页改好了\n\n接口加好了',
      origin: {
        sources: [
          { kind: 'result', authorName: '前端', end: 6 },
          { kind: 'result', authorName: '后端', end: 13 },
        ],
      },
    })
  })
})

describe('自动放行设置的整理', () => {
  it('超出范围、类型不对报中文错误；没设过的频道按关，一律人工复核时关', () => {
    expect(cleanLeadAuto(DEFAULT_LEAD_AUTO)).toEqual(DEFAULT_LEAD_AUTO)
    expect(() => cleanLeadAuto({ ...DEFAULT_LEAD_AUTO, concurrent: 0 })).toThrow('同时开工的项数')
    expect(() => cleanLeadAuto({ ...DEFAULT_LEAD_AUTO, hourTokens: 1.5 })).toThrow('token 上限')
    expect(() => cleanLeadAuto({ ...DEFAULT_LEAD_AUTO, on: 'yes' })).toThrow('自动放行的设置不对')
    expect(() => cleanLeadAutoPolicy('sometimes')).toThrow('全局策略')
    expect(leadAutoOf({}, 'on').on).toBe(false)
    expect(leadAutoOf({ leadAuto: DEFAULT_LEAD_AUTO }, 'locked').on).toBe(false)
    expect(leadAutoOf({ leadAuto: DEFAULT_LEAD_AUTO }, 'off').on).toBe(true)
  })
})
