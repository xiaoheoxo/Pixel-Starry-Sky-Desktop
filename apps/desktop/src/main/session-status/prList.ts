// PR 工作区第一期（docs/ui/feature-gaps-batch2.md §5）：右栏「PR」页的列表和 CI 步骤。gh 在本机跑（gh.ts），只要 owner/repo。
// 解析部分是纯函数（gh 的 JSON → 界面要的形状），跑 gh 的两个函数把 GhRunner 当参数传进来，方便测试。
import {
  PR_LIST_LIMIT,
  type PrListFilter,
  type PrListItem,
  type PrListResult,
  type PrRunJob,
  type PrRunState,
  type PrRunStep,
} from '../../shared/types/prs'
import type { GhResult, GhRunner } from './gh'
import { GH_PR_FIELDS, mapGhPr, parseGithubRemote } from './github'
import { ghError } from './merge'

/** 列表比状态图标多要作者、更新时间、审查结论、是不是 fork 来的 */
export const GH_PR_LIST_FIELDS = `${GH_PR_FIELDS},author,updatedAt,reviewDecision,isCrossRepository`

export const isPrFilter = (v: unknown): v is PrListFilter => v === 'mine' || v === 'review' || v === 'all'

/** gh pr list 的参数：只列开着的；「我的」按作者，「等我审」按 review-requested 搜索 */
export function prListArgs(repo: string, filter: PrListFilter): string[] {
  return [
    'pr',
    'list',
    '--repo',
    repo,
    '--state',
    'open',
    '--limit',
    String(PR_LIST_LIMIT),
    ...(filter === 'mine' ? ['--author', '@me'] : filter === 'review' ? ['--search', 'review-requested:@me'] : []),
    '--json',
    GH_PR_LIST_FIELDS,
  ]
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const time = (v: unknown): string | null => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? v : null)

const DECISIONS: Record<string, PrListItem['reviewDecision']> = {
  APPROVED: 'approved',
  CHANGES_REQUESTED: 'changes',
  REVIEW_REQUIRED: 'required',
}

/** gh pr list 的一项 → 列表行；缺编号或地址返回 null */
export function mapPrListItem(raw: unknown, repo: string): PrListItem | null {
  const pr = mapGhPr(raw, repo)
  if (!pr) return null
  const o = raw as Record<string, unknown>
  const author = (o.author && typeof o.author === 'object' ? o.author : {}) as Record<string, unknown>
  return {
    ...pr,
    author: str(author.login),
    updatedAt: time(o.updatedAt),
    reviewDecision: DECISIONS[str(o.reviewDecision).toUpperCase()] ?? null,
    fork: o.isCrossRepository === true,
  }
}

/** gh 没跑成：没装、没登录分出来（界面给怎么装、怎么登录），其余带原话 */
export function ghListFailure(r: GhResult): Pick<PrListResult, 'status' | 'message'> {
  if (r.missing) return { status: 'gh-missing' }
  const text = (r.stderr || r.stdout).trim()
  if (/auth login|not logged in|no oauth token|authentication required/i.test(text)) return { status: 'signed-out' }
  return { status: 'error', message: ghError(r).message }
}

/** gh pr list 的结果 → 列表（按更新时间新的在前） */
export function parsePrList(r: GhResult, repo: string): PrListResult {
  if (r.code !== 0) return { ...ghListFailure(r), repo, prs: [] }
  let list: unknown
  try {
    list = JSON.parse(r.stdout)
  } catch {
    return { status: 'error', repo, prs: [], message: 'gh 返回的不是 JSON' }
  }
  if (!Array.isArray(list)) return { status: 'error', repo, prs: [], message: 'gh 返回的不是列表' }
  const at = (pr: PrListItem): number => (pr.updatedAt ? Date.parse(pr.updatedAt) : 0)
  const prs = list
    .map(x => mapPrListItem(x, repo))
    .filter((x): x is PrListItem => !!x)
    .sort((a, b) => at(b) - at(a) || b.number - a.number)
  return { status: 'ok', repo, prs }
}

/** 按 origin 的地址列 PR：没有 origin、不是 GitHub 不跑 gh */
export async function listPrs(gh: GhRunner, origin: string | null, filter: PrListFilter): Promise<PrListResult> {
  if (!origin) return { status: 'no-origin', repo: null, prs: [] }
  const ref = parseGithubRemote(origin)
  if (!ref) return { status: 'not-github', repo: null, prs: [] }
  const repo = `${ref.owner}/${ref.repo}`
  return parsePrList(await gh(prListArgs(repo, filter)), repo)
}

