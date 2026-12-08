// 从 CC Switch 导入接口（docs/magpie-learn.md 第 3 条）：只读它的 ~/.cc-switch/cc-switch.db（旧版是 config.json），不改它。
// Claude 的配置是 Claude Code 的环境变量，Codex 是 auth + config.toml 文本，Gemini 是 Gemini CLI 的环境变量。
// 没有接口地址的（用官方登录）不列；Key 只在主进程里，给界面的只有末 4 位
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { parse as parseToml } from 'smol-toml'
import type { CcSwitchScan, ProviderAuth, ProviderProtocol } from '../../../shared/types/providers'
import { normalizeBaseUrl, type ProviderStore } from './store'

export interface CcSwitchEntry {
  /** `${应用}:${CC Switch 里的 id}`，导入时按它挑 */
  ref: string
  app: 'claude' | 'codex' | 'gemini'
  name: string
  protocol: ProviderProtocol
  baseUrl: string
  auth: ProviderAuth
  apiKey: string | null
  models: string[]
  /** Claude 的后台小模型（ANTHROPIC_DEFAULT_HAIKU_MODEL / ANTHROPIC_SMALL_FAST_MODEL） */
  smallModel: string | null
}

const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')
const json = (v: unknown): unknown => {
  if (typeof v !== 'string') return v
  try {
    return JSON.parse(v) as unknown
  } catch {
    return null
  }
}
const unique = (list: string[]): string[] => [...new Set(list.filter(Boolean))]

/** 一条 CC Switch 的配置 → 一个接口；认不出、没有地址的返回 null */
export function parseCcSwitchEntry(
  app: string,
  id: string,
  name: string,
  settingsRaw: unknown,
  metaRaw: unknown,
): CcSwitchEntry | null {
  const settings = obj(json(settingsRaw))
  const meta = obj(json(metaRaw))
  const base = { ref: `${app}:${id}`, name: name.trim() || id }
  if (app === 'claude') {
    const env = obj(settings.env)
    const baseUrl = str(env.ANTHROPIC_BASE_URL)
    if (!baseUrl) return null
    const format = str(meta.apiFormat)
    const protocol: ProviderProtocol =
      format === 'openai_chat' ? 'chat' : format === 'openai_responses' ? 'responses' : 'anthropic'
    const token = str(env.ANTHROPIC_AUTH_TOKEN)
    const key = str(env.ANTHROPIC_API_KEY)
    const small = str(env.ANTHROPIC_DEFAULT_HAIKU_MODEL) || str(env.ANTHROPIC_SMALL_FAST_MODEL)
    return {
      ...base,
      app,
      protocol,
      baseUrl,
      // 两个都填时取 Token；认证方式跟着取的那个值走（Token 走 bearer，API Key 走 x-api-key）
      auth: protocol !== 'anthropic' || token ? 'bearer' : 'x-api-key',
      apiKey: token || key || null,
      models: unique(
        ['ANTHROPIC_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL']
          .map(k => str(env[k]))
          .concat(small),
      ),
      smallModel: protocol === 'anthropic' && small ? small : null,
    }
  }
  if (app === 'codex') {
    let toml: Record<string, unknown>
    try {
      toml = obj(parseToml(str(settings.config)))
    } catch {
      return null
    }
    const active = obj(obj(toml.model_providers)[str(toml.model_provider)])
    const baseUrl = str(active.base_url) || str(toml.base_url)
    if (!baseUrl) return null
    const wire = str(active.wire_api).toLowerCase()
    if (wire && wire !== 'responses' && wire !== 'chat') return null
    return {
      ...base,
      app,
      protocol: wire === 'chat' ? 'chat' : 'responses',
      baseUrl,
      auth: 'bearer',
      apiKey: str(obj(settings.auth).OPENAI_API_KEY) || null,
      models: unique([str(toml.model)]),
      smallModel: null,
    }
  }
  if (app === 'gemini') {
    const env = obj(settings.env)
    const baseUrl = str(env.GOOGLE_GEMINI_BASE_URL)
    if (!baseUrl) return null
    return {
      ...base,
      app,
      protocol: 'gemini',
      baseUrl,
      auth: 'x-api-key',
      apiKey: str(env.GEMINI_API_KEY) || null,
      models: unique([str(env.GEMINI_MODEL)]),
      smallModel: null,
    }
  }
  return null
}

