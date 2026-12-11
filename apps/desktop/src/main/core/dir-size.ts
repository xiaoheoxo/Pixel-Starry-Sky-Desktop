import { lstat, readdir } from 'node:fs/promises'
import { join } from 'node:path'

/** 一次并发读多少个条目 */
const BATCH = 64

/**
 * 目录（或文件）一共占多少字节。不跟符号链接 / 目录联接（pnpm 的 node_modules 里很多），读不了的条目当 0；
 * skip 返回 true 的路径整个不算。存储页（storage/scan.ts）和删除副本时报省了多少（project-tools/copies.ts）共用。
 */
export async function dirSize(path: string, skip?: (path: string) => boolean): Promise<number> {
  let total = 0
  const pending = [path]
  while (pending.length) {
    const batch = pending.splice(0, BATCH)
    await Promise.all(
      batch.map(async p => {
        if (skip?.(p)) return
        let st
        try {
          st = await lstat(p)
        } catch {
          return
        }
        if (st.isSymbolicLink()) return
        if (!st.isDirectory()) {
          total += st.size
          return
        }
        try {
          for (const name of await readdir(p)) pending.push(join(p, name))
        } catch {
          // 没权限、正在被删：跳过
        }
      }),
    )
  }
  return total
}
