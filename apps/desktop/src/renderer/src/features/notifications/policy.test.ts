import { describe, expect, it } from 'vitest'
import type { HostEvent } from '@pixelsky/protocol'
import {
  backgroundChange,
  chimes,
  createDeliveryState,
  decide,
  DEFAULT_NOTIFICATION_PREFS,
  inSchedule,
  isQuiet,
  newlyStopped,
  nextMorning,
  notificationFor,
  recoveredIntents,
  sanitizeNotificationPrefs,
  settledIntent,
  type NotificationIntent,
  type NotificationPrefs,
} from './policy'

const at = (h: number, m = 0) => new Date(2026, 9, 9, h, m)
const prefs = (patch: Partial<NotificationPrefs> = {}): NotificationPrefs => ({
  ...DEFAULT_NOTIFICATION_PREFS,
  ...patch,
  schedule: { ...DEFAULT_NOTIFICATION_PREFS.schedule, ...patch.schedule },
})
const intent = (kind: NotificationIntent['kind'], sessionId = 's1', key = kind + sessionId): NotificationIntent => ({
  kind,
  sessionId,
  dedupeKey: key,
  detail: null,
})
const session = (event: unknown): HostEvent => ({ kind: 'session', sessionId: 's1', seq: 1, event }) as HostEvent

describe('勿扰', () => {
  it('定时勿扰可以跨午夜，起止相同或关闭时不生效', () => {
    const night = { enabled: true, from: '22:00', to: '08:00' }
    expect(inSchedule(night, at(23))).toBe(true)
    expect(inSchedule(night, at(7, 59))).toBe(true)
    expect(inSchedule(night, at(8))).toBe(false)
    expect(inSchedule(night, at(12))).toBe(false)
    expect(inSchedule({ enabled: true, from: '13:00', to: '14:00' }, at(13, 30))).toBe(true)
    expect(inSchedule({ enabled: true, from: '09:00', to: '09:00' }, at(9))).toBe(false)
    expect(inSchedule({ ...night, enabled: false }, at(23))).toBe(false)
  })
  it('手动勿扰到期后自动结束', () => {
    const now = at(10)
    expect(isQuiet(prefs({ dndUntil: now.getTime() + 1000 }), now)).toBe(true)
    expect(isQuiet(prefs({ dndUntil: now.getTime() - 1 }), now)).toBe(false)
  })
  it('直到明早 8:00：凌晨就是当天 8 点，过了 8 点是第二天', () => {
    expect(nextMorning(at(2))).toBe(at(8).getTime())
    expect(nextMorning(at(9))).toBe(new Date(2026, 9, 10, 8).getTime())
    expect(nextMorning(at(8))).toBe(new Date(2026, 9, 10, 8).getTime())
  })
})

describe('偏好校验', () => {
  it('损坏或旧版数据逐项回退到默认值', () => {
    expect(sanitizeNotificationPrefs('坏数据')).toEqual(DEFAULT_NOTIFICATION_PREFS)
    expect(
      sanitizeNotificationPrefs({
        completed: false,
        sound: 'yes',
        dndUntil: Infinity,
        schedule: { enabled: true, from: '25:00', to: '07:30' },
      }),
    ).toEqual({
      ...DEFAULT_NOTIFICATION_PREFS,
      completed: false,
      schedule: { enabled: true, from: '22:00', to: '07:30' },
    })
  })
})

describe('引擎事件 → 提醒', () => {
  it('完成、失败提醒，用户打断不提醒；审批按请求 id 去重', () => {
    expect(
      notificationFor(session({ type: 'turn_completed', turnId: 't', outcome: 'completed', error: null })),
    ).toMatchObject({ kind: 'completed', dedupeKey: 'c:s1:t' })
    // 计划没勾完：还是「完成」那一类（同一个开关），带上剩几步
    expect(
      notificationFor(
        session({
          type: 'turn_completed',
          turnId: 't',
          outcome: 'completed',
          error: null,
          planLeft: { itemId: 'p', left: 2, total: 5, next: 'b' },
        }),
      ),
    ).toMatchObject({ kind: 'completed', planLeft: 2 })
    expect(
      notificationFor(session({ type: 'turn_completed', turnId: 't', outcome: 'completed', error: null })),
    ).not.toHaveProperty('planLeft')
    expect(
      notificationFor(session({ type: 'turn_completed', turnId: 't', outcome: 'failed', error: '额度不足' })),
    ).toMatchObject({ kind: 'failed', detail: '额度不足' })
    expect(
      notificationFor(session({ type: 'turn_completed', turnId: 't', outcome: 'interrupted', error: null })),
    ).toBeNull()
    expect(
      notificationFor(
        session({
          type: 'approval_request',
          request: {
            requestId: 'r1',
            itemId: null,
            kind: 'command',
            title: '运行命令',
            command: 'npm test',
            alwaysScopes: [],
          },
        }),
      ),
    ).toMatchObject({ kind: 'waiting', dedupeKey: 'w:s1:r1', detail: 'npm test' })
    expect(notificationFor(session({ type: 'status', state: 'idle' }))).toBeNull()
    expect(notificationFor({ kind: 'usage_recorded' })).toBeNull()
  })
})

