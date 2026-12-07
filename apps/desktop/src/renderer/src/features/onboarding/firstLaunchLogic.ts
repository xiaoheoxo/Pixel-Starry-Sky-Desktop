// 新手指导（docs/ui/onboarding-guide.md）：什么时候出现、第 3 步平台登录显示哪一步、看过没有
import { ENGINE_ORDER, type EngineId, type EngineInfo } from '@pixelsky/protocol'
import type { ProjectImportCandidate } from '../../../../shared/types/project-import'
import type { LoginFailure } from '../../../../shared/types/account'
import type { AccountStatus } from '../account/useAccount'

const KEY = 'pixelsky.first-launch.v1'

/** 看过（登录了、跳过了，或者是从旧版本升级上来的）就不再出现；读不到存储时按看过算，不打扰 */
export function firstLaunchDone(): boolean {
  try {
    return localStorage.getItem(KEY) === 'done'
  } catch {
    return true
  }
}

export function finishFirstLaunch(): void {
  try {
    localStorage.setItem(KEY, 'done')
  } catch {
    // 存不下也只是下次再出现一次
  }
}

export type FirstLaunchDecision = 'wait' | 'show' | 'skip'

/**
 * 要不要显示欢迎页：演示模式、看过的不显示；引擎数据和账号状态都拿到之前先等；
 * 已经有项目、会话或者登录着的，是用过的（多半是从旧版本升级上来的），不再打扰
 */
export function decideFirstLaunch(input: {
  demo: boolean
  done: boolean
  engineReady: boolean
  projects: number
  sessions: number
  account: AccountStatus
}): FirstLaunchDecision {
  if (input.demo || input.done) return 'skip'
  if (!input.engineReady || input.account === 'loading') return 'wait'
  if (input.projects || input.sessions || input.account !== 'signed-out') return 'skip'
  return 'show'
}

export type FirstLaunchView = 'welcome' | 'waiting' | 'success' | 'error'

/** 右侧显示哪一步：按账号状态走；没成功的提示只在这一页点过登录之后出现 */
export function firstLaunchView(
  status: AccountStatus,
  failure: LoginFailure | null,
  attempted: boolean,
): FirstLaunchView {
  if (status === 'signed-in') return 'success'
  if (status === 'signing-in') return 'waiting'
  if (attempted && failure) return 'error'
  return 'welcome'
}

/** 要另外装的官方工具；像素星空引擎是自带的，单独看 */
const ENGINE_NAMES: Record<string, string> = { claude: 'Claude Code', codex: 'Codex' }

/** 装了就算（没登录、版本太旧也算：进去以后能在设置里处理） */
export const installed = (e: Pick<EngineInfo, 'status'>): boolean =>
  e.status !== 'missing' && e.status !== 'unsupported'

/**
 * 新装时的默认引擎（引擎设置里默认是 Claude Code）没装：换成装了的另一个官方工具，都没装就用自带的像素星空，
 * 免得新任务都交给一个不存在的程序。只在第一次打开的欢迎页里用（老用户自己选的不动）。
 * undefined：检测结果还没回来（列表里还没有当前默认的引擎），等一等；null：不用换
 */
export function firstLaunchEngine(
  engines: readonly Pick<EngineInfo, 'id' | 'status'>[],
  current: EngineId | null | undefined,
): EngineId | null | undefined {
  const info = current ? engines.find(e => e.id === current) : undefined
  if (!info) return undefined
  if (installed(info)) return null
  const other = engines.find(e => e.id !== current && e.id in ENGINE_NAMES && installed(e))
  if (other) return other.id
  return current !== 'pixel' && engines.some(e => e.id === 'pixel' && e.status === 'ready') ? 'pixel' : null
}

/** 主进程等授权最多 5 分钟（main/account/account.ts LOGIN_TIMEOUT_MS） */
export const LOGIN_WAIT_MS = 5 * 60_000

/** 还剩多久（毫秒，不小于 0）和显示用的 m:ss */
export function loginRemaining(startedAt: number, now: number): { ms: number; text: string } {
  const ms = Math.max(0, LOGIN_WAIT_MS - (now - startedAt))
  const seconds = Math.ceil(ms / 1000)
  return { ms, text: `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}` }
}

export const GUIDE_STEPS = 5

/** 第 2 步列的引擎：按 ENGINE_ORDER 排，不列 ChatGPT Dot（不是写代码的引擎） */
export function guideEngines(engines: readonly EngineInfo[]): EngineInfo[] {
  return ENGINE_ORDER.filter(id => id !== 'dot').flatMap(id => engines.filter(e => e.id === id))
}

/** 第 4 步「还找到了这些」：别的工具用过、还没加、路径没问题的，最多 6 个 */
export function guideFoundProjects(candidates: readonly ProjectImportCandidate[]): ProjectImportCandidate[] {
  return candidates.filter(c => !c.added && !c.issue).slice(0, 6)
}

/** 设置里「重新打开」新手指导 */
export const OPEN_GUIDE_EVENT = 'pixelsky:open-onboarding-guide'
export function openOnboardingGuide(): void {
  window.dispatchEvent(new Event(OPEN_GUIDE_EVENT))
}
