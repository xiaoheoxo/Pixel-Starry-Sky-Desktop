import { tr } from '../../../i18n/core'
// 错误卡片的归类和按钮（纯函数，NoticeActions 和测试共用；docs/ui/source-switch.md §3.5）
import type { SourceAction } from '@/features/engine/sourceActions'
import {
  ENGINES,
  classifyErrorText,
  isNoticeErrorKind,
  type NoticeError,
  type EngineAccount,
  type EngineAccounts,
  type NoticeErrorKind,
  type SessionRecord,
} from '@pixelsky/protocol'

/** auth 登录失效 / balance 余额 / route 线路或模型不可用 / busy 限额或服务繁忙 / overflow 上下文超限（可以压缩后重试） */
export type ErrorKind = NoticeErrorKind

/**
 * 错误归类：引擎给了结构化信息（notice.error）就用它的 kind（认不出时引擎没写 kind，就是归不了类）；
 * 没有（旧会话、旧引擎、平台代理 / 适配层的原文）才按文字猜（协议里的 classifyErrorText，Claude Code 的错误码已在引擎里翻成中文）。
 * kind 是不认识的值（以后新增的）时也退回按文字猜
 */
export function classifyError(text: string, error?: NoticeError | null): ErrorKind | null {
  if (error) {
    if (isNoticeErrorKind(error.kind)) return error.kind
    if (error.kind === undefined) return null
  }
  return classifyErrorText(text)
}

/** 换线路 / 额度来源这一类的按钮（侧栏悬停卡也用）；compact-retry 只在对话流的错误卡片上 */
export type RouteAction = Exclude<SourceAction, 'compact-retry'>

/**
 * 这个引擎有没有能用的「自有」来源（model-channels/channelModel.ts 的 selfSourceReady）：Claude Code / Codex 是它们自己的登录，
 * 引擎状态另有提示；像素星空的自有是命令行自己配的 Key（~/.pixelsky-cli），没配时改用自有只会再报一次错，不给这个按钮
 */
export function canUseSelf(engine: SessionRecord['engine'], selfReady?: boolean): boolean {
  return engine !== 'pixel' || selfReady === true
}

/** 侧栏状态悬停卡也用（features/sidebar/SessionStatusCard.tsx）；selfReady 见 canUseSelf */
export function actionsFor(
  kind: ErrorKind,
  record: Pick<SessionRecord, 'platform' | 'provider'>,
  engine: SessionRecord['engine'],
  selfReady?: boolean,
): RouteAction[] {
  const list = routeActions(kind, record, engine)
  return canUseSelf(engine, selfReady) ? list : list.filter(a => a !== 'use-self')
}

function routeActions(
  kind: ErrorKind,
  record: Pick<SessionRecord, 'platform' | 'provider'>,
  engine: SessionRecord['engine'],
): RouteAction[] {
  // 上下文超限和额度来源、线路无关：压缩 / 新开会话才是出路（按钮见 noticeActions）
  if (kind === 'overflow') return []
  // 自定义 API（docs/ui/custom-api.md §3.3）：失败不自动改用别的来源，按钮让用户自己选
  if (record.provider && !record.platform) {
    const platform: RouteAction[] = ENGINES[engine].caps.platformSwitch ? ['use-platform'] : []
    if (kind === 'auth') return ['edit-provider', ...platform, 'use-self']
    if (kind === 'balance' || kind === 'busy') return ['edit-provider', ...platform]
    return ['open-menu', 'edit-provider']
  }
  if (record.platform) {
    if (kind === 'auth') return ['sign-in', 'use-self']
    if (kind === 'balance') return ['open-account', 'open-menu', 'use-self']
    return ['open-menu', 'use-self']
  }
  // 自有：只有能接平台额度的引擎（能力表 platformSwitch）才给「改用平台」
  return ENGINES[engine].caps.platformSwitch ? ['use-platform'] : []
}

/**
 * 错误卡片上的一键按钮（纯函数）：retry 是会话空闲、队列也空着时才给「重试」；
 * 上下文超限再加「压缩后重试」（引擎支持原生压缩 compact 时），放在「重试」前面——不压缩直接重试多半还是超限。
 * selfReady 见 canUseSelf
 */
export function noticeActions(
  kind: ErrorKind | null,
  record: Pick<SessionRecord, 'platform' | 'provider'>,
  engine: SessionRecord['engine'],
  options: { retry: boolean; compact: boolean; selfReady?: boolean; rateLimited?: boolean },
): SourceAction[] {
  const routes = kind ? actionsFor(kind, record, engine, options.selfReady) : []
  return [
    ...(kind === 'overflow' && options.retry && options.compact ? (['compact-retry'] as const) : []),
    ...(options.retry ? (['retry'] as const) : []),
    // 限流：「换线路」紧跟在后面（自定义接口原来只给「修改接口」，docs/ui/upstream-429.md §2）
    ...(options.rateLimited && !routes.includes('open-menu') ? (['open-menu'] as const) : []),
    ...routes,
  ]
}

