// 一次加了几个项目后的那句提示（docs/ui/multi-root-projects.md §2.2）：纯函数，ProjectImport 和测试共用
import type { AddProjectsResult } from '@pixelsky/protocol'
import { tr } from '@/i18n/core'
import type { ProjectImportCandidate } from '../../../../shared/types/project-import'
import type { ImportCandidate, ImportCandidates } from '../../../../shared/types/workspace'

const folderName = (path: string): string =>
  path
    .replace(/[\\/]+$/, '')
    .split(/[\\/]/)
    .pop() || path

/** 只加了一个新项目时不提示（和原来一样，直接切过去）；其余情况说清楚加了几个、几个本来就在、几个加不上 */
export function addedSummary(result: AddProjectsResult): string | null {
  const { added, existing, failed } = result
  if (added.length <= 1 && !existing.length && !failed.length) return null
  const parts: string[] = []
  if (added.length) parts.push(tr('projectImport.added', { n: added.length }))
  if (existing.length)
    parts.push(
      !added.length && !failed.length && existing.length === 1
        ? tr('projectImport.existingOne', { name: existing[0].name })
        : tr('projectImport.existing', { n: existing.length }),
    )
  if (failed.length) {
    const names = failed.slice(0, 3).map(f => folderName(f.path))
    if (failed.length > 3) names.push('…')
    parts.push(tr('projectImport.failed', { n: failed.length, names: names.join(tr('projectImport.nameSeparator')) }))
  }
  return parts.join(tr('projectImport.separator'))
}

/** 打开导入列表时默认勾上的：像项目、还没加的；all 时不看像不像项目（只列了选中的文件夹本身） */
export const defaultPicked = (
  candidates: readonly { path: string; project: boolean; added: boolean }[],
  all = false,
): string[] => candidates.filter(c => (all || c.project) && !c.added).map(c => c.path)

/** 导入列表的行：子文件夹；没有子文件夹时就是选中的文件夹本身，空文件夹、没有 .git 也能加 */
export const importRows = (data: ImportCandidates): ImportCandidate[] =>
  data.candidates.length ? data.candidates : [data.self]

/** 对话框打开时默认勾选的路径：有子文件夹时勾像项目的子文件夹（若只有所选文件夹本身像项目则勾它），没有子文件夹时勾所选文件夹本身 */
export function defaultImportPicked(data: ImportCandidates): string[] {
  if (!data.candidates.length) return defaultPicked([data.self], true)
  const picked = defaultPicked(data.candidates)
  if (!data.candidates.some(c => c.project) && data.self.project && !data.self.added) return [data.self.path]
  return picked
}

/** 按展示顺序（所选文件夹在前，子文件夹按列表顺序在后）返回要添加的路径 */
export function selectedImportPaths(data: ImportCandidates, picked: ReadonlySet<string>): string[] {
  const candidates = data.candidates.length ? [data.self, ...data.candidates] : [data.self]
  return candidates.filter(c => !c.added && picked.has(c.path)).map(c => c.path)
}

/** 候选路径已在主进程规范化；保留旧项顺序与用户勾选，重复来源合并。 */
export function mergeImportCandidates(
  current: readonly ProjectImportCandidate[],
  incoming: readonly ProjectImportCandidate[],
): ProjectImportCandidate[] {
  const merged = new Map(current.map(c => [c.path, c]))
  for (const candidate of incoming) {
    const old = merged.get(candidate.path)
    merged.set(candidate.path, {
      ...candidate,
      project: candidate.project || old?.project === true,
      sources: [...new Set([...(old?.sources ?? []), ...candidate.sources])],
    })
  }
  return [...merged.values()]
}