describe('提示音的偏好', () => {
  it('旧数据没有这些字段：用默认的；选的声音不认识、导入的被删掉：退回默认', () => {
    expect(sanitizeNotificationPrefs({ sound: true })).toMatchObject({
      sounds: DEFAULT_NOTIFICATION_PREFS.sounds,
      volume: 0.8,
      customSounds: [],
    })
    const own = { id: 'own-1', name: '铃声' }
    expect(
      sanitizeNotificationPrefs({
        sounds: { completed: 'own-1', failed: 'system', waiting: 'nope' },
        customSounds: [own, { id: 'bad', name: 'x' }, null],
        volume: 5,
      }),
    ).toMatchObject({
      sounds: { completed: 'own-1', failed: 'system', waiting: DEFAULT_NOTIFICATION_PREFS.sounds.waiting },
      customSounds: [own],
      volume: 1,
    })
    expect(sanitizeNotificationPrefs({ sounds: { completed: 'own-1' }, customSounds: [] }).sounds.completed).toBe(
      DEFAULT_NOTIFICATION_PREFS.sounds.completed,
    )
    expect(
      sanitizeNotificationPrefs({ customSounds: Array.from({ length: 12 }, (_, i) => ({ id: `own-${i}`, name: 'a' })) })
        .customSounds,
    ).toHaveLength(10)
  })
})

describe('不弹通知时响一声', () => {
  it('只有窗口在前台才没弹的响；关了提示音、勿扰、重复、弹出来的都不响', () => {
    expect(chimes({ show: false, reason: 'viewing' }, prefs())).toBe(true)
    expect(chimes({ show: false, reason: 'focused' }, prefs())).toBe(true)
    expect(chimes({ show: false, reason: 'viewing' }, prefs({ sound: false }))).toBe(false)
    for (const reason of ['disabled', 'quiet', 'duplicate', 'throttled'] as const)
      expect(chimes({ show: false, reason }, prefs())).toBe(false)
    expect(chimes({ show: true, summary: false }, prefs())).toBe(false)
  })
})

