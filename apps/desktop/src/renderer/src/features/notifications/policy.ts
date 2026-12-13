// 通知的判断规则（docs/ui/notifications.md §2–§3）。纯函数，不依赖 window，可以直接单测。
import type { HostEvent } from '@pixelsky/protocol'
import type { SessionStatusState } from '../../../../shared/types/session-status'

export type NotificationKind = 'completed' | 'failed' | 'waiting'

/** 应用自己合成的声音（features/notifications/sounds.ts） */
export const BUILTIN_SOUNDS = ['crisp', 'soft', 'dingdong', 'triple', 'drop', 'wood'] as const
export type BuiltinSound = (typeof BUILTIN_SOUNDS)[number]
/** 跟系统通知走：弹通知时响系统的声音 */
export const SYSTEM_SOUND = 'system'
/** 用户导入的音频：文件在 IndexedDB 里，这里只记 id 和名字 */
export interface CustomSound {
  id: string
  name: string
}
export const MAX_CUSTOM_SOUNDS = 10

export interface NotificationPrefs {
  completed: boolean
  failed: boolean
  waiting: boolean
  /** 周额度快恢复、还剩一半以上时提醒一次（docs/magpie-learn.md 第 2 条） */
  quotaReminder: boolean
  /** 只在窗口不在前台时通知 */
  unfocusedOnly: boolean
  /** 提示音总开关 */
  sound: boolean
  /** 每种提醒响哪个：内置声音的名字、SYSTEM_SOUND 或导入的 id */
  sounds: Record<NotificationKind, string>
  /** 应用自己播放的音量，0.1–1 */
  volume: number
  customSounds: CustomSound[]
  /** 手动勿扰到这个时间（毫秒时间戳）；null 表示没有 */
  dndUntil: number | null
  /** 每天定时勿扰，HH:mm；可以跨午夜，起止相同等于关闭 */
  schedule: { enabled: boolean; from: string; to: string }
}

export const DEFAULT_NOTIFICATION_PREFS: NotificationPrefs = {
  completed: true,
  failed: true,
  waiting: true,
  quotaReminder: true,
  unfocusedOnly: true,
  sound: true,
  sounds: { completed: 'crisp', failed: 'dingdong', waiting: 'triple' },
  volume: 0.8,
  customSounds: [],
  dndUntil: null,
  schedule: { enabled: false, from: '22:00', to: '08:00' },
}

const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)$/
const minutesOf = (clock: string): number | null => {
  const m = CLOCK.exec(clock)
  return m ? Number(m[1]) * 60 + Number(m[2]) : null
}

/** 本机保存的偏好可能损坏或来自旧版本：逐项校验，不合法的用默认值 */
export function sanitizeNotificationPrefs(raw: unknown): NotificationPrefs {
  const d = DEFAULT_NOTIFICATION_PREFS
  if (!raw || typeof raw !== 'object') return { ...d, sounds: { ...d.sounds }, schedule: { ...d.schedule } }
  const v = raw as Record<string, unknown>
  const bool = (key: keyof NotificationPrefs, fallback: boolean) =>
    typeof v[key] === 'boolean' ? (v[key] as boolean) : fallback
  const s = v.schedule && typeof v.schedule === 'object' ? (v.schedule as Record<string, unknown>) : {}
  const clock = (value: unknown, fallback: string) =>
    typeof value === 'string' && CLOCK.test(value) ? value : fallback
  const customSounds = (Array.isArray(v.customSounds) ? v.customSounds : [])
    .filter(
      (c): c is CustomSound =>
        !!c && typeof c.id === 'string' && c.id.startsWith('own-') && typeof c.name === 'string' && !!c.name,
    )
    .slice(0, MAX_CUSTOM_SOUNDS)
    .map(c => ({ id: c.id, name: c.name.slice(0, 60) }))
  const picked = v.sounds && typeof v.sounds === 'object' ? (v.sounds as Record<string, unknown>) : {}
  // 选的声音不在了（导入的被删掉）用默认的
  const known = (id: unknown): id is string =>
    id === SYSTEM_SOUND || BUILTIN_SOUNDS.includes(id as BuiltinSound) || customSounds.some(c => c.id === id)
  const soundOf = (kind: NotificationKind) => (known(picked[kind]) ? picked[kind] : d.sounds[kind])
  return {
    completed: bool('completed', d.completed),
    failed: bool('failed', d.failed),
    waiting: bool('waiting', d.waiting),
    quotaReminder: bool('quotaReminder', d.quotaReminder),
    unfocusedOnly: bool('unfocusedOnly', d.unfocusedOnly),
    sound: bool('sound', d.sound),
    sounds: { completed: soundOf('completed'), failed: soundOf('failed'), waiting: soundOf('waiting') },
    volume: typeof v.volume === 'number' && Number.isFinite(v.volume) ? Math.min(1, Math.max(0.1, v.volume)) : d.volume,
    customSounds,
    dndUntil: typeof v.dndUntil === 'number' && Number.isFinite(v.dndUntil) ? v.dndUntil : null,
    schedule: {
      enabled: typeof s.enabled === 'boolean' ? s.enabled : d.schedule.enabled,
      from: clock(s.from, d.schedule.from),
      to: clock(s.to, d.schedule.to),
    },
  }
}

