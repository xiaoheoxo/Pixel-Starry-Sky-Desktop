// PR 工作区第一期（docs/ui/feature-gaps-batch2.md §5）：读项目的 origin、把 PR 检出为 Git 副本并在副本里开会话。
// 在项目所在的机器上跑（操作表 prs:origin / prs:checkout，SSH 远端也有）；gh 不在这里（列表在本机跑 gh，只要 owner/repo）。
// 同仓库的 PR：拉 origin/<head>，本地有同名分支就用它建副本（落后就先快进），没有就从 origin/<head> 建同名分支（并设上游，推得回去）；
// fork 来的 PR：拉 pull/<号>/head 到 pr-<号> 分支，副本记上 fork（卡片上标「来自 fork，推不回去」）。
// 本地已有的分支对不上 PR（没拉下来、有 PR 里没有的提交）时照用本地的，结果里标 mismatch，界面提示。
// 分支已经检出在某个副本里：有会话就返回它（界面只打开），没有就在那个副本里开新会话；就在项目主目录上：主目录开新会话。
import type { CopyInput } from '../../../shared/types/project-tools'
import { forkPrBranch, type PrCheckoutInput, type PrCheckoutResult } from '../../../shared/types/prs'
import { git, gitWorktrees, optional, samePath, value } from './common'
import { runGit, type GitRun } from './git'
import type { ToolsOpContext } from './ops'

const PR_URL = /^https:\/\/github\.com\/[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}\/pull\/(\d{1,9})$/i

/**
 * 分支名先挡掉明显不对的（拼进 refspec 的 `:`、空白、开头的 `-`、`..` 等），控制字符等再交给 git check-ref-format 把关
 */