/** 上游回 429（请求太多）让这一轮停下：余额不足的 429 已经归成 balance，这里只认 busy（docs/ui/upstream-429.md §2） */
export function isRateLimited(text: string, error?: NoticeError | null): boolean {
  return (
    classifyError(text, error) === 'busy' &&
    (error?.status === 429 || /\b429\b|too many requests|rate.?limit/i.test(text))
  )
}

/**
 * 限流的提示换成一句话（谁限的流、怎么办），常见原因、原文和引擎给的详情收进「详情」；source 是「接口「X」」这类说法
 */
export function rateLimitNotice(
  text: string,
  detail: string | null | undefined,
  source: string,
): { text: string; detail: string } {
  return {
    text: tr('rateLimit.text', { p0: source }),
    detail: [tr('rateLimit.why'), text, detail?.trim()].filter(Boolean).join('\n'),
  }
}

/** 限流说明里的「谁」：自定义接口写名字（找不到名字写「自定义接口」），平台写线路，自有写上游 */
export function rateLimitSource(
  record: Pick<SessionRecord, 'platform' | 'provider'>,
  providerName: (id: string) => string | undefined,
): string {
  if (record.provider && !record.platform) {
    const name = providerName(record.provider.id)
    return name ? tr('rateLimit.provider', { p0: name }) : tr('rateLimit.customApi')
  }
  return tr(record.platform ? 'rateLimit.platform' : 'rateLimit.self')
}

/**
 * 「压缩后重试」的执行顺序（纯函数，Composer 和测试共用）：先压缩，压缩排进队列成功了才发「继续」。
 * 压缩发不出去（引擎不支持、正忙、没有桥接）就抛错、不发「继续」——不压缩直接重试多半还是超限，只会再报一次同样的错
 */
export async function compactThenRetry(
  compact: (() => Promise<unknown>) | undefined,
  retry: () => Promise<unknown>,
): Promise<void> {
  if (!compact) throw new Error(tr('system.engineDoesNotSupport'))
  await compact()
  await retry()
}

/** 自己订阅的登录失效时卡片上的按钮（docs/ui/claude-login-recovery.md §1 第 4 条） */
export type LoginAction =
  /** 重新登录：多账号时 target 是当前账号（重新登录那一个），单账号时不传（普通登录） */
  | { kind: 'relogin'; target?: string }
  /** 换成另一个没失效的账号 */
  | { kind: 'switch'; account: EngineAccount }

/**
 * Claude Code / Codex 用自己的订阅（不走平台、不是自定义接口）报登录失效：给「重新登录」，有别的没失效的账号时再给「换成 X」。
 * 其他情况返回空
 */
export function loginActions(
  kind: ErrorKind | null,
  record: Pick<SessionRecord, 'platform' | 'provider'>,
  engine: SessionRecord['engine'],
  accounts: Pick<EngineAccounts, 'current' | 'accounts'> | null,
): LoginAction[] {
  if (kind !== 'auth' || record.platform || record.provider) return []
  if (engine !== 'claude' && engine !== 'codex') return []
  const list = accounts?.accounts ?? []
  const current = accounts?.current
  const other = list.find(a => a.id !== current && a.status !== 'expired')
  // 当前账号在列表里才指定它（原来的账号第一次添加账号时没登录，就不在列表里：走普通登录）
  const listed = !!current && list.some(a => a.id === current)
  return [
    { kind: 'relogin', ...(listed ? { target: current } : {}) },
    ...(other ? [{ kind: 'switch' as const, account: other }] : []),
  ]
}

/** 引擎说的登录失效、Key 无效 / 过期（claude/apiError.ts、协议里的 ERROR_PHRASE） */
const KEY_PROBLEM = /^(?:登录已失效|API Key 无效|API Key 已过期)/

/**
 * 登录失效、Key 无效 / 过期按来源换说法（docs/ui/error-phrases.md §3）：平台会话的 Key 是平台管的，重新登录就好；
 * 自定义接口是接口设置里的 Key；自有的照引擎原话
 */
export function platformNoticeText(record: Pick<SessionRecord, 'platform' | 'provider'>, text: string): string {
  if (record.platform && KEY_PROBLEM.test(text)) return tr('session.live.errorKind.platformSignInExpired')
  if (record.provider && KEY_PROBLEM.test(text)) return tr('customApi.keyRejected')
  return text
}
