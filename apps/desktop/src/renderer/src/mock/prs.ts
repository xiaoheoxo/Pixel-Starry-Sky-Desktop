// 右栏「PR」页的演示数据（docs/ui/feature-gaps-batch2.md §5 第一期）：我建的、等我审的、fork 来的、草稿有冲突的各一个，
// 第一个检查没过、能展开看 GitHub Actions 的步骤；#428 已经检出过、副本里有会话（按钮是「打开会话」）
import type { DemoSource } from '@/data/demo'
import type { PrListFilter, PrListItem, PrRunJob } from '../../../shared/types/prs'

const REPO = 'pixel-sky/web'
const ME = 'pixel-dev'
const MIN = 60_000
const now = Date.now()
const ago = (ms: number): string => new Date(now - ms).toISOString()
const url = (n: number): string => `https://github.com/${REPO}/pull/${n}`
const run = (runId: number, job: number): string => `https://github.com/${REPO}/actions/runs/${runId}/job/${job}`

type Fields = Pick<PrListItem, 'number' | 'title' | 'author' | 'head'> & Partial<PrListItem>

const item = (f: Fields): PrListItem => ({
  repo: REPO,
  url: url(f.number),
  state: 'open',
  ci: 'pass',
  ciFailed: 0,
  conflict: false,
  additions: 0,
  deletions: 0,
  base: 'main',
  closedAt: null,
  updatedAt: ago(60 * MIN),
  reviewDecision: null,
  fork: false,
  ...f,
})

const PRS: PrListItem[] = [
  item({
    number: 431,
    title: '导出支持 CSV',
    author: ME,
    head: 'feat/export-csv',
    ci: 'fail',
    ciFailed: 1,
    additions: 86,
    deletions: 12,
    updatedAt: ago(20 * MIN),
    reviewDecision: 'changes',
    checks: [
      { name: 'test (ubuntu-latest)', state: 'fail', url: run(9001, 7001) },
      { name: 'lint', state: 'pass', url: run(9001, 7002) },
      { name: 'build', state: 'pass', url: run(9001, 7003) },
    ],
  }),
  item({
    number: 428,
    title: '侧栏对话图标显示 PR 状态',
    author: ME,
    head: 'feat/sidebar-pr',
    additions: 214,
    deletions: 38,
    updatedAt: ago(3 * 60 * MIN),
    reviewDecision: 'approved',
    checks: [
      { name: 'test (ubuntu-latest)', state: 'pass', url: run(8990, 6990) },
      { name: 'lint', state: 'pass', url: run(8990, 6991) },
    ],
  }),
  item({
    number: 425,
    title: '修正 README 里的安装命令',
    author: 'contributor-a',
    head: 'patch-1',
    fork: true,
    ci: 'pending',
    additions: 3,
    deletions: 3,
    updatedAt: ago(26 * 60 * MIN),
    reviewDecision: 'required',
    checks: [{ name: 'test (ubuntu-latest)', state: 'pending', url: run(8975, 6975) }],
  }),
  item({
    number: 422,
    title: '升级 Electron 到 40',
    author: 'teammate-b',
    head: 'chore/electron-40',
    additions: 42,
    deletions: 40,
    updatedAt: ago(2 * 24 * 60 * MIN),
    reviewDecision: 'required',
    checks: [{ name: 'test (ubuntu-latest)', state: 'pass', url: run(8960, 6960) }],
  }),
  item({
    number: 418,
    title: '[WIP] 新的缓存策略',
    author: 'teammate-b',
    head: 'exp/cache',
    state: 'draft',
    ci: null,
    conflict: true,
    additions: 512,
    deletions: 97,
    updatedAt: ago(5 * 24 * 60 * MIN),
  }),
]

/** 「等我审」：演示里当作请了你审的 */
const REVIEW = new Set([425, 422])

const STEPS: PrRunJob = {
  name: 'test (ubuntu-latest)',
  state: 'fail',
  url: run(9001, 7001),
  steps: [
    { number: 1, name: 'Set up job', state: 'pass', url: `${run(9001, 7001)}#step:1:1` },
    { number: 2, name: 'Checkout', state: 'pass', url: `${run(9001, 7001)}#step:2:1` },
    { number: 3, name: 'Install dependencies', state: 'pass', url: `${run(9001, 7001)}#step:3:1` },
    { number: 4, name: 'Run pnpm test', state: 'fail', url: `${run(9001, 7001)}#step:4:1` },
    { number: 5, name: 'Upload coverage', state: 'skipped', url: `${run(9001, 7001)}#step:5:1` },
    { number: 6, name: 'Complete job', state: 'pass', url: `${run(9001, 7001)}#step:6:1` },
  ],
}

const pick = (filter: PrListFilter): PrListItem[] =>
  filter === 'mine'
    ? PRS.filter(p => p.author === ME)
    : filter === 'review'
      ? PRS.filter(p => REVIEW.has(p.number))
      : PRS

export const demoPrs: DemoSource['prs'] = {
  list: filter => ({ status: 'ok', repo: REPO, prs: structuredClone(pick(filter)) }),
  runSteps: checkUrl =>
    checkUrl.startsWith(run(9001, 7001))
      ? [structuredClone(STEPS)]
      : [{ name: 'job', state: 'pass', url: checkUrl, steps: [] }],
  // statusDemo.ts 里「给导出加 CSV 选项」那个演示对话
  sessions: { [url(428)]: 's-st-pr-open' },
}
