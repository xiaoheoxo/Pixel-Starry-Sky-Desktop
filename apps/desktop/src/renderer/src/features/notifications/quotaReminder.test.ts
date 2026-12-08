import { describe, expect, it } from 'vitest'
import type { AccountQuota } from '@pixelsky/protocol'
import { markReminderSent, quotaReminderFor, sentReminders } from './quotaReminder'

const HOUR = 3_600_000
const NOW = Date.parse('2026-12-09T10:00:00Z')
const WEEK = 7 * 24 * 60

const quota = (patch: Partial<AccountQuota> = {}, used = 40, resetsIn = 20 * HOUR): AccountQuota => ({
  provider: 'claude',
  status: 'ok',
  plan: 'max',
  account: 'Me@Example.com',
  windows: [
    { id: 'five_hour', durationMins: 300, usedPercent: 5, resetsAt: NOW + HOUR },
    { id: 'seven_day', durationMins: WEEK, usedPercent: used, resetsAt: NOW + resetsIn },
  ],
  extras: {},
  blocked: null,
  observedAt: NOW - 2 * HOUR,
  fetchedAt: NOW - 2 * HOUR,
  source: 'usage',
  refreshable: true,
  error: null,
  ...patch,
})

describe('额度快恢复提醒（docs/magpie-learn.md 第 2 条）', () => {
  it('周额度恢复前 1 天内、用了不超过一半才提醒；5 小时窗口不管', () => {
    expect(quotaReminderFor(quota(), NOW)).toEqual({
      key: `claude|me@example.com|${NOW + 20 * HOUR}`,
      provider: 'claude',
      resetsAt: NOW + 20 * HOUR,
      left: 60,
    })
    expect(quotaReminderFor(quota({}, 51), NOW)).toBeNull()
    expect(quotaReminderFor(quota({}, 40, 30 * HOUR), NOW)).toBeNull()
    expect(quotaReminderFor(quota({}, 40, -HOUR), NOW)).toBeNull()
  })

  it('上一个窗口读到的数、出错和被拒的快照不算', () => {
    const stale = NOW + 20 * HOUR - WEEK * 60_000 - HOUR
    expect(quotaReminderFor(quota({ observedAt: stale }), NOW)).toBeNull()
    expect(quotaReminderFor(quota({ observedAt: stale, windowObservedAt: { seven_day: NOW } }), NOW)).not.toBeNull()
    expect(quotaReminderFor(quota({ status: 'error' }), NOW)).toBeNull()
    expect(quotaReminderFor(quota({ blocked: { kind: 'x', resetsAt: null } }), NOW)).toBeNull()
  })

  it('记住提醒过的，只留最近 20 条，坏数据当没有', () => {
    const data = new Map<string, string>()
    const storage = {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
    }
    for (let i = 0; i < 25; i++) markReminderSent(`k${i}`, storage)
    expect(sentReminders(storage)).toHaveLength(20)
    expect(sentReminders(storage).at(-1)).toBe('k24')
    data.set('pixelsky.quotaReminder.sent', '{bad')
    expect(sentReminders(storage)).toEqual([])
  })
})