/** 定时勿扰是否覆盖 now（按本地时间）；from > to 表示跨午夜 */
export function inSchedule(schedule: NotificationPrefs['schedule'], now: Date): boolean {
  if (!schedule.enabled) return false
  const from = minutesOf(schedule.from),
    to = minutesOf(schedule.to)
  if (from === null || to === null || from === to) return false
  const m = now.getHours() * 60 + now.getMinutes()
  return from < to ? m >= from && m < to : m >= from || m < to
}

/** 现在是否处于勿扰（手动勿扰没到期，或在定时勿扰时段内） */
export function isQuiet(prefs: NotificationPrefs, now: Date): boolean {
  return (prefs.dndUntil !== null && prefs.dndUntil > now.getTime()) || inSchedule(prefs.schedule, now)
}

/** now 之后最近的一个 hour:00（「直到明早 8:00」） */
export function nextMorning(now: Date, hour = 8): number {
  const d = new Date(now)
  d.setHours(hour, 0, 0, 0)
  if (d.getTime() <= now.getTime()) d.setDate(d.getDate() + 1)
  return d.getTime()
}

export interface NotificationIntent {
  kind: NotificationKind
  sessionId: string
  /** 同一个提醒只发一次 */
  dedupeKey: string
  /** 等你处理：审批标题 / 命令；出错：错误原文 */
  detail: string | null
  /** 完成但计划还有几步没勾（docs/ui/session-stall.md §3）：正文写「停在半截」 */
  planLeft?: number
}

/** 引擎事件 → 要不要考虑提醒；用户主动打断的回合不提醒 */
export function notificationFor(event: HostEvent): NotificationIntent | null {
  if (event.kind !== 'session') return null
  const e = event.event
  if (e.type === 'turn_completed') {
    // 说完了但派出去的后台子智能体还在跑：还没做完，等它们跑完、引擎接着的那一轮结束再提醒（§7）
    if (e.outcome === 'completed' && !e.background)
      return {
        kind: 'completed',
        sessionId: event.sessionId,
        dedupeKey: `c:${event.sessionId}:${e.turnId}`,
        detail: null,
        ...(e.planLeft?.left ? { planLeft: e.planLeft.left } : {}),
      }
    if (e.outcome === 'failed')
      return {
        kind: 'failed',
        sessionId: event.sessionId,
        dedupeKey: `f:${event.sessionId}:${e.turnId}`,
        detail: e.error,
      }
    return null
  }
  if (e.type === 'approval_request') {
    const r = e.request
    const detail = r.command?.trim() || r.questions?.[0]?.question?.trim() || r.title
    return {
      kind: 'waiting',
      sessionId: event.sessionId,
      dedupeKey: `w:${event.sessionId}:${r.requestId}`,
      detail: detail || null,
    }
  }
  return null
}

/** 后台都跑完、会话空着，这么久引擎还没自己接着开一轮：补一条完成提醒（§7） */
export const BACKGROUND_SETTLE_MS = 60_000

/**
 * 后台工作的变化：'settled' 后台刚跑完、会话空着，开始等引擎接着干；'busy' 引擎接着干了或又有后台在跑，不用补提醒
 */
export function backgroundChange(
  event: HostEvent,
  idle: (sessionId: string) => boolean,
): { sessionId: string; change: 'settled' | 'busy' } | null {
  if (event.kind !== 'session') return null
  const e = event.event
  if (e.type === 'turn_started') return { sessionId: event.sessionId, change: 'busy' }
  if (e.type !== 'background') return null
  return { sessionId: event.sessionId, change: e.count === 0 && idle(event.sessionId) ? 'settled' : 'busy' }
}

