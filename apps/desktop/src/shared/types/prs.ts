// PR 工作区第一期（docs/ui/feature-gaps-batch2.md §5）：右栏「PR」页按项目的 origin 列仓库里开着的 PR，
// 展开看检查和 GitHub Actions 失败的步骤，检出为 Git 副本开会话、合并、在 GitHub 打开。
// gh 在本机跑（只要 owner/repo）；读 origin、检出按项目所在的机器（SSH 项目在远端建副本）。
import type { PrMergeMethod, SessionPr } from './session-status'

/** 一次最多列这么多个（gh pr list --limit） */
export const PR_LIST_LIMIT = 50

/** 顶部筛选：我建的（--author @me）、等我审的（review-requested:@me）、全部 */
export type PrListFilter = 'mine' | 'review' | 'all'

/** 列表里的一个 PR：SessionPr 加上作者、更新时间、审查结论、是不是从 fork 来的 */
export interface PrListItem extends SessionPr {
  /** 作者的 GitHub 用户名；读不到为空 */
  author: string
  /** ISO 时间 */
  updatedAt: string | null
  /** 审查结论：通过、要求修改、等人审；没开审查要求时为 null */
  reviewDecision: 'approved' | 'changes' | 'required' | null
  /** head 分支在别的仓库（fork）：检出到 pr-<号> 分支，推不回去 */
  fork: boolean
}

/**
 * 列表的结果。不是 ok 时界面显示原因：
 * no-origin 项目没有 origin（或不是 Git 仓库）、not-github origin 不是 GitHub、gh-missing 没装 gh、signed-out gh 没登录、error 其它（message 是原话）
 */
export interface PrListResult {
  status: 'ok' | 'no-origin' | 'not-github' | 'gh-missing' | 'signed-out' | 'error'
  /** owner/repo：origin 是 GitHub 时有 */
  repo: string | null
  prs: PrListItem[]
  message?: string
}

export type PrRunState = 'fail' | 'pending' | 'pass' | 'skipped'

/** GitHub Actions 一个 job 里的一步 */
export interface PrRunStep {
  number: number
  name: string
  state: PrRunState
  /** 这一步日志的网页地址（job 页 #step:<号>:1） */
  url: string
}

/** 一个检查对应的 GitHub Actions job 和它的步骤 */
export interface PrRunJob {
  name: string
  state: PrRunState
  url: string
  steps: PrRunStep[]
}

/** 检出为副本开会话要的 PR 信息 */
export interface PrCheckoutInput {
  number: number
  title: string
  url: string
  /** head 分支名（同仓库的 PR 检出到同名分支；fork 的不用它） */
  head: string
  fork: boolean
}

/** 检出的结果：existing 为 true 是这个分支上已经有的会话（只打开，不预填输入框） */
export interface PrCheckoutResult {
  sessionId: string
  /** 副本 id；分支就在项目主目录上时为 null */
  copyId: string | null
  existing: boolean
  /** 本地已有的分支对不上 PR 最新的提交（没拉下来、本地有 PR 里没有的提交、PR 被强推过），副本用的是本地分支 */
  mismatch?: boolean
}

/** fork 来的 PR 检出到的本地分支 */
export const forkPrBranch = (number: number): string => `pr-${number}`

/** 检出后预填在新会话输入框里的话（不自动发）：给 AI 看的，不走界面词典（和 prChecksRequest 一样） */
export function prCheckoutPrompt(pr: Pick<SessionPr, 'number' | 'title' | 'url'>): string {
  return `这是 PR #${pr.number}：${pr.title}（${pr.url}）。先看改动，等我说要做什么。`
}

export interface PrsBridge {
  /** 当前项目 origin 仓库里开着的 PR（最多 50 个） */
  list(projectId: string, filter: PrListFilter): Promise<PrListResult>
  /** 检查（GitHub Actions 的运行 / job 地址）对应的 job 和步骤 */
  runSteps(checkUrl: string): Promise<PrRunJob[]>
  /** 检出为副本并在副本里开会话；分支上已经有会话时返回那个会话 */
  checkout(projectId: string, pr: PrCheckoutInput): Promise<PrCheckoutResult>
  /** 合并列表里的这个 PR（gh pr merge）；合并方式用 sessionStatus.mergeOptions 问 */
  merge(url: string, method: PrMergeMethod, deleteBranch: boolean): Promise<void>
}
