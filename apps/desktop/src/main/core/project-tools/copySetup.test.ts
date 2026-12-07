import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { copyIncluded, guessIncluded, guessSetup, includedFiles } from './copySetup'

let root: string, copy: string
const sh = (args: string[]) => execFileSync('git', args, { cwd: root, windowsHide: true })

beforeEach(async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pixelsky-copysetup-'))
  root = join(dir, 'repo')
  copy = join(dir, 'copy')
  await mkdir(join(root, 'apps', 'web'), { recursive: true })
  await mkdir(join(root, 'node_modules', 'x'), { recursive: true })
  await mkdir(copy)
  sh(['init', '--quiet'])
  await writeFile(join(root, '.gitignore'), '.env*\nnode_modules/\n*.log\n')
  await writeFile(join(root, '.env'), 'A=1')
  await writeFile(join(root, 'apps', 'web', '.env.local'), 'B=2')
  await writeFile(join(root, 'node_modules', 'x', '.env'), 'no')
  await writeFile(join(root, 'debug.log'), 'log')
})
afterEach(() => rm(join(root, '..'), { recursive: true, force: true }))

describe('新副本带上被忽略的文件', () => {
  it('没有 .worktreeinclude：猜 .env*，不进被忽略的目录', async () => {
    expect(guessIncluded(['.env', 'node_modules/', 'a/.env.local', 'x.log'])).toEqual(['.env', 'a/.env.local'])
    expect((await includedFiles(root)).sort()).toEqual(['.env', 'apps/web/.env.local'])
  })
  it('有 .worktreeinclude：按它列的', async () => {
    await writeFile(join(root, '.worktreeinclude'), '*.log\n')
    expect(await includedFiles(root)).toEqual(['debug.log'])
  })
  it('复制普通文件、建上级目录、不覆盖副本里已有的', async () => {
    await mkdir(join(copy, 'apps', 'web'), { recursive: true })
    await writeFile(join(copy, 'apps', 'web', '.env.local'), 'mine')
    expect(await copyIncluded(root, copy, ['.env', 'apps/web/.env.local', 'missing', '../escape'])).toBe(1)
    expect(await readFile(join(copy, '.env'), 'utf8')).toBe('A=1')
    expect(await readFile(join(copy, 'apps', 'web', '.env.local'), 'utf8')).toBe('mine')
  })
  it('按锁文件猜安装命令', async () => {
    expect(await guessSetup(root)).toBe('')
    await writeFile(join(root, 'package-lock.json'), '{}')
    expect(await guessSetup(root)).toBe('npm install')
    await writeFile(join(root, 'pnpm-lock.yaml'), '')
    expect(await guessSetup(root)).toBe('pnpm install')
  })
})
