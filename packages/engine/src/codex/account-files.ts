import { randomUUID } from 'node:crypto'
import { lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { object, string } from './process'

/** 只处理用户通过系统对话框选中的文件，登录数据只在本机主进程中流转。 */
export function readAccountFile(path: string): unknown[] {
  const stat = lstatSync(path)
  if (!stat.isFile() || stat.size > 16 * 1024 * 1024) throw new Error('请选择小于 16 MB 的账号 JSON 文件')
  const data: unknown = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''))
  if (Array.isArray(data)) return data
  const rows = object(data).accounts
  return Array.isArray(rows) ? rows : [data]
}

/** Codex auth.json、CLIProxyAPI 和 Sub2API 的 ChatGPT OAuth 记录。只保留 Codex 认可的字段。 */
export function codexLoginFile(value: unknown) {
  const row = object(value)
  if (
    (row.platform && row.platform !== 'openai') ||
    (row.type && !['codex', 'oauth'].includes(string(row.type))) ||
    (row.auth_mode && row.auth_mode !== 'chatgpt')
  )
    return null
  const src = object(row.tokens ?? row.credentials ?? row)
  const tokens = {
    id_token: string(src.id_token).trim(),
    access_token: string(src.access_token).trim(),
    refresh_token: string(src.refresh_token).trim(),
    account_id: string(src.account_id ?? src.chatgpt_account_id).trim(),
  }
  if (!tokens.id_token || !tokens.access_token || !tokens.refresh_token || !tokens.account_id) return null
  const time = Date.parse(string(row.last_refresh))
  return {
    auth_mode: 'chatgpt',
    OPENAI_API_KEY: null,
    tokens,
    last_refresh: new Date(Number.isFinite(time) ? time : Date.now()).toISOString(),
  }
}

export function exportEntry(dir: string, email: string | null, label: string | null) {
  const rows = readAccountFile(join(dir, 'auth.json'))
  const login = rows.length === 1 && codexLoginFile(rows[0])
  if (!login) throw new Error('该账号没有可导出的 ChatGPT 文件登录')
  const { account_id, ...tokens } = login.tokens
  return {
    name: label || email || 'ChatGPT',
    platform: 'openai',
    type: 'oauth',
    concurrency: 10,
    priority: 1,
    rate_multiplier: 1,
    auto_pause_on_expired: true,
    credentials: { ...tokens, chatgpt_account_id: account_id, email },
    last_refresh: login.last_refresh,
  }
}

export function writeAccountExport(path: string, rows: ReturnType<typeof exportEntry>[]): void {
  if (!rows.length || !/\.json$/i.test(path) || basename(path).toLowerCase() === 'auth.json')
    throw new Error('请选择独立的账号导出 JSON 文件')
  const temporary = join(dirname(path), '.pixelsky-' + randomUUID() + '.tmp')
  try {
    const data = {
      type: 'sub2api-data',
      version: 1,
      exported_at: new Date().toISOString(),
      proxies: [],
      accounts: rows,
    }
    writeFileSync(temporary, JSON.stringify(data, null, 2), { flag: 'wx', mode: 0o600 })
    renameSync(temporary, path)
  } finally {
    rmSync(temporary, { force: true })
  }
}
