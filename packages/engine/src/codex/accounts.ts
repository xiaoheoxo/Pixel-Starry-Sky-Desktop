// Codex 多账号的目录（docs/ui/engine-accounts.md §2）：每个添加的账号一个 CODEX_HOME，只有登录凭据是它自己的；
// 对话记录、插件、技能、MCP 设置等接回原来的目录（文件夹用目录联接 / 符号链接，文件用硬链接），
// sqlite 用 CODEX_SQLITE_HOME 指回原目录。凭据由 codex login 自己写进去，这里不读不碰。
import { copyFileSync, existsSync, linkSync, mkdirSync, rmSync, statSync, symlinkSync, type BigIntStats } from 'node:fs'
import { join } from 'node:path'
import { linkDir, linkedTo, lstat, removeOwnFiles } from '../accounts-home'
import { logger } from '../log'

const log = logger('engine.codex.accounts')

/** 接回原目录的文件夹 */
export const SHARED_DIRS = [
  'sessions',
  'archived_sessions',
  'skills',
  'rules',
  'memories',
  'prompts',
  'plugins',
  'log',
  'thread-writer-locks',
  'mcp-oauth-locks',
  'db-backups',
] as const

/** 接回原目录的文件；auth.json（凭据）、.credentials.json（MCP 令牌）不在里面 */
export const SHARED_FILES = ['config.toml', 'history.jsonl', 'session_index.jsonl', 'AGENTS.md'] as const

/** 删除账号时清掉的、账号自己的文件：登录凭据 auth.json 和 MCP 令牌 .credentials.json（只删本机文件，不跑 codex logout） */
export const CODEX_OWN_FILES = ['auth.json', '.credentials.json'] as const

export function forgetCodexAccount(dir: string): string[] {
  return removeOwnFiles(dir, CODEX_OWN_FILES)
}

/** 账号目录要用的环境变量：用户自己设了 CODEX_SQLITE_HOME 的照用户的 */
export function accountEnv(realHome: string, dir: string, env: NodeJS.ProcessEnv): Record<string, string> {
  return { CODEX_HOME: dir, CODEX_SQLITE_HOME: env.CODEX_SQLITE_HOME || realHome }
}

const stat = (p: string): BigIntStats | null => {
  try {
    return statSync(p, { bigint: true })
  } catch {
    return null
  }
}
const sameFile = (a: BigIntStats, b: BigIntStats): boolean => a.ino === b.ino && a.dev === b.dev && a.ino !== 0n

/** 硬链接 → 符号链接 → 复制（跨盘时）；复制的按修改时间双向同步 */
function linkFile(real: string, dir: string, name: string, readOnly = false): void {
  const src = join(real, name),
    dst = join(dir, name)
  const s = stat(src),
    d = lstat(dst)
  if (d?.isSymbolicLink()) {
    if (s && linkedTo(dst, src)) return
    rmSync(dst, { force: true })
  } else if (d?.isFile()) {
    if (s && sameFile(s, d)) return
    // 链接断了（Codex 整个重写了这个文件）或者是复制的：账号目录里那份更新就先拷回原目录
    if (!readOnly && (!s || d.mtimeMs > s.mtimeMs)) copyFileSync(dst, src)
    rmSync(dst, { force: true })
  }
  if (!existsSync(src)) return
  try {
    linkSync(src, dst)
    return
  } catch {}
  try {
    symlinkSync(src, dst, 'file')
    return
  } catch {}
  copyFileSync(src, dst)
}

/**
 * 准备账号目录：建目录、接上共享的文件夹和文件。每次启动 Codex 前都调，已经接好的不动。
 * 出错只记日志（例如原目录在只读盘上）：Codex 照样能起，只是那一项不共享。
 * 账号目录本身建不起来时返回 false（调用方下次再试）
 */
export function prepareAccountHome(realHome: string, dir: string): boolean {
  try {
    mkdirSync(dir, { recursive: true })
  } catch (error) {
    log.warn('create account home failed', { error: (error as Error).message })
    return false
  }
  try {
    mkdirSync(realHome, { recursive: true })
  } catch (error) {
    log.warn('create real home failed', { error: (error as Error).message })
  }
  for (const name of SHARED_DIRS)
    try {
      linkDir(realHome, dir, name)
    } catch (error) {
      log.warn('link dir failed', { name, error: (error as Error).message })
    }
  for (const name of SHARED_FILES)
    try {
      linkFile(realHome, dir, name)
    } catch (error) {
      log.warn('link file failed', { name, error: (error as Error).message })
    }
  // Magpie 的 config.toml 用相对路径引用模型表。只同步到账号目录，避免旧副本覆盖 Magpie 刚刷新的目录。
  for (const name of ['magpie-models.json', 'magpie-desktop-models.json']) {
    if (!existsSync(join(realHome, name))) continue
    try {
      linkFile(realHome, dir, name, true)
    } catch (error) {
      log.warn('link model catalog failed', { name, error: (error as Error).message })
    }
  }
  return true
}