describe('是否弹出', () => {
  const base = { prefs: prefs(), focused: false, viewing: false, now: at(10).getTime() }
  it('开关、勿扰、前台规则', () => {
    expect(decide(intent('completed'), { ...base, prefs: prefs({ completed: false }) }, createDeliveryState())).toEqual(
      { show: false, reason: 'disabled' },
    )
    expect(
      decide(intent('completed'), { ...base, prefs: prefs({ dndUntil: base.now + 1 }) }, createDeliveryState()),
    ).toEqual({ show: false, reason: 'quiet' })
    expect(decide(intent('completed'), { ...base, focused: true }, createDeliveryState())).toEqual({
      show: false,
      reason: 'focused',
    })
    // 关闭「仅后台」：前台时只要没在看这个会话就提醒
    const any = prefs({ unfocusedOnly: false })
    expect(
      decide(intent('completed'), { ...base, prefs: any, focused: true, viewing: true }, createDeliveryState()),
    ).toEqual({ show: false, reason: 'viewing' })
    expect(decide(intent('completed'), { ...base, prefs: any, focused: true }, createDeliveryState())).toEqual({
      show: true,
      summary: false,
    })
    expect(decide(intent('completed'), base, createDeliveryState())).toEqual({ show: true, summary: false })
  })
  it('同一个提醒只发一次；勿扰期间跳过的不补发', () => {
    const state = createDeliveryState()
    expect(decide(intent('waiting'), { ...base, prefs: prefs({ dndUntil: base.now + 1 }) }, state).show).toBe(false)
    expect(decide(intent('waiting'), { ...base, now: base.now + 10_000 }, state)).toEqual({
      show: false,
      reason: 'duplicate',
    })
  })
  it('同一会话 3 秒内只弹一次；10 秒内超过 4 条合并成一条摘要，之后静默', () => {
    const state = createDeliveryState()
    expect(decide(intent('completed', 's1', 'a'), base, state).show).toBe(true)
    expect(decide(intent('failed', 's1', 'b'), { ...base, now: base.now + 1000 }, state)).toEqual({
      show: false,
      reason: 'throttled',
    })
    const results = ['s2', 's3', 's4', 's5', 's6'].map((id, i) =>
      decide(intent('completed', id), { ...base, now: base.now + 100 * (i + 1) }, state),
    )
    expect(results.map(r => (r.show ? (r.summary ? 'summary' : 'show') : r.reason))).toEqual([
      'show',
      'show',
      'show',
      'summary',
      'throttled',
    ])
    expect(decide(intent('completed', 's7'), { ...base, now: base.now + 20_000 }, state)).toEqual({
      show: true,
      summary: false,
    })
  })
})

describe('后台子智能体还在跑（docs/ui/notifications.md §7）', () => {
  it('这一轮说完了但后台还在跑：不提醒完成；失败照常提醒', () => {
    expect(
      notificationFor(
        session({ type: 'turn_completed', turnId: 't', outcome: 'completed', error: null, background: 3 }),
      ),
    ).toBeNull()
    expect(
      notificationFor(session({ type: 'turn_completed', turnId: 't', outcome: 'failed', error: 'x', background: 1 })),
    ).toMatchObject({ kind: 'failed' })
  })

  it('后台跑完、会话空着才开始等；引擎接着干或又有后台在跑就不用补', () => {
    const idle = () => true
    expect(backgroundChange(session({ type: 'background', count: 0 }), idle)).toEqual({
      sessionId: 's1',
      change: 'settled',
    })
    expect(backgroundChange(session({ type: 'background', count: 0 }), () => false)).toMatchObject({
      change: 'busy',
    })
    expect(backgroundChange(session({ type: 'background', count: 2 }), idle)).toMatchObject({ change: 'busy' })
    expect(backgroundChange(session({ type: 'turn_started', turnId: 't2' }), idle)).toMatchObject({ change: 'busy' })
    expect(backgroundChange(session({ type: 'status', state: 'idle' }), idle)).toBeNull()
    expect(settledIntent('s1', 5)).toEqual({ kind: 'completed', sessionId: 's1', dedupeKey: 'b:s1:5', detail: null })
  })
})

describe('recoveredIntents', () => {
  it('只给还在等你处理的会话补提醒', () => {
    const sessions = [
      { record: { id: 'a' }, state: 'waiting' },
      { record: { id: 'b' }, state: 'running' },
      { record: { id: 'c' }, state: 'idle' },
    ]
    expect(recoveredIntents(sessions)).toEqual([
      { kind: 'waiting', sessionId: 'a', dedupeKey: 'w:a:recovered', detail: null },
    ])
  })
})

describe('newlyStopped（PR 自动修到了上限）', () => {
  const url = 'https://github.com/o/r/pull/7'
  const status = (stopped: string[]) => ({
    prs: { s1: [{ url: 'https://github.com/O/r/pull/7', number: 7 }] } as never,
    autofix: { enabled: true, off: [], sent: { [url]: ['a', 'b', 'c'] }, stopped, messages: [] },
  })

  it('第一次拿到状态只当起点；之后新停的提醒一次，找出在哪个对话里', () => {
    expect(newlyStopped(null, status([url]))).toEqual([])
    expect(newlyStopped(new Set([url]), status([url]))).toEqual([])
    expect(newlyStopped(new Set(), status([url]))).toEqual([{ url, sessionId: 's1', number: 7, rounds: 3 }])
    expect(newlyStopped(new Set(), { prs: {}, autofix: status([url]).autofix })).toEqual([])
    expect(newlyStopped(new Set(), { prs: {} })).toEqual([])
  })
})
