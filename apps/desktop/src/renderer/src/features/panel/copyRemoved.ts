// 删除副本后的提示：省了多少、分支删没删（docs/orca-learn.md 第四轮 18）
import { tr } from '@/i18n/core'
import { formatBytes } from '@/features/storage/storageView'
import type { CopyRemoved, ProjectCopy } from '../../../../shared/types/project-tools'

/** 旧版远端辅助进程没有返回值时只说删了 */
export function copyRemovedText(result: CopyRemoved | undefined, branch: string): string {
  const head =
    result && result.freedBytes > 0
      ? tr('projectTools.copyRemovedFreed', { size: formatBytes(result.freedBytes) })
      : tr('projectTools.copyRemoved')
  if (result?.branch === 'deleted') return head + tr('projectTools.copyRemovedBranch', { branch })
  if (result?.branch === 'failed') return head + tr('projectTools.copyRemovedBranchKept', { branch })
  return head
}

/** 删除确认框里「一起删掉本地分支」默认勾不勾：副本里提交过、而且都已经合并才勾。
 *  没提交过的不勾：可能是用已有分支建的副本，那个分支是用户原来就有的 */
export function defaultDeleteBranch(copy: Pick<ProjectCopy, 'merged' | 'ahead'>): boolean {
  return !!copy.merged && copy.ahead > 0
}
