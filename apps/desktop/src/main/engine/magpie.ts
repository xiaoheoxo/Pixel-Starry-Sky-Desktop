import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { promisify } from 'node:util'
import type { EngineHost } from '@pixelsky/engine'
import type { MagpieAccount } from '../../shared/types/engine'

const EMAIL = /^[^\s@]+@[^\s@]+$/
const EXPORT_BATCH_SIZE = 100

function executable() {
  const local = process.env.LOCALAPPDATA
  const installed = local && join(local, 'Programs', 'magpie', 'magpie.com')
  return process.platform === 'win32' ? (installed && existsSync(installed) ? installed : 'magpie.com') : 'magpie'
}

export async function magpieAccounts(): Promise<MagpieAccount[] | null> {
  try {
    const { stdout } = await promisify(execFile)(executable(), ['accounts', 'codex', '--json'], {
      windowsHide: true,
      timeout: 15000,
    })
    const rows: unknown = JSON.parse(stdout)
    if (!Array.isArray(rows)) return null
    const accounts = new Map<string, MagpieAccount>()
    for (const row of rows) {
      if (row?.agent !== 'codex' || typeof row.user !== 'string') continue
      // Magpie 在邮箱后附加「 · 套餐」。
      const email = row.user.split('·', 1)[0].trim().toLowerCase()
      if (!EMAIL.test(email)) continue
      const alias = typeof row.alias === 'string' ? row.alias.trim() : ''
      const label = alias && alias.toLowerCase() !== email ? alias : null
      if (!accounts.get(email)?.label) accounts.set(email, { email, label })
    }
    return rows.length && !accounts.size ? null : [...accounts.values()]
  } catch {
    return null
  }
}

/** 只导入请求和最新 Magpie 列表的交集。按批导出，避免一次命令带太多邮箱。 */
export async function importMagpieAccounts(
  emails: string[],
  host: Pick<EngineHost, 'accounts' | 'updateAccount' | 'importCodexAccounts'>,
  namesOnly: string[] = [],
) {
  const selected = [...new Set(emails.map(email => email.trim().toLowerCase()))]
  if (!selected.length || selected.some(email => !EMAIL.test(email)))
    throw new Error('请选择有效的 Magpie ChatGPT 账号')
  const known = await magpieAccounts()
  if (!known) throw new Error('无法读取 Magpie 账号')
  const current = new Map(known.map(a => [a.email, a.label]))
  const renameOnly = new Set(namesOnly.map(email => email.trim().toLowerCase()))
  const local = await host.accounts('codex')
  const existing = new Map(local.accounts.map(a => [a.email?.trim().toLowerCase(), a]))
  const result = { added: [] as string[], duplicate: 0, failed: 0, renamed: 0 }
  const available: string[] = []
  for (const email of selected) {
    const label = current.get(email)
    const account = existing.get(email)
    // 点了「补充名称」之后即使账号已移除，也不能退回到导出登录凭据。
    if (label === undefined || (!account && renameOnly.has(email))) result.failed++
    else if (!account) available.push(email)
    else if (label && !account.label) {
      // 旧版导入的账号只补空备注，不重新导出登录，也不覆盖本地改名。
      host.updateAccount('codex', account.id, { label })
      result.renamed++
    } else result.duplicate++
  }
  for (let i = 0; i < available.length; i += EXPORT_BATCH_SIZE) {
    const batch = available.slice(i, i + EXPORT_BATCH_SIZE)
    const { added, duplicate, failed } = await withMagpieCodexExport(batch, files => host.importCodexAccounts(files))
    result.added.push(...added)
    result.duplicate += duplicate
    // Magpie 可能只导出了部分账号，未出现在导入结果里的也要算失败。
    result.failed += Math.max(failed, batch.length - added.length - duplicate)
  }
  // 导出顺序和导入成功的顺序未必相同，以引擎核实的邮箱匹配名称。
  if (result.added.length && available.some(email => current.get(email))) {
    const added = new Set(result.added)
    for (const account of (await host.accounts('codex')).accounts) {
      if (!added.has(account.id) || !account.email) continue
      const label = current.get(account.email.trim().toLowerCase())
      if (label && !account.label) host.updateAccount('codex', account.id, { label })
    }
  }
  return result
}

/** 每批导出的 Sub2API 文件只在主进程中交给引擎，导入后立即清理。 */
async function withMagpieCodexExport(emails: string[], consume: EngineHost['importCodexAccounts']) {
  const folder = await mkdtemp(join(tmpdir(), 'pixelsky-magpie-'))
  try {
    await promisify(execFile)(
      executable(),
      ['accounts', 'export', 'codex', ...emails, '--format', 'sub2api', '--to', folder, '--yes'],
      { windowsHide: true, timeout: 30000 },
    )
    const files = (await readdir(folder, { withFileTypes: true }))
      .filter(entry => entry.isFile() && entry.name.toLowerCase().endsWith('.json'))
      .map(entry => join(folder, entry.name))
    if (files.length) return await consume(files)
  } catch {
    // 命令错误可能带上整批邮箱或凭据，不能原样发到渲染进程。
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
  return { added: [], duplicate: 0, failed: emails.length }
}
