// 带着查询和选项打开全局搜索（docs/ui/feature-gaps-batch2.md §3「查引用」）：编辑器里的 CodeMirror 命令不在 React 里，
// 用窗口事件告诉 SearchProvider；结果就是手动搜索的「项目文件」列表
import type { WorkspaceRef } from '../../../../shared/types/workspace'
import type { SearchOptions } from './replaceModel'

export interface SearchRequest {
  text: string
  /** 现在只有「项目文件」 */
  scope: 'files'
  /** 内容搜索的开关（区分大小写、整词、正则） */
  options: SearchOptions
  /** 在哪个工作区里搜（编辑器标签所属的项目 / 会话）；不写时和手动打开一样用当前窗格的 */
  ref?: WorkspaceRef | null
}

export const OPEN_SEARCH_WITH_EVENT = 'pixelsky:open-search-with'

export function openSearchWith(request: SearchRequest): void {
  window.dispatchEvent(new CustomEvent<SearchRequest>(OPEN_SEARCH_WITH_EVENT, { detail: request }))
}
