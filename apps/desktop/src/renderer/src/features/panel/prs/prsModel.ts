// 右栏「PR」页的纯逻辑（docs/ui/feature-gaps-batch2.md §5 第一期）：状态 → 提示、哪些 PR 已经有副本里的会话、检查能不能看步骤
import type { TranslationKey } from '@/i18n/core'
import type { WorkspaceChoice } from '../../../../../shared/types/machines'
import {
  forkPrBranch,
  type PrCheckoutInput,
  type PrListFilter,
  type PrListItem,
  type PrListResult,
} from '../../../../../shared/types/prs'

/** 每 5 分钟（页开着、看得见时）重新列一次 */
export const PR_REFRESH_MS = 5 * 60_000

export const PR_FILTERS: readonly { id: PrListFilter; label: TranslationKey; empty: TranslationKey }[] = [
  { id: 'mine', label: 'prs.filterMine', empty: 'prs.emptyMine' },
  { id: 'review', label: 'prs.filterReview', empty: 'prs.emptyReview' },
  { id: 'all', label: 'prs.filterAll', empty: 'prs.emptyAll' },
]

export const isPrFilter = (v: unknown): v is PrListFilter => PR_FILTERS.some(f => f.id === v)

/** 列不出来时的标题和说明；ok、error（另外显示原话）返回 null */
export function blockedView(
  status: PrListResult['status'],
): { title: TranslationKey; hint: TranslationKey; install?: true } | null {
  switch (status) {
    case 'no-origin':
      return { title: 'prs.noOrigin', hint: 'prs.noOriginHint' }
    case 'not-github':
      return { title: 'prs.notGithub', hint: 'prs.notGithubHint' }
    case 'gh-missing':
      return { title: 'prs.ghMissing', hint: 'prs.ghMissingHint', install: true }
    case 'signed-out':
      return { title: 'prs.signedOut', hint: 'prs.signedOutHint' }
    default:
      return null
  }
}

/** 检出到哪个本地分支（和主进程 pr-checkout.ts 一致）：同仓库的用 head，fork 的用 pr-<号> */
export const prBranch = (pr: Pick<PrListItem, 'number' | 'head' | 'fork'>): string =>
  pr.fork ? forkPrBranch(pr.number) : pr.head

export const checkoutInputOf = (pr: PrListItem): PrCheckoutInput => ({
  number: pr.number,
  title: pr.title,
  url: pr.url,
  head: pr.head,
  fork: pr.fork,
})

/** 路径比较：斜杠统一、去掉结尾的斜杠；Windows 路径（盘符开头）不分大小写 */
export function samePath(a: string, b: string): boolean {
  const norm = (p: string): string => {
    const s = p.replaceAll('\\', '/').replace(/\/+$/, '')
    return /^[a-z]:\//i.test(s) ? s.toLowerCase() : s
  }
  return norm(a) === norm(b)
}

export interface SessionLite {
  id: string
  cwd: string
  archived: boolean
  updatedAt: number
}

/**
 * 已经检出过的 PR：副本在这个 PR 的分支上、副本里有没归档的会话 → PR 地址 → 最近的那个会话。
 * 项目主目录正好在这个分支上的不算（主目录的会话多半和这个 PR 无关），点「检出」时主进程会在主目录开新会话
 */
export function existingSessions(
  prs: readonly PrListItem[],
  workspaces: readonly WorkspaceChoice[],
  sessions: readonly SessionLite[],
): Map<string, string> {
  const result = new Map<string, string>()
  for (const pr of prs) {
    const branch = prBranch(pr)
    const copies = workspaces.filter(w => w.copyId && !w.error && w.branch === branch)
    const found = sessions
      .filter(s => !s.archived && copies.some(w => samePath(w.path, s.cwd)))
      .sort((a, b) => b.updatedAt - a.updatedAt)[0]
    if (found) result.set(pr.url, found.id)
  }
  return result
}

const RUN_URL = /^https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/actions\/runs\/\d+/i

/** 这项检查是 GitHub Actions 的运行：能展开看步骤 */
export const hasSteps = (url: string): boolean => RUN_URL.test(url)

/** 审查结论的标签 */
export const REVIEW_LABEL: Record<NonNullable<PrListItem['reviewDecision']>, TranslationKey> = {
  approved: 'prs.reviewApproved',
  changes: 'prs.reviewChanges',
  required: 'prs.reviewRequired',
}