const BRANCH = /^(?!-)(?!.*\.\.)(?!.*\/\/)(?!.*@\{)(?!.*\.lock$)(?!.*[/.]$)[^\s~^:?*[\\]{1,255}$/

/** 渲染进程传来的 PR → 校验过的检出参数 */
export function checkoutInput(raw: unknown): PrCheckoutInput {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const number = o.number
  if (typeof number !== 'number' || !Number.isInteger(number) || number <= 0 || number > 999_999_999)
    throw new Error('参数不正确')
  const url = value(o.url, 500, true)
  const m = PR_URL.exec(url)
  if (!m || Number(m[1]) !== number) throw new Error('不是 GitHub 的 PR 地址')
  const fork = o.fork === true
  const head = fork ? '' : value(o.head, 255, true)
  if (!fork && !BRANCH.test(head)) throw new Error('PR 的分支名不正确')
  return { number, url, title: value(o.title ?? '', 300), head, fork }
}

/** 检出到哪个本地分支：同仓库的用同名分支，fork 的用 pr-<号> */
export const checkoutBranch = (pr: PrCheckoutInput): string => (pr.fork ? forkPrBranch(pr.number) : pr.head)

/**
 * git fetch 的 refspec：同仓库的强制更新远端跟踪分支 origin/<head>；
 * fork 的拉进本地 pr-<号>（不加 +：本地已有时只快进，有自己的提交或 PR 被强推过就不动它）
 */
export function fetchRefspec(pr: PrCheckoutInput): string {
  return pr.fork
    ? `refs/pull/${pr.number}/head:refs/heads/${forkPrBranch(pr.number)}`
    : `+refs/heads/${pr.head}:refs/remotes/origin/${pr.head}`
}

/**
 * 建副本的参数（名字另起）。local：本地已经有这个分支；fetched：这次拉成功了。
 * 基准（副本卡片上「领先 / 落后」的起点）用拉下来的 PR 最新提交，没拉成用本地分支
 */
export function copyInput(pr: PrCheckoutInput, local: boolean, fetched: boolean): Omit<CopyInput, 'name'> {
  const branch = checkoutBranch(pr)
  if (pr.fork) return { branch, existingBranch: true, base: branch, fork: true }
  const remote = `origin/${pr.head}`
  if (local) return { branch, existingBranch: true, base: fetched ? remote : branch }
  return { branch, existingBranch: false, base: remote }
}

/** 副本名：pr-<号>，重名时 pr-<号>-2、-3… */
export const copyName = (number: number, attempt: number): string =>
  attempt ? `pr-${number}-${attempt + 1}` : `pr-${number}`

const NAME_TAKEN = /同名副本已经存在|目标目录已经存在/

/** git 没跑成：没装、超时、退出码不对（带 git 最后几行原话） */
function gitFailure(run: GitRun, what: string): Error {
  if (run.missing) return new Error('没找到 git')
  if (run.timedOut) return new Error(`${what}超时了，稍后再试`)
  const text = run.stderr.trim().split('\n').slice(-4).join('\n')
  return new Error(`${what}失败：${text || `git 退出码 ${run.code}`}`)
}

/** git 说没有 origin、不是 Git 仓库（runGit 用 LC_ALL=C，是英文原话） */
const NO_ORIGIN = /No such remote|not a git repository/i

/**
 * 项目 origin 的地址；没有 origin、不是 Git 仓库时 null（是不是 GitHub 由本机判断）。
 * 没装 git、超时、git 拒绝读（如 dubious ownership）报 git 的原话，不当成「没有 origin」
 */
export async function prOrigin(c: ToolsOpContext, projectId: string): Promise<string | null> {
  const target = c.host.resolve({ projectId })
  const run = await runGit(target.path, ['remote', 'get-url', 'origin'], { timeout: 6000 })
  if (run.code === 0) return run.stdout.toString('utf8').trim() || null
  if (!run.missing && !run.timedOut && NO_ORIGIN.test(run.stderr)) return null
  throw gitFailure(run, '读取 origin ')
}

async function hasBranch(root: string, branch: string): Promise<boolean> {
  return (await optional('git', ['-C', root, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`])) !== null
}

/** 分支已经检出在某个工作树上：有会话的副本返回会话，没会话的副本 / 项目主目录开新会话；软件外建的工作树不碰 */
async function checkedOut(
  c: ToolsOpContext,
  projectId: string,
  projectPath: string,
  root: string,
  branch: string,
): Promise<PrCheckoutResult | null> {
  const tree = (await gitWorktrees(root))?.find(t => t.branch === branch)
  if (!tree) return null
  const copy = c.tools.copies.store.data.copies.find(x => x.projectId === projectId && samePath(x.path, tree.path))
  if (copy) {
    // 和界面的「打开会话」一样：不算归档的，取最近用过的那个
    const session = c.host
      .sessions(copy.path)
      .filter(s => !s.archived)
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))[0]
    if (session) return { sessionId: session.id, copyId: copy.id, existing: true }
    return { sessionId: (await c.tools.copies.open(copy.id)).id, copyId: copy.id, existing: false }
  }
  if (samePath(tree.path, root))
    return { sessionId: c.host.create(projectId, projectPath).id, copyId: null, existing: false }
  throw new Error(`分支 ${branch} 已经在别的工作树里检出：${tree.path}`)
}

/** 拉 PR 的提交；本地已经有这个分支时拉不下来也接着用本地的（结果里标出来），没有就报 git 的原话 */
async function fetchPr(root: string, pr: PrCheckoutInput, local: boolean): Promise<boolean> {
  // SSH 项目整个检出是一次 RPC（2 分钟超时）：拉取最多 1 分钟，后面还要建工作树、开会话
  const run = await runGit(root, ['fetch', '--no-tags', 'origin', fetchRefspec(pr)], { timeout: 60_000 })
  if (run.code === 0) return true
  if (local) return false
  throw gitFailure(run, `拉取 PR #${pr.number} `)
}

/**
 * 同仓库的 PR、本地已有同名分支：落后于刚拉下来的 origin/<head> 就快进过去（走到这里分支没检出在任何工作树上，直接改引用）。
 * 本地有 PR 里没有的提交（或读不出来）时不动它，返回 false
 */
async function fastForward(root: string, branch: string): Promise<boolean> {
  const local = `refs/heads/${branch}`,
    remote = `refs/remotes/origin/${branch}`
  if ((await optional('git', ['-C', root, 'merge-base', '--is-ancestor', local, remote])) === null) return false
  return git(root, ['update-ref', local, remote]).then(
    () => true,
    () => false,
  )
}

/** 检出为副本开会话（docs/ui/feature-gaps-batch2.md §5 第一期） */
export async function checkoutPr(c: ToolsOpContext, projectId: string, raw: unknown): Promise<PrCheckoutResult> {
  const pr = checkoutInput(raw)
  const target = c.host.resolve({ projectId })
  const root = await optional('git', ['-C', target.path, 'rev-parse', '--show-toplevel'])
  if (!root) throw new Error('当前项目不是可用的 Git 仓库')
  const branch = checkoutBranch(pr)
  await git(root, ['check-ref-format', '--branch', branch])
  const found = await checkedOut(c, projectId, target.path, root, branch)
  if (found) return found
  const local = await hasBranch(root, branch)
  const fetched = await fetchPr(root, pr, local)
  // 本地已有的分支对不上 PR 最新的提交（没拉下来、本地有 PR 里没有的提交、fork 的 PR 被强推过）：照用本地的，告诉界面
  const mismatch = local && !(fetched && (pr.fork || (await fastForward(root, branch))))
  const input = copyInput(pr, local, fetched)
  let copy
  for (let attempt = 0; ; attempt++) {
    try {
      copy = await c.tools.copies.create(projectId, { ...input, name: copyName(pr.number, attempt) })
      break
    } catch (error) {
      if (attempt >= 3 || !NAME_TAKEN.test(String(error))) throw error
    }
  }
  // 从 origin/<head> 新建的分支设上游：副本里直接推送就回到 PR 上；设不上不影响副本
  if (!pr.fork && !local) await git(root, ['branch', `--set-upstream-to=origin/${branch}`, branch]).catch(() => '')
  const sessionId = (await c.tools.copies.open(copy.id)).id
  return { sessionId, copyId: copy.id, existing: false, ...(mismatch ? { mismatch: true } : {}) }
}
