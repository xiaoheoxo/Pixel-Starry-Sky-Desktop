// 代码页打开本机的项目外文件（docs/ui/scratch-files.md §0）：打开的是原文件，路径走「::0/完整路径」。
// 文件栏标题的按钮、命令面板「打开文件…」、拖到编辑器区共用；远端项目的「::0/」走那台机器，本机文件读不到，先不支持。
import { tr } from '@/i18n/core'
import { isDemo } from '@/data'
import { openFile } from '@/features/files/store'
import { isRemoteRef } from '@/features/files/reveal'
import type { WorkspaceRef } from '../../../../../../shared/types/workspace'

/** 现在能不能打开本机文件；不能时是原因 */
export function outsideBlocked(ref: WorkspaceRef | null): string | null {
  if (!ref) return tr('coding.files.noProject')
  if (isDemo) return tr('coding.files.openDemo')
  if (isRemoteRef(ref)) return tr('coding.files.openRemote')
  return null
}

/** 一个一个打开（最后一个停在前面）；返回打不开的原因 */
export async function openOutsideFiles(ref: WorkspaceRef, paths: string[]): Promise<string | null> {
  const blocked = outsideBlocked(ref)
  if (blocked) return blocked
  for (const path of paths) if (!(await openFile(ref, path).catch(() => null))) return tr('coding.files.openFailed')
  return null
}

/** 系统对话框选文件再打开；取消时 null */
export async function pickOutsideFiles(ref: WorkspaceRef | null): Promise<string | null> {
  const blocked = outsideBlocked(ref)
  if (blocked || !ref) return blocked
  const paths = await window.pixelsky!.editor.pickOutside()
  return paths?.length ? openOutsideFiles(ref, paths) : null
}
