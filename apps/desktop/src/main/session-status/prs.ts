// PR 工作区第一期（docs/ui/feature-gaps-batch2.md §5）：右栏「PR」页的列表、CI 步骤、合并。gh 在本机跑（gh.ts），只要 owner/repo；
// 项目的 origin 按项目所在的机器读（操作表里的 prs:origin，SSH 项目读远端的 git）。检出为副本开会话是操作表里的 prs:checkout，不在这里
import type { AppContext } from '../app/context'
import * as ipc from '../ipc/guard'
import type { GhRunner } from './gh'
import { mergePr } from './merge'
import { isPrFilter, listPrs, runSteps } from './prList'

/** 记住最近列出来的 PR 地址：合并只认列表里出现过的 */
const LISTED_MAX = 500

export function registerPrWorkspace(
  ctx: AppContext,
  deps: {
    gh: GhRunner
    /** 合并比查询慢，用超时更长的那个 */
    mergeGh: GhRunner
    /** 合并成了（或者报错但可能已经合了）：让关联这个 PR 的对话重查 */
    merged(url: string): void
  },
): void {
  const listed = new Set<string>()
  const remember = (urls: string[]): void => {
    for (const url of urls) {
      listed.delete(url.toLowerCase())
      listed.add(url.toLowerCase())
    }
    for (const old of listed) {
      if (listed.size <= LISTED_MAX) break
      listed.delete(old)
    }
  }
  const origin = async (projectId: string): Promise<string | null> => {
    const op = ctx.toolOps.get('prs:origin')
    if (!op) throw new Error('项目工具还没有就绪')
    const args = [projectId]
    const result = await (ctx.machines ? ctx.machines.invoke('prs:origin', args, () => op(args)) : op(args))
    return typeof result === 'string' && result ? result : null
  }
  ipc.handle('prs:list', async (_e, projectId: unknown, filter: unknown) => {
    if (typeof projectId !== 'string' || !projectId || projectId.length > 300 || !isPrFilter(filter))
      throw new Error('参数错误')
    const result = await listPrs(deps.gh, await origin(projectId), filter)
    remember(result.prs.map(pr => pr.url))
    return result
  })
  ipc.handle('prs:runSteps', (_e, url: unknown) => runSteps(deps.gh, url))
  ipc.handle('prs:merge', async (_e, url: unknown, method: unknown, del: unknown) => {
    if (typeof url !== 'string' || !listed.has(url.toLowerCase())) throw new Error('列表里没有这个 PR，刷新后再试')
    try {
      await mergePr(deps.mergeGh, url, method, del)
    } finally {
      deps.merged(url)
    }
  })
}
