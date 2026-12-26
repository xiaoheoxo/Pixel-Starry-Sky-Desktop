import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { vi, describe, expect, it } from 'vitest'
import type { EngineHost } from '@pixelsky/engine'
import type { EngineAccount, EngineAccounts } from '@pixelsky/protocol'

vi.mock('node:child_process', () => ({ execFile: vi.fn() }))

import { importMagpieAccounts, magpieAccounts } from './magpie'

function mockMagpie(users: string[], aliases: string[] = []) {
  const folders: string[] = []
  vi.mocked(execFile)
    .mockClear()
    .mockImplementation(((...raw: unknown[]) => {
      const command = raw[1] as string[]
      const done = raw.at(-1) as (...values: unknown[]) => void
      if (command[0] === 'accounts' && command[1] === 'codex' && command[2] === '--json') {
        const rows = users.map((user, index) => ({ agent: 'codex', user, alias: aliases[index] }))
        done(null, { stdout: JSON.stringify(rows), stderr: '' })
        return undefined as never
      }
      const folder = command[command.indexOf('--to') + 1]
      folders.push(folder)
      writeFileSync(`${folder}/magpie-sub2api-codex.json`, '{"type":"sub2api-data"}')
      done(null, { stdout: '', stderr: '' })
      return undefined as never
    }) as unknown as typeof execFile)
  return folders
}

function accountHost(importCodexAccounts: EngineHost['importCodexAccounts']) {
  const accounts: EngineAccount[] = []
  const list: EngineAccounts = {
    accounts,
    engine: 'codex',
    current: 'default',
    auto: { enabled: false, order: 'list', switchBack: false, notice: false },
  }
  return {
    accounts: async () => list,
    importCodexAccounts,
    updateAccount: vi.fn(() => list),
  }
}

describe('Magpie ChatGPT 账号导入', () => {
  it('导出为临时 Sub2API 文件，交给调用方后清理凭据目录', async () => {
    const folders = mockMagpie(['Work@Example.com · Plus'])
    const host = accountHost(async files => {
      expect(files).toHaveLength(1)
      expect(readFileSync(files[0], 'utf8')).toBe('{"type":"sub2api-data"}')
      return { added: ['work'], duplicate: 0, failed: 0 }
    })

    expect(await importMagpieAccounts(['work@example.com'], host)).toEqual({
      added: ['work'],
      duplicate: 0,
      failed: 0,
      renamed: 0,
    })
    expect(folders).toHaveLength(1)
    const [exportFolder] = folders
    expect(existsSync(exportFolder)).toBe(false)
    expect(vi.mocked(execFile).mock.calls[1][1]).toEqual([
      'accounts',
      'export',
      'codex',
      'work@example.com',
      '--format',
      'sub2api',
      '--to',
      exportFolder,
      '--yes',
    ])
  })

  it('批量导入只导出仍在列表里的所选邮箱，合并大小写重复项，统计已消失和未导出的账号', async () => {
    mockMagpie(['Work@example.com · Plus', 'other@example.com', 'skipped@example.com', 'unselected@example.com'])
    const result = await importMagpieAccounts(
      ['work@example.com', 'WORK@example.com', 'other@example.com', 'gone@example.com', 'skipped@example.com'],
      accountHost(async () => ({ added: ['work'], duplicate: 1, failed: 0 })),
    )
    expect(vi.mocked(execFile).mock.calls[1][1]?.slice(3, -5)).toEqual([
      'work@example.com',
      'other@example.com',
      'skipped@example.com',
    ])
    expect(result).toEqual({ added: ['work'], duplicate: 1, failed: 2, renamed: 0 })
  })

  it('超过 100 个邮箱自动分批，单批失败仍清理目录并继续导入', async () => {
    const users = Array.from({ length: 101 }, (_, i) => `user${i}@example.com`)
    const folders = mockMagpie(users)
    const result = await importMagpieAccounts(
      users,
      accountHost(async () => {
        if (folders.length === 1) throw new Error('模拟导入失败')
        return { added: ['last'], duplicate: 0, failed: 0 }
      }),
    )
    expect(folders).toHaveLength(2)
    expect(folders.some(folder => existsSync(folder))).toBe(false)
    expect(result).toEqual({ added: ['last'], duplicate: 0, failed: 100, renamed: 0 })
  })

  it('按邮箱带回 Magpie 名称，只给旧账号补空备注，不重导旧登录或改写已有备注', async () => {
    const emails = ['old@example.com', 'custom@example.com', 'new@example.com', 'plain@example.com']
    mockMagpie([...emails, 'NEW@example.com · Team'], ['旧账号', '远端名称', '', '  ', ' 1.10-1x '])
    const rows = await magpieAccounts()
    expect(rows?.slice(2)).toEqual([
      { email: emails[2], label: '1.10-1x' },
      { email: emails[3], label: null },
    ])
    const row = (id: string, email: string, label: string | null = null): EngineAccount => ({
      id,
      email,
      label,
      plan: null,
      status: 'ok',
      addedAt: 0,
    })
    const host = accountHost(async () => {
      list.accounts.push(row('plain', emails[3]), row('new', emails[2].toUpperCase()))
      return { added: ['plain', 'new'], duplicate: 0, failed: 0 }
    })
    const list = await host.accounts()
    list.accounts.push(row('old', emails[0]), row('custom', emails[1], '我的备注'))
    const result = await importMagpieAccounts(emails, host, emails.slice(0, 2))
    expect(result).toEqual({ added: ['plain', 'new'], renamed: 1, duplicate: 1, failed: 0 })
    expect(vi.mocked(execFile).mock.calls[2][1]?.slice(3, -5)).toEqual(emails.slice(2))
    expect(host.updateAccount.mock.calls).toEqual([
      ['codex', 'old', { label: '旧账号' }],
      ['codex', 'new', { label: '1.10-1x' }],
    ])
    list.accounts = []
    const stale = await importMagpieAccounts([emails[0]], host, [emails[0]])
    expect(stale.failed).toBe(1)
    expect(vi.mocked(execFile).mock.calls.filter(call => call[1]?.[1] === 'export')).toHaveLength(1)
  })
})
