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

/** 引擎自己的登录能在指导里当场做的（设置里现成的授权弹窗）：引擎 → 授权通道 */
export const GUIDE_LOGIN: Partial<Record<EngineId, 'claude' | 'chatgpt' | 'google'>> = {
  claude: 'claude',
  codex: 'chatgpt',
  antigravity: 'google',
}

/**
 * 所选引擎 + 某种模型来源现在为什么用不了（null：能用）：
 * - engine：引擎没装或起不来，哪种来源都用不了；
 * - login：用引擎自己的登录但还没登录，能当场登录（GUIDE_LOGIN 里的）；
 * - self：引擎自己那份用不了、这里也登录不了（像素星空没配命令行 Key、oh-my-pi 没配好）；
 * - signin：没登录像素星空账号；
 * - empty：一个自定义接口都没有；
 * - protocol：有接口，但没有这个引擎能用的协议。
 * 平台登录后有没有线路、余额够不够不在这里看：发消息时输入框会提示
 */
export type SourceIssue = 'engine' | 'login' | 'self' | 'signin' | 'empty' | 'protocol'

export function sourceIssue(input: {
  engine: Pick<EngineInfo, 'id' | 'status'> | undefined
  source: 'platform' | 'self' | 'custom'
  platformEmail: string | null
  /** 每个自定义接口的协议 */
  protocols: readonly string[]
  /** 这个引擎能用的协议（shared/provider-protocols.ts） */
  engineProtocols: readonly string[]
  /** 像素星空命令行自己配了 Key（channelModel.ts selfSourceReady） */
  pixelSelf: boolean
}): SourceIssue | null {
  const { engine, source } = input
  if (!engine) return 'engine'
  const usable = engine.status === 'ready' || engine.status === 'unauthenticated'
  if (!usable) return 'engine'
  if (source === 'platform') return input.platformEmail ? null : 'signin'
  if (source === 'custom') {
    if (!input.protocols.length) return 'empty'
    return input.protocols.some(p => input.engineProtocols.includes(p)) ? null : 'protocol'
  }
  if (engine.id === 'pixel') return input.pixelSelf ? null : 'self'
  if (engine.status === 'ready') return null
  return GUIDE_LOGIN[engine.id] ? 'login' : 'self'
}

/** 第 2 步标「推荐」的引擎：按列出来的顺序，第一个现在就能用的 */
export function recommendedEngine(engines: readonly Pick<EngineInfo, 'id' | 'status'>[]): EngineId | null {
  return engines.find(e => e.status === 'ready')?.id ?? null
}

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
