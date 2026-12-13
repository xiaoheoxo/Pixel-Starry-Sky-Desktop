// 工作文件夹还在不在（docs/ui/sidebar-status-icons.md §4）：对所有不同的 cwd 做一次 stat，再按对话归并。
import { stat } from 'node:fs/promises'
import { machineOf } from '../machines/identity'

export interface SessionLite {
  id: string
  cwd: string
  archived: boolean
  /** 开分支的副本合并时已经删掉（branch.copyRemoved）：文件夹本来就没了，不算 */
  copyRemoved?: boolean
  /** 最近更新时间：几个对话在同一个分支上时，自动修检查发给最近的那个 */
  updatedAt?: number
}

/** 软件建的 Git 副本放在 <项目上一层>/.pixelsky/worktrees/ 下（project-tools/copies.ts） */
export function inManagedCopies(path: string): boolean {
  return /[\\/]\.pixelsky[\\/]worktrees[\\/]/i.test(path)
}

/**
 * 文件夹没了是不是软件自己删的：开分支的副本合并时删了，或者是软件建的副本、已经不在副本登记里
 * （流程做完、任务卡合并后删副本成功才注销）。这些对话只能回看，不标「文件夹没了」。
 * registered：这个路径还在副本登记里（还登记着却没了，是被外面删的，照常标）
 */
export function removedByApp(s: SessionLite, registered: (path: string) => boolean): boolean {
  return !!s.copyRemoved || (inManagedCopies(s.cwd) && !registered(s.cwd))
}

/** 只查本机、没归档、有 cwd 的对话 */
export function localSessions(list: readonly SessionLite[]): SessionLite[] {
  return list.filter(s => !s.archived && s.cwd && machineOf(s.id) === 'local')
}

/** 文件夹在不在：确定不存在（ENOENT / ENOTDIR）才算没了；权限等其它错误当作还在，避免误报 */
export async function folderExists(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory()
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    return !(code === 'ENOENT' || code === 'ENOTDIR')
  }
}

/** 找出文件夹没了的对话 */
export async function findMissingFolders(
  sessions: readonly SessionLite[],
  exists: (path: string) => Promise<boolean> = folderExists,
): Promise<Record<string, true>> {
  const cwds = [...new Set(sessions.map(s => s.cwd))]
  const present = new Map<string, boolean>()
  await Promise.all(cwds.map(async cwd => present.set(cwd, await exists(cwd).catch(() => true))))
  const missing: Record<string, true> = {}
  for (const s of sessions) if (present.get(s.cwd) === false) missing[s.id] = true
  return missing
}
