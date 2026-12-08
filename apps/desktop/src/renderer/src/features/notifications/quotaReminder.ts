// 额度快恢复、还剩很多时提醒一次（docs/magpie-learn.md 第 2 条）：只看周额度，5 小时窗口一天几次，提醒会太吵。
// 用主进程缓存的快照（quota:get，不发请求）；上次读到的数在这个窗口里才算数，文案写「上次读到」
import type { AccountQuota, EngineQuotaProvider } from '@pixelsky/protocol'

/** 恢复前多久提醒 */
export const REMIND_BEFORE_MS = 24 * 60 * 60_000
/** 用了不超过这么多才提醒（%） */
export const REMIND_MAX_USED = 50
/** 周额度：窗口至少 7 天 */
const WEEK_MINS = 7 * 24 * 60
/** 多久查一次缓存 */
export const CHECK_EVERY_MS = 60 * 60_000
const SENT_KEY = 'pixelsky.quotaReminder.sent'
const MAX_SENT = 20

export interface QuotaReminder {
  /** 同一个账号的同一个窗口只提醒一次 */
  key: string
  provider: EngineQuotaProvider
  resetsAt: number
  /** 还剩多少（%），按上次读到的算 */
  left: number
}

export function quotaReminderFor(q: AccountQuota, now: number): QuotaReminder | null {
  if (q.provider === 'platform' || q.status === 'error' || q.blocked) return null
  for (const w of q.windows) {
    if (!w.durationMins || w.durationMins < WEEK_MINS || w.resetsAt === null || w.rejected) continue
    const until = w.resetsAt - now
    if (until <= 0 || until > REMIND_BEFORE_MS || w.usedPercent > REMIND_MAX_USED) continue
    // 上一个窗口读到的数不算：恢复过一次，已经是新的一周了
    const seen = q.windowObservedAt?.[w.id] ?? q.observedAt
    if (seen === null || seen < w.resetsAt - w.durationMins * 60_000) continue
    return {
      key: `${q.provider}|${(q.account ?? '').toLowerCase()}|${w.resetsAt}`,
      provider: q.provider,
      resetsAt: w.resetsAt,
      left: Math.round(100 - w.usedPercent),
    }
  }
  return null
}

/** 已经提醒过的（本机记住，重启不重复） */
export function sentReminders(storage: Pick<Storage, 'getItem'> = localStorage): string[] {
  try {
    const raw: unknown = JSON.parse(storage.getItem(SENT_KEY) ?? '[]')
    return Array.isArray(raw) ? raw.filter((k): k is string => typeof k === 'string') : []
  } catch {
    return []
  }
}

export function markReminderSent(key: string, storage: Pick<Storage, 'getItem' | 'setItem'> = localStorage): void {
  const keys = [...sentReminders(storage).filter(k => k !== key), key].slice(-MAX_SENT)
  try {
    storage.setItem(SENT_KEY, JSON.stringify(keys))
  } catch {
    // 存不下就算了：最多重启后再提醒一次
  }
}