/** 旧版（SQLite 之前）的 config.json：{ claude: { providers: { id: { name, settingsConfig } } }, codex: …, gemini: … } */
function fromLegacy(file: string): CcSwitchEntry[] {
  const data = obj(json(readFileSync(file, 'utf8')))
  return ['claude', 'codex', 'gemini'].flatMap(app =>
    Object.entries(obj(obj(data[app]).providers)).flatMap(([id, raw]) => {
      const p = obj(raw)
      const entry = parseCcSwitchEntry(app, id, str(p.name), p.settingsConfig, p.meta)
      return entry ? [entry] : []
    }),
  )
}

function fromDatabase(file: string): CcSwitchEntry[] {
  const db = new DatabaseSync(file, { readOnly: true, allowExtension: false })
  try {
    const rows = db
      .prepare(
        "SELECT id, app_type, name, settings_config, meta FROM providers WHERE app_type IN ('claude','codex','gemini') ORDER BY app_type, sort_index, created_at",
      )
      .all() as Record<string, unknown>[]
    return rows.flatMap(r => {
      const entry = parseCcSwitchEntry(str(r.app_type), str(r.id), str(r.name), r.settings_config, r.meta)
      return entry ? [entry] : []
    })
  } finally {
    db.close()
  }
}

/** 本机的 CC Switch 接口；没装（找不到数据文件）返回 null，读坏了抛错 */
export function readCcSwitch(home: string): CcSwitchEntry[] | null {
  const dir = join(home, '.cc-switch')
  const db = join(dir, 'cc-switch.db')
  if (existsSync(db)) return fromDatabase(db)
  const legacy = join(dir, 'config.json')
  if (existsSync(legacy)) return fromLegacy(legacy)
  return null
}

/** 已经有同协议、同地址的接口 */
function existsIn(store: ProviderStore, e: CcSwitchEntry, baseUrl: string): boolean {
  return store.state().providers.some(p => p.protocol === e.protocol && p.baseUrl === baseUrl)
}

/** 一条能不能导入：地址按像素星空的规则整理，不合规给原因 */
function checkEntry(
  store: ProviderStore,
  e: CcSwitchEntry,
): { baseUrl: string; exists: boolean; problem: string | null } {
  try {
    const baseUrl = normalizeBaseUrl(e.baseUrl, e.protocol)
    return { baseUrl, exists: existsIn(store, e, baseUrl), problem: null }
  } catch (err) {
    return { baseUrl: e.baseUrl, exists: false, problem: (err as Error).message }
  }
}

export function scanCcSwitch(store: ProviderStore, home = homedir()): CcSwitchScan {
  const entries = readCcSwitch(home)
  if (!entries) return { found: false, items: [] }
  return {
    found: true,
    items: entries.map(e => {
      const { baseUrl, exists, problem } = checkEntry(store, e)
      return {
        ref: e.ref,
        app: e.app,
        name: e.name,
        protocol: e.protocol,
        baseUrl,
        keyHint: e.apiKey ? e.apiKey.slice(-4) : null,
        models: e.models,
        exists,
        problem,
      }
    }),
  }
}

/** 导入选中的：每次重新读 CC Switch（Key 不经过界面），已有的、导入不了的跳过；返回导入了几个 */
export function importCcSwitch(store: ProviderStore, refs: readonly string[], home = homedir()): number {
  const wanted = new Set(refs)
  let count = 0
  for (const e of readCcSwitch(home) ?? []) {
    if (!wanted.has(e.ref)) continue
    const { baseUrl, exists, problem } = checkEntry(store, e)
    if (exists || problem) continue
    // 一个存不下（名字、模型名不合规）不连累其它的
    try {
      store.save({
        name: e.name.slice(0, 60),
        template: 'custom',
        protocol: e.protocol,
        baseUrl,
        auth: e.auth,
        models: e.models.map(id => ({ id })),
        smallModel: e.smallModel,
        ...(e.apiKey ? { apiKey: e.apiKey } : {}),
      })
      count++
    } catch {
      continue
    }
  }
  return count
}
