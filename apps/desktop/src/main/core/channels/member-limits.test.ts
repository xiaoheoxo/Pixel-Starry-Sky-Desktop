// 成员的每天花费上限（docs/ui/member-page.md §2.3）：到了不开工、卡上记 capWait、频道里提醒一次，
// 「今天放开」或第二天 0:00 的巡检放出排着的活；80% 时提醒；管不了的成员（远端、不报花费的引擎）不拦
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { EngineEvent, HostEvent, ProjectRecord, SessionSummary, UsageRecord } from '@pixelsky/protocol'
import type { AgentInput, ChannelTask, ChannelTextMessage } from '../../../shared/types/channels'
import { cleanMemberLimits, dailyState, dayKey, limitBlock } from '../../../shared/channels/memberLimits'
import { ChannelStore } from './store'
import { Channels } from './service'

const projects: ProjectRecord[] = [{ id: 'p1', name: 'pixel-web', path: 'D:/web' } as ProjectRecord]
const DAY = 86_400_000

let dir: string
let now: number
let opened: Channels[]
let calls: { channel: string; args: unknown[] }[]
let sessions: SessionSummary[]
let usage: UsageRecord[]

const settle = async () => {
  for (let i = 0; i < 10; i++) {
    await new Promise(r => setTimeout(r, 2))
    for (const c of opened) await (c as unknown as { store: ChannelStore }).store.flush()
  }
}

async function open(): Promise<Channels> {
  const store = new ChannelStore(dir)
  await store.init()
  let n = 0
  const c = new Channels({
    store,
    call: async (channel, args) => {
      calls.push({ channel, args })
      if (channel === 'engine:createSession') {
        const id = `s${++n}`
        sessions.push({ record: { id, projectId: 'p1' }, state: 'idle' } as SessionSummary)
        return { id }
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
    now: () => now,
    usageRecords: async () => usage,
    channelTools: true,
    planFirst: false,
    alertTimer: false,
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
    .map(c => ({ sessionId: c.args[0] as string, ...(c.args[1] as { clientMessageId: string }) }))
const tasks = (c: Channels, id: string) => c.messages(id).messages.filter((m): m is ChannelTask => m.kind === 'task')
const alerts = (c: Channels, id: string) =>
  c.messages(id).messages.filter((m): m is ChannelTextMessage => m.kind === 'message' && !!m.alert)
const ev = (sessionId: string, event: EngineEvent): HostEvent => ({ kind: 'session', sessionId, seq: 0, event })

function finish(c: Channels, s: { sessionId: string; clientMessageId: string }): void {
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
      item: { kind: 'assistant', id: `a-${turn}`, text: '好了', status: 'completed' },
    }),
  )
  c.hostEvent(ev(s.sessionId, { type: 'turn_completed', turnId: turn, outcome: 'completed', error: null }))
}

/** 给这张卡记下的轮次一条花了 costUsd 的用量记录 */
function spend(task: ChannelTask, costUsd: number): void {
  for (const key of task.turns ?? [])
    usage.push({
      sessionId: key.slice(0, key.lastIndexOf(':')),
      turnId: key.slice(key.lastIndexOf(':') + 1),
      endedAt: now,
      durationMs: 1000,
      input: 1,
      output: 1,
      cacheRead: 0,
      cacheWrite: 0,
      costUsd,
    } as UsageRecord)
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'pixelsky-limits-'))
  // 本机时间的中午，往后走几个小时不跨天
  now = new Date(2026, 11, 11, 12).getTime()
  opened = []
  calls = []
  sessions = []
  usage = []
})
afterEach(async () => {
  for (const c of opened) await c.dispose()
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
})

