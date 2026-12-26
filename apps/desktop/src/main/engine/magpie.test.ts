import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { vi, describe, expect, it } from 'vitest'

vi.mock('node:child_process', () => ({ execFile: vi.fn() }))

import { withMagpieCodexExport } from './magpie'

describe('Magpie ChatGPT 账号导入', () => {
  it('导出为临时 Sub2API 文件，交给调用方后清理凭据目录', async () => {
    let exportFolder = ''
    vi.mocked(execFile).mockImplementation(((...raw: unknown[]) => {
      const command = raw[1] as string[]
      const done = raw.at(-1) as (...values: unknown[]) => void
      if (command[0] === 'accounts' && command[1] === 'codex' && command[2] === '--json') {
        done(null, { stdout: JSON.stringify([{ agent: 'codex', user: 'Work@Example.com · Plus' }]), stderr: '' })
        return undefined as never
      }
      exportFolder = command[command.indexOf('--to') + 1]
      writeFileSync(`${exportFolder}/magpie-sub2api-codex.json`, '{"type":"sub2api-data"}')
      done(null, { stdout: '', stderr: '' })
      return undefined as never
    }) as unknown as typeof execFile)

    const result = await withMagpieCodexExport(['work@example.com'], async files => {
      expect(files).toHaveLength(1)
      expect(readFileSync(files[0], 'utf8')).toBe('{"type":"sub2api-data"}')
      return 'imported'
    })

    expect(result).toBe('imported')
    expect(exportFolder).not.toBe('')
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
})
