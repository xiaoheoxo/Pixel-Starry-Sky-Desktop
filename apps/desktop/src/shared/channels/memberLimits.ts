// 成员的花费守则（docs/ui/member-page.md §2.3）：清洗、按天分、能不能管、到没到。主进程派活和界面共用
import { ENGINES, type EngineId } from '@pixelsky/protocol'
import type { AgentConfig, AgentLimits } from '../types/channels'

/** 每天上限的几个常用档（美元）；也能自己填 */
export const DAILY_CHOICES = [2, 5, 10, 20] as const
export const DAILY_MAX = 10_000
/** 花到上限的这个比例时提醒一次 */
export const WARN_RATIO = 0.8

/** 整理界面传来的守则：只留认识的；什么都没设是 undefined（不限） */
export function cleanMemberLimits(raw: unknown): AgentLimits | undefined {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const out: AgentLimits = {}
  const daily = r.dailyUsd
  if (typeof daily === 'number' && Number.isFinite(daily) && daily > 0)
    out.dailyUsd = Math.min(Math.round(daily * 100) / 100, DAILY_MAX) || 0.01
  if (r.warnAt80 === false) out.warnAt80 = false
  return Object.keys(out).length ? out : undefined
}

/** 本机日期 YYYY-MM-DD（每天上限按本机时间 0:00 分天） */
export function dayKey(ms: number): string {
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/**
 * 守则管不了这个成员的原因：remote 不在本机（成员用量只读本机的用量记录）；
 * noCost 引擎不报花费（Codex、Antigravity 等），走像素星空平台线路的照常算（平台按实扣）
 */
export function limitBlock(machineId: string, engine: EngineId, platform: boolean): LimitBlock {
  if (machineId !== 'local') return 'remote'
  if (!ENGINES[engine]?.caps.costUsd && !platform) return 'noCost'
  return null
}
export type LimitBlock = 'remote' | 'noCost' | null

/** 今天的花费和上限：hit 到了上限（今天放开过的不算）、warn 到了 80%；没设上限或管不了是 null */
export function dailyState(
  m: Pick<AgentConfig, 'machineId' | 'engine' | 'settings' | 'limits' | 'capLiftedOn'>,
  spentToday: number,
  now: number,
): { cap: number; spent: number; hit: boolean; warn: boolean; lifted: boolean } | null {
  const cap = m.limits?.dailyUsd
  if (!cap || limitBlock(m.machineId, m.engine, !!m.settings.platform)) return null
  const lifted = m.capLiftedOn === dayKey(now)
  const hit = !lifted && spentToday >= cap
  return { cap, spent: spentToday, hit, warn: !lifted && !hit && spentToday >= cap * WARN_RATIO, lifted }
}