describe('成员每天花费上限', () => {
  it('到了上限后面的活排着、提醒一次；今天放开就开始，第二天 0:00 巡检也放出', async () => {
    const c = await open()
    const fe = await c.saveMember(null, agent('前端', { limits: { dailyUsd: 1 } }))
    const ch = await c.create({ name: 'web', memberIds: [fe] })
    await c.post(ch, { text: '@前端 改登录页', clientId: 'a' })
    await settle()
    finish(c, sends()[0])
    await settle()
    // 花到 80%：提醒一次，不拦
    spend(tasks(c, ch)[0], 0.85)
    await c.refreshMemberUsage()
    await settle()
    expect(alerts(c, ch).map(m => m.alert?.rule)).toEqual(['costWarn'])
    // 花到上限：再派的活排着，不发出去
    usage = []
    spend(tasks(c, ch)[0], 1.2)
    await c.refreshMemberUsage()
    await settle()
    await c.post(ch, { text: '@前端 改注册页', clientId: 'b' })
    await settle()
    expect(sends()).toHaveLength(1)
    const queued = tasks(c, ch)[1]
    expect(queued).toMatchObject({ status: 'queued', capWait: true })
    const cap = alerts(c, ch).filter(m => m.alert?.rule === 'costCap')
    expect(cap).toHaveLength(1)
    expect(cap[0].alert).toMatchObject({ memberId: fe, state: 'open' })
    expect(cap[0].text).toContain('$1.20')

    // 今天放开：排着的开始，花费提醒都关掉；放开只记当天，保存设置不丢
    await c.alertAction(ch, cap[0].id, 'lift')
    await settle()
    expect(sends()).toHaveLength(2)
    expect(tasks(c, ch)[1].capWait).toBe(false)
    expect(alerts(c, ch).every(m => m.alert?.state === 'done')).toBe(true)
    const saved = c.state().members.find(m => m.id === fe)
    expect(saved?.kind === 'agent' && saved.config?.capLiftedOn).toBe(dayKey(now))
  })

  it('第二天 0:00 后的巡检放出排着的活；调高上限也放出', async () => {
    const c = await open()
    // 排队等：调高上限时只放出排在最前的一项
    const fe = await c.saveMember(null, agent('前端', { limits: { dailyUsd: 1, warnAt80: false }, sameDir: 'queue' }))
    const ch = await c.create({ name: 'web', memberIds: [fe] })
    await c.post(ch, { text: '@前端 改登录页', clientId: 'a' })
    await settle()
    finish(c, sends()[0])
    await settle()
    spend(tasks(c, ch)[0], 2)
    await c.refreshMemberUsage()
    await c.post(ch, { text: '@前端 改注册页', clientId: 'b' })
    await c.post(ch, { text: '@前端 改设置页', clientId: 'c' })
    await settle()
    expect(sends()).toHaveLength(1)
    // 同一天巡检不放
    await c.checkAlerts()
    await settle()
    expect(sends()).toHaveLength(1)
    // 调高上限：第二项开始
    const config = c.state().members.find(m => m.id === fe)
    if (config?.kind !== 'agent' || !config.config) throw new Error('no member')
    const { createdAt: _c, sharedSessionId: _s, machineId: _m, capLiftedOn: _l, ...rest } = config.config
    await c.saveMember(null, { ...rest, limits: { dailyUsd: 5 } })
    await settle()
    expect(sends()).toHaveLength(2)
    // 改回 1 再做完：第三项又排着
    await c.saveMember(null, { ...rest, limits: { dailyUsd: 1 } })
    finish(c, sends()[1])
    await settle()
    expect(sends()).toHaveLength(2)
    expect(tasks(c, ch)[2]).toMatchObject({ status: 'queued', capWait: true })
    // 过了 0:00：昨天的花费不算
    now += DAY
    await c.checkAlerts()
    await settle()
    expect(sends()).toHaveLength(3)
  })

  it('重启后用量还没算过：到了上限的成员先等算完，不先开一项', async () => {
    const c = await open()
    const fe = await c.saveMember(null, agent('前端', { limits: { dailyUsd: 1, warnAt80: false } }))
    const ch = await c.create({ name: 'web', memberIds: [fe] })
    await c.post(ch, { text: '@前端 改登录页', clientId: 'a' })
    await settle()
    finish(c, sends()[0])
    await settle()
    spend(tasks(c, ch)[0], 2)
    await c.dispose()
    opened = opened.filter(x => x !== c)
    const again = await open()
    await again.post(ch, { text: '@前端 改注册页', clientId: 'b' })
    await settle()
    expect(sends()).toHaveLength(1)
    expect(tasks(again, ch)[1]).toMatchObject({ status: 'queued', capWait: true })
  })

  it('远端成员、不报花费又没走平台的引擎不拦；守则清洗', () => {
    const base = { machineId: 'local', engine: 'claude' as const, settings: {}, limits: { dailyUsd: 1 } }
    expect(dailyState(base, 1, now)?.hit).toBe(true)
    expect(dailyState({ ...base, capLiftedOn: dayKey(now) }, 1, now)?.hit).toBe(false)
    expect(limitBlock('ssh-1', 'claude', false)).toBe('remote')
    expect(limitBlock('local', 'codex', false)).toBe('noCost')
    expect(limitBlock('local', 'codex', true)).toBeNull()
    expect(dailyState({ ...base, machineId: 'ssh-1' }, 9, now)).toBeNull()
    expect(cleanMemberLimits({ dailyUsd: -1, warnAt80: true })).toBeUndefined()
    expect(cleanMemberLimits({ dailyUsd: 2.345, warnAt80: false, x: 1 })).toEqual({ dailyUsd: 2.35, warnAt80: false })
  })
})