// ---- GitHub Actions 的步骤 ----

export interface RunRef {
  /** owner/repo */
  repo: string
  run: string
  /** 检查地址里带的 job id；只有运行 id 时为 null（列这次运行的全部 job） */
  job: string | null
}

const RUN_URL =
  /^https:\/\/github\.com\/([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100})\/actions\/runs\/(\d{1,20})(?:\/job\/(\d{1,20}))?(?:[/?#].*)?$/i

/** 检查的详情地址（…/actions/runs/<运行>/job/<job>）→ 仓库、运行、job；不是 GitHub Actions 的返回 null */
export function parseRunUrl(url: string): RunRef | null {
  const m = RUN_URL.exec(url.trim())
  if (!m || m[2] === '.' || m[2] === '..') return null
  return { repo: `${m[1]}/${m[2]}`, run: m[3], job: m[4] ?? null }
}

export const runViewArgs = (ref: RunRef): string[] => ['run', 'view', ref.run, '--repo', ref.repo, '--json', 'jobs']

const FAILED = new Set(['failure', 'cancelled', 'timed_out', 'startup_failure', 'action_required', 'error'])

/** job / step 的 status + conclusion → 状态：没跑完算进行中；跳过、中立算跳过 */
export function runState(status: unknown, conclusion: unknown): PrRunState {
  const s = str(status).toLowerCase(),
    c = str(conclusion).toLowerCase()
  if (s && s !== 'completed') return 'pending'
  if (FAILED.has(c)) return 'fail'
  if (c === 'skipped' || c === 'neutral') return 'skipped'
  return c === 'success' ? 'pass' : 'pending'
}

const ORDER: Record<PrRunState, number> = { fail: 0, pending: 1, pass: 2, skipped: 3 }

/** gh run view --json jobs 的输出 → job 和步骤；地址带了 job id 只留那一个，否则没过的 job 在前 */
export function parseRunJobs(stdout: string, ref: RunRef): PrRunJob[] {
  let data: unknown
  try {
    data = JSON.parse(stdout)
  } catch {
    return []
  }
  const jobs = (data && typeof data === 'object' ? (data as Record<string, unknown>).jobs : null) ?? []
  if (!Array.isArray(jobs)) return []
  const result: PrRunJob[] = []
  for (const raw of jobs) {
    const j = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
    const id = typeof j.databaseId === 'number' ? String(j.databaseId) : ''
    if (ref.job && id !== ref.job) continue
    const page = /^https:\/\/github\.com\//i.test(str(j.url))
      ? str(j.url).replace(/[?#].*$/, '')
      : id
        ? `https://github.com/${ref.repo}/actions/runs/${ref.run}/job/${id}`
        : `https://github.com/${ref.repo}/actions/runs/${ref.run}`
    const steps: PrRunStep[] = (Array.isArray(j.steps) ? j.steps : []).flatMap((rawStep: unknown) => {
      const s = (rawStep && typeof rawStep === 'object' ? rawStep : {}) as Record<string, unknown>
      const number = typeof s.number === 'number' && Number.isInteger(s.number) ? s.number : 0
      if (!number || !str(s.name)) return []
      return [
        {
          number,
          name: str(s.name),
          state: runState(s.status, s.conclusion),
          url: id ? `${page}#step:${number}:1` : page,
        },
      ]
    })
    result.push({ name: str(j.name), state: runState(j.status, j.conclusion), url: page, steps })
  }
  return result.sort((a, b) => ORDER[a.state] - ORDER[b.state])
}

/** 一个检查的 job 和步骤；地址不是 GitHub Actions 的、gh 失败时抛出给用户看的话 */
export async function runSteps(gh: GhRunner, url: unknown): Promise<PrRunJob[]> {
  const ref = typeof url === 'string' && url.length <= 500 ? parseRunUrl(url) : null
  if (!ref) throw new Error('不是 GitHub Actions 的运行地址')
  const r = await gh(runViewArgs(ref))
  if (r.code !== 0) throw ghError(r)
  return parseRunJobs(r.stdout, ref)
}