/** 补发的完成提醒 */
export const settledIntent = (sessionId: string, now: number): NotificationIntent => ({
  kind: 'completed',
  sessionId,
  dedupeKey: `b:${sessionId}:${now}`,
  detail: null,
})

export interface DeliveryState {
  /** 已经提醒过的 dedupeKey */
  seen: Set<string>
  /** 最近一次提醒的时间：会话 id → 毫秒 */
  lastBySession: Map<string, number>
  /** 最近 10 秒内的提醒时间 */
  recent: number[]
}

export const createDeliveryState = (): DeliveryState => ({ seen: new Set(), lastBySession: new Map(), recent: [] })

export const SESSION_GAP_MS = 3000
export const BURST_WINDOW_MS = 10_000
export const BURST_LIMIT = 4

export type Decision =
  | { show: false; reason: 'disabled' | 'quiet' | 'focused' | 'viewing' | 'duplicate' | 'throttled' }
  | { show: true; summary: boolean }

/** 不弹通知但要响一声：窗口在前台才没弹的（你正看着）。关了开关、勿扰、重复、限流的不响 */
export const chimes = (decision: Decision, prefs: NotificationPrefs): boolean =>
  prefs.sound && !decision.show && (decision.reason === 'focused' || decision.reason === 'viewing')

/**
 * 决定是否弹出。依次检查：开关 → 去重 → 勿扰 → 前台规则 → 同会话 3 秒限流 → 10 秒内超过 4 条合并成一条摘要。
 * 会修改 state（记录已提醒），调用方只在 show 时真正弹出。
 */
export function decide(
  intent: NotificationIntent,
  ctx: { prefs: NotificationPrefs; focused: boolean; viewing: boolean; now: number },
  state: DeliveryState,
): Decision {
  if (!ctx.prefs[intent.kind]) return { show: false, reason: 'disabled' }
  if (state.seen.has(intent.dedupeKey)) return { show: false, reason: 'duplicate' }
  state.seen.add(intent.dedupeKey)
  if (state.seen.size > 500) state.seen.delete(state.seen.values().next().value as string)
  if (isQuiet(ctx.prefs, new Date(ctx.now))) return { show: false, reason: 'quiet' }
  if (ctx.focused && (ctx.prefs.unfocusedOnly || ctx.viewing))
    return { show: false, reason: ctx.prefs.unfocusedOnly ? 'focused' : 'viewing' }
  const last = state.lastBySession.get(intent.sessionId)
  if (last !== undefined && ctx.now - last < SESSION_GAP_MS) return { show: false, reason: 'throttled' }
  state.lastBySession.set(intent.sessionId, ctx.now)
  state.recent = state.recent.filter(t => ctx.now - t < BURST_WINDOW_MS)
  state.recent.push(ctx.now)
  if (state.recent.length > BURST_LIMIT + 1) return { show: false, reason: 'throttled' }
  return { show: true, summary: state.recent.length === BURST_LIMIT + 1 }
}

/**
 * 界面崩溃重新加载期间主进程丢掉了引擎事件，其中的审批请求没提醒过：新页面拿到会话列表后，
 * 对还在等你处理的会话补一条（详情拿不到，用通用文案）。完成 / 出错没有可查的状态，补不了
 */
export function recoveredIntents(sessions: readonly { record: { id: string }; state: string }[]): NotificationIntent[] {
  return sessions
    .filter(s => s.state === 'waiting')
    .map(s => ({ kind: 'waiting', sessionId: s.record.id, dedupeKey: `w:${s.record.id}:recovered`, detail: null }))
}

/**
 * 自动修检查新到了轮数上限的 PR（docs/ui/feature-gaps-batch2.md §4）：主进程只记下 stopped，提醒按这里的规则走。
 * known 是上一次看到的 stopped；还没有（刚打开窗口、重新加载）时只当起点，不补以前停的。找不到在哪个对话里的不提
 */
export function newlyStopped(
  known: ReadonlySet<string> | null,
  state: Pick<SessionStatusState, 'prs' | 'autofix'>,
): { url: string; sessionId: string; number: number; rounds: number }[] {
  const view = state.autofix
  if (!known || !view) return []
  const out: { url: string; sessionId: string; number: number; rounds: number }[] = []
  for (const url of view.stopped) {
    if (known.has(url)) continue
    for (const [sessionId, prs] of Object.entries(state.prs)) {
      const pr = prs.find(p => p.url.toLowerCase() === url)
      if (!pr) continue
      out.push({ url, sessionId, number: pr.number, rounds: view.sent[url]?.length ?? 0 })
      break
    }
  }
  return out
}
