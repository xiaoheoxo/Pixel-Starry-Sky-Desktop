// 输入框上方「交给：」的预演和频道的「默认谁接」（docs/ui/channels-simplify.md §5.1、§5.2）
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ProjectRecord, SessionSummary } from '@pixelsky/protocol'
import type { AgentInput, ChannelTask } from '../../../shared/types/channels'
import { ChannelStore } from './store'
import { Channels } from './service'

const projects: ProjectRecord[] = [{ id: 'p1', name: 'pixel-web', path: 'D:/web' } as ProjectRecord]

let dir: string
let now: number
let opened: Channels[]

async function open(): Promise<Channels> {
  const store = new ChannelStore(dir)
  await store.init()
  let n = 0
  const sessions: SessionSummary[] = []
  const c = new Channels({
    store,
    call: async channel => {
      if (channel === 'engine:createSession') {
        const id = `s${++n}`
        sessions.push({ record: { id, projectId: 'p1' }, state: 'idle' } as SessionSummary)
        return { id }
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
    planFirst: false,
    alertTimer: false,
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
  sameDir: 'together',
})

const settle = async () => {
  for (let i = 0; i < 10; i++) {
    await new Promise(r => setTimeout(r, 2))
    for (const c of opened) await (c as unknown as { store: ChannelStore }).store.flush()
  }
}

async function channel(c: Channels) {
  const lead = await c.saveMember(null, agent('牵头'))
  const fe = await c.saveMember(null, agent('前端'))
  const ch = await c.create({ name: 'web', memberIds: [lead, fe] })
  return { ch, lead, fe }
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'pixelsky-route-'))
  now = 1_000_000
  opened = []
})
afterEach(async () => {
  for (const c of opened) await c.dispose()
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
})

describe('交给谁的预演', () => {
  it('没设牵头、短消息、斜杠、@ 成员、只记一笔、改给某个成员', async () => {
    const c = await open()
    const { ch, lead, fe } = await channel(c)
    const long = '登录页加一个记住我的选项'
    expect(c.route(ch, { text: long })).toEqual({ kind: 'none', why: 'noLead' })
    await c.update(ch, { lead })
    // 默认直接交给主 Agent，短消息也一样
    expect(c.route(ch, { text: long })).toEqual({ kind: 'lead', memberId: lead, plan: { on: false, last: null } })
    expect(c.route(ch, { text: '继续' })).toMatchObject({ kind: 'lead', memberId: lead, plan: { on: false } })
    expect(c.route(ch, { text: '/compact 现在压缩一下' })).toEqual({ kind: 'none', why: 'slash' })
    // 测试关了 @ 先出计划（deps.planFirst）：开关默认关
    const off = { on: false, last: null }
    expect(c.route(ch, { text: '@前端 把按钮改成主题色' })).toEqual({ kind: 'members', memberIds: [fe], plan: off })
    expect(c.route(ch, { text: long, route: 'note' })).toEqual({ kind: 'none', why: 'note' })
    expect(c.route(ch, { text: '好的', route: fe })).toEqual({
      kind: 'members',
      memberIds: [fe],
      plan: off,
      picked: true,
    })
    // 正文里 @ 了别人：按正文的，「改」选的不算
    expect(c.route(ch, { text: '@前端 把按钮改成主题色', route: lead })).toEqual({
      kind: 'members',
      memberIds: [fe],
      plan: off,
    })
    // 改给不在频道里的：当没改
    expect(c.route(ch, { text: long, route: 'nobody' })).toMatchObject({ kind: 'lead', memberId: lead })
  })

  it('默认谁接：只接 @、交给某个成员；成员移出频道时清掉；不是本频道的 AI 成员不让设', async () => {
    const c = await open()
    const { ch, lead, fe } = await channel(c)
    await c.update(ch, { lead })
    const long = '登录页加一个记住我的选项'
    await c.update(ch, { replyTo: { kind: 'mention' } })
    expect(c.state().channels[0].replyTo).toEqual({ kind: 'mention' })
    expect(c.route(ch, { text: long })).toEqual({ kind: 'none', why: 'mention' })
    await c.update(ch, { replyTo: { kind: 'member', memberId: fe } })
    expect(c.route(ch, { text: long })).toEqual({ kind: 'member', memberId: fe, plan: { on: false, last: null } })
    expect(c.route(ch, { text: '好的' })).toEqual({ kind: 'none', why: 'short' })
    await expect(c.update(ch, { replyTo: { kind: 'member', memberId: 'ghost' } })).rejects.toThrow('AI 成员')
    await c.removeMember(ch, fe)
    expect(c.state().channels[0].replyTo).toBeNull()
    expect(c.route(ch, { text: long })).toMatchObject({ kind: 'lead', memberId: lead })
    await c.update(ch, { replyTo: null })
    expect(c.state().channels[0].replyTo).toBeNull()
  })

  it('发出去和预演一致：默认交给牵头、只记一笔没人接、改给某个成员、频道默认交给某个成员', async () => {
    const c = await open()
    const { ch, lead, fe } = await channel(c)
    await c.update(ch, { lead })
    const assignees = () =>
      c
        .messages(ch)
        .messages.filter((m): m is ChannelTask => m.kind === 'task')
        .map(t => t.assigneeId)
    const long = '登录页加一个记住我的选项'
    await c.post(ch, { text: long, clientId: 'a' })
    await settle()
    expect(assignees()).toEqual([lead])
    // 只记一笔：不交给牵头、不派活
    await c.post(ch, { text: long + '二', clientId: 'b', route: 'note' })
    await settle()
    expect(assignees()).toEqual([lead])
    // 改给前端：等于这条 @ 了它，不用写 @，太短也交
    await c.post(ch, { text: '好的', clientId: 'c', route: fe })
    await settle()
    expect(assignees()).toEqual([lead, fe])
    await expect(c.post(ch, { text: '好的', clientId: 'd', route: 'ghost' })).rejects.toThrow('不在这个频道里')
    // 正文 @ 了前端、「改」选的是牵头：派给前端
    await c.post(ch, { text: '@前端 再看一下按钮', clientId: 'd2', route: lead })
    await settle()
    expect(assignees()).toEqual([lead, fe, fe])
    // 频道默认交给前端：不 @ 的话交给它；它手上的活还没做完，追加进那一轮（不另开卡），消息下面标「已交给」
    await c.update(ch, { replyTo: { kind: 'member', memberId: fe } })
    const { message: handed } = await c.post(ch, { text: '把按钮颜色改成主题色', clientId: 'e' })
    await settle()
    expect(assignees()).toEqual([lead, fe, fe])
    expect(handed.handed?.memberId).toBe(fe)
    // 只接 @：不 @ 的话没人接
    await c.update(ch, { replyTo: { kind: 'mention' } })
    await c.post(ch, { text: '把按钮颜色再改一下吧', clientId: 'f' })
    await settle()
    expect(assignees()).toEqual([lead, fe, fe])
  })
})
