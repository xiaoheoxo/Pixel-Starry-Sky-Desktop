// Antigravity CLI 账号额度（agy --print /usage --output-format json）：
// Gemini Models 组是主窗口（5 小时 / 每周）；Claude and GPT models 组是同一账号的第二个池，
// 放进分模型额度（docs/ui/antigravity-quota-pools.md）
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { QuotaModelLimit, QuotaWindow } from '@pixelsky/protocol'
import { AGY_THIRD_PARTY_POOL, quotaWindowId } from '@pixelsky/protocol'
import type { Launcher } from '../adapter'
import { removeTree, run } from '../exec'
import { clampPercent, epochMs, quotaNoDataError, type QuotaReading } from '../quota'
import { forgetKeyAuth } from './auth-state'

const FIVE_HOUR = 300
const WEEK = 10_080
const USAGE_TIMEOUT_MS = 30_000

type Shape = Record<string, unknown>
const obj = (v: unknown): Shape => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Shape) : {})
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const finite = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)

function bucketDuration(bucket: Shape): number | null {
  const w = str(bucket.window).trim().toLowerCase()
  const id = str(bucket.id).trim().toLowerCase()
  if (w === '5h' || /^(gemini|3p)-5h$/.test(id)) return FIVE_HOUR
  if (w === 'weekly' || /^(gemini|3p)-weekly$/.test(id)) return WEEK
  return null
}

/** 一个组里的 5 小时 / 每周窗口（已用比例 1 - remaining_fraction，按时长排） */
function groupWindows(group: Shape): Omit<QuotaWindow, 'id'>[] {
  const byDuration = new Map<number, Omit<QuotaWindow, 'id'>>()
  for (const rawBucket of arr(group.buckets)) {
    const b = obj(rawBucket)
    const durationMins = bucketDuration(b)
    const remaining = finite(b.remaining_fraction)
    if (durationMins === null || remaining === null || byDuration.has(durationMins)) continue
    const clampedRemaining = Math.min(1, Math.max(0, remaining))
    const usedPercent = clampPercent(1 - clampedRemaining, 1)
    if (usedPercent === null) continue
    byDuration.set(durationMins, {
      durationMins,
      usedPercent,
      resetsAt: epochMs(b.reset_time),
      ...(clampedRemaining <= 0 ? { rejected: true } : {}),
    })
  }
  return [...byDuration.values()].sort((a, b) => (a.durationMins ?? 0) - (b.durationMins ?? 0))
}

const groupName = (g: Shape): string => str(g.name).trim().toLowerCase()
const hasBucket = (g: Shape, prefix: string): boolean =>
  arr(g.buckets).some(b => str(obj(b).id).toLowerCase().startsWith(prefix))

/**
 * 解析 agy --print /usage --output-format json 的标准输出。
 * "Gemini Models" 组是主窗口（没有它算没拿到数据）；"Claude and GPT models" 组进 extras.models，名字 AGY_THIRD_PARTY_POOL
 */
export function parseAgyUsage(stdout: string, observedAt: number, plan: string | null = null): QuotaReading {
  const text = stdout.trim()
  if (!text) throw quotaNoDataError()
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw quotaNoDataError()
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw quotaNoDataError()

  const r = obj(parsed)
  const status = str(r.status).trim().toUpperCase()
  if (status && status !== 'SUCCESS') {
    const detail = str(r.response).trim() || str(r.error).trim() || `status=${status}`
    throw new Error(detail)
  }

  const groups = arr(obj(obj(r.command).data).groups).map(obj)
  const geminiGroup = groups.find(g => groupName(g) === 'gemini models') ?? groups.find(g => hasBucket(g, 'gemini-'))
  if (!geminiGroup) throw quotaNoDataError()
  const windows: QuotaWindow[] = groupWindows(geminiGroup).map(w => ({ id: quotaWindowId(w.durationMins), ...w }))
  if (!windows.length) throw quotaNoDataError()

  const thirdParty =
    groups.find(g => g !== geminiGroup && groupName(g) === 'claude and gpt models') ??
    groups.find(g => g !== geminiGroup && hasBucket(g, '3p-'))
  const models: QuotaModelLimit[] = thirdParty
    ? groupWindows(thirdParty).map(w => ({ name: AGY_THIRD_PARTY_POOL, ...w }))
    : []

  return {
    kind: 'ok',
    plan,
    account: null,
    windows,
    extras: models.length ? { models } : {},
    blocked: null,
    observedAt,
  }
}

/** 在临时空目录运行一次 agy --print /usage --output-format json */
export async function fetchAgyUsage(
  launcher: Launcher,
  env: NodeJS.ProcessEnv,
  plan: string | null = null,
  signal?: AbortSignal,
): Promise<QuotaReading> {
  if (signal?.aborted) throw new Error('Antigravity unavailable: 应用正在退出')
  const cwd = mkdtempSync(join(tmpdir(), 'pixelsky-agy-'))
  forgetKeyAuth(env)
  try {
    const r = await run(launcher, ['--print', '/usage', '--output-format', 'json'], env, USAGE_TIMEOUT_MS, {
      cwd,
      signal,
    })
    if (signal?.aborted) throw new Error('Antigravity unavailable: 应用正在退出')
    if (!r.started) throw new Error(`引擎不可用: ${r.error ?? 'failed to start'}`)
    if (r.error === '超时') throw new Error('读取额度超时: timed out')
    if (!r.ok) {
      let detail = ''
      try {
        const j = obj(JSON.parse(r.stdout.trim()))
        detail = str(j.response).trim() || str(j.error).trim()
      } catch {
        // stdout 不是 JSON 时用 stderr / stdout 原文
      }
      throw new Error(detail || r.stderr.trim() || r.stdout.trim() || r.error || 'agy exited non-zero')
    }
    return parseAgyUsage(r.stdout, Date.now(), plan)
  } finally {
    try {
      removeTree(cwd)
    } catch {
      // Windows 上目录可能仍被杀毒或句柄短暂占用，留给系统临时目录清理
    }
  }
}
