import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { QUOTA_WINDOW_MINS, quotaWindowId, type QuotaWindow } from '@pixelsky/protocol'

interface MagpieAccount {
  email: string
  plan: string | null
  windows: unknown
  readAt: unknown
  error: unknown
}

async function readAccounts(): Promise<MagpieAccount[] | null> {
  const local = process.env.LOCALAPPDATA
  const installed = local && join(local, 'Programs', 'magpie', 'magpie.com')
  const executable =
    process.platform === 'win32' ? (installed && existsSync(installed) ? installed : 'magpie.com') : 'magpie'
  try {
    const { stdout } = await promisify(execFile)(executable, ['accounts', 'codex', '--json'], {
      windowsHide: true,
      timeout: 15000,
    })
    const rows: unknown = JSON.parse(stdout)
    if (!Array.isArray(rows)) return null
    const accounts: MagpieAccount[] = []
    for (const row of rows) {
      if (row?.agent !== 'codex' || typeof row.user !== 'string') continue
      // Magpie 在邮箱后附加「 · 套餐」。
      const email = row.user.split('·', 1)[0].trim().toLowerCase()
      if (!/^[^\s@]+@[^\s@]+$/.test(email)) continue
      const plan = typeof row.plan === 'string' ? row.plan.trim().toLowerCase() || null : null
      accounts.push({ email, plan, windows: row.windows, readAt: row.readAt, error: row.error })
    }
    return rows.length && !accounts.length ? null : accounts
  } catch {
    return null
  }
}

// 账号选择和额度弹窗可以同时打开。只合并进行中的命令，刷新时重新向 Magpie 取数。
let pending: Promise<MagpieAccount[] | null> | null = null
function accounts() {
  pending ??= readAccounts().finally(() => {
    pending = null
  })
  return pending
}

export async function magpieAccounts(): Promise<string[] | null> {
  const rows = await accounts()
  return rows && [...new Set(rows.map(row => row.email))]
}

function windowMinutes(name: unknown): number | null {
  if (typeof name !== 'string') return null
  if (/^5\s*(h|hours?|小时)$/i.test(name.trim())) return QUOTA_WINDOW_MINS.fiveHour
  if (/^(7\s*(d|days?|天)|weekly|每周)$/i.test(name.trim())) return QUOTA_WINDOW_MINS.week
  return null
}

/** 只取指定订阅的主窗口。Magpie 当前激活或最近路由到的账号可能属于另一条对话。 */
export async function magpieQuota(email: string, plan: string | null) {
  const key = email.trim().toLowerCase()
  const matches = (await accounts())?.filter(row => row.email === key)
  if (matches?.length !== 1) return null
  const row = matches[0]
  if (row.error || !Array.isArray(row.windows) || typeof row.readAt !== 'string') return null
  if (plan && row.plan && plan.toLowerCase() !== row.plan) return null
  const now = Date.now()
  const observedAt = Date.parse(row.readAt)
  if (!Number.isFinite(observedAt) || observedAt > now || now - observedAt > 60_000) return null
  const windows: QuotaWindow[] = []
  for (const w of row.windows) {
    const durationMins = windowMinutes(w?.name)
    if (!durationMins) continue
    const id = quotaWindowId(durationMins)
    if (windows.some(window => window.id === id)) return null
    if (!Number.isFinite(w.used) || w.used < 0 || w.used > 100) return null
    const resetsAt = w.resetsAt == null ? null : Date.parse(w.resetsAt)
    if (resetsAt !== null && (!Number.isFinite(resetsAt) || resetsAt <= now)) return null
    windows.push({ id, durationMins, usedPercent: w.used, resetsAt })
  }
  return windows.length ? { windows, observedAt, plan: row.plan ?? plan } : null
}
