// 新副本自动准备（docs/orca-learn.md ⑨）：把主目录里没进 Git 的配置（.worktreeinclude 列的；没有这个文件时猜 .env*）
// 带进副本；按锁文件猜建好后要跑的安装命令（命令在界面里开终端跑，这里只猜和记）
import { constants } from 'node:fs'
import { access, copyFile, lstat, mkdir, realpath } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { inside, run } from './common'

export const INCLUDE_FILE = '.worktreeinclude'
// shortcut: 最多带 200 个文件，防止 .worktreeinclude 写成 node_modules 这种大目录；真有人需要更多再放开
const MAX_FILES = 200

const exists = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false,
  )

/** 没有 .worktreeinclude 时：被忽略的文件里叫 .env* 的（`git ls-files --directory` 的输出，目录以 / 结尾） */
export function guessIncluded(ignored: string[]): string[] {
  return ignored.filter(p => !p.endsWith('/') && basename(p).startsWith('.env'))
}

/** 要带进副本的文件（相对仓库根，/ 分隔）；已进 Git 的文件副本里本来就有，不在其中 */
export async function includedFiles(root: string): Promise<string[]> {
  const listed = await exists(join(root, INCLUDE_FILE))
  const out = await run(
    'git',
    [
      '-C',
      root,
      'ls-files',
      '-z',
      '--others',
      '--ignored',
      ...(listed ? ['--exclude-from=' + INCLUDE_FILE] : ['--exclude-standard', '--directory']),
    ],
    undefined,
    30_000,
  )
  const files = out.split('\0').filter(Boolean)
  return (listed ? files.filter(p => !p.endsWith('/')) : guessIncluded(files)).slice(0, MAX_FILES)
}

/** 复制进副本：只复制普通文件，不跟随链接，副本里已有的不覆盖；返回带过去几个 */
export async function copyIncluded(root: string, copy: string, files: string[]): Promise<number> {
  const target = await realpath(copy)
  let count = 0
  for (const rel of files) {
    const from = join(root, rel),
      to = join(target, rel)
    if (!inside(root, from) || !inside(target, to)) continue
    const info = await lstat(from).catch(() => null)
    if (!info?.isFile()) continue
    await mkdir(dirname(to), { recursive: true })
    // 副本里同路径的上级目录是进了 Git 的链接时，真实位置可能在副本外面
    if (!inside(target, await realpath(dirname(to)))) continue
    try {
      await copyFile(from, to, constants.COPYFILE_EXCL)
      count++
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
    }
  }
  return count
}

const LOCKFILES: [string, string][] = [
  ['pnpm-lock.yaml', 'pnpm install'],
  ['bun.lock', 'bun install'],
  ['bun.lockb', 'bun install'],
  ['yarn.lock', 'yarn install'],
  ['package-lock.json', 'npm install'],
  ['uv.lock', 'uv sync'],
  ['poetry.lock', 'poetry install'],
]

/** 按锁文件猜安装命令；猜不出返回空（不跑） */
export async function guessSetup(root: string): Promise<string> {
  for (const [file, command] of LOCKFILES) if (await exists(join(root, file))) return command
  return ''
}
