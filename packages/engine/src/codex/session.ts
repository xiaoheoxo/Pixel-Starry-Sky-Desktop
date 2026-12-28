import {
  AgnesForeignRegistration,
  registerBundledDispatch,
  startDispatchBridge,
  trustedDispatchHook,
  type DispatchDecision,
  type DispatchMode,
  type DispatchRequest,
} from './agnes-dispatch'
import { agnesEffort } from './agnes-effort'
import {
  ADVISOR_FAILURE_TEXT,
  advisorCandidates,
  evaluateAdvisor,
  hasConfiguredSubagent,
  localDifficulty,
  subagentAdvice,
  selectedAdvisorModel,
  type AdvisorEvaluator,
} from './subagent-advisor'
import type { AgnesAttribution } from './agnes-attribution'
import { GenTimer } from '../genTimer'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import type {
  AgnesIssue,
  ApprovalDecision,
  AgentRun,
  ApprovalRequest,
  ContextWindows,
  Effort,
  EngineCatalog,
  FileAttachment,
  ImageAttachment,
  McpOp,
  McpOpResult,
  RequestRetryState,
  NoticeError,
  SessionRecord,
  SessionSettings,
  SkillCommand,
  TurnOutcome,
  UsageCall,
  Item,
  ModelTurnUsage,
} from '@pixelsky/protocol'
import {
  AUTO_REVIEW_TEXT,
  CODEX_MCP_SUFFIX,
  EMPTY_FLAGS,
  GOAL_NO_PROCESS,
  codedError,
  httpStatusOf,
  isQuietWarning,
  messageWithFiles,
  noticeErrorOf,
  phraseNotice,
  parseGoalCommand,
  ULTRAFAST_DROPPED,
  autoAudioInput,
  autoImageInput,
  codexSubagentModels,
  codexUltrafastAllowed,
  effectiveSubagent,
  platformUltrafastModel,
  usageHttpStatus,
  viaGateway,
} from '@pixelsky/protocol'
import type { GoalAction, SessionGoal } from '@pixelsky/protocol'
import { versionAtLeast } from '../exec'
import { QUICK_CLOSE_MS, type CloseOptions, type EngineSession, type Launcher, type SessionContext } from '../adapter'
import type { QuotaReading } from '../quota'
import { codexMcpServers, McpReporter } from '../mcp'
import { NO_REPLY, seedImageCount, seedTurns, type ChatSeed, type ChatTurn } from '../chat-log'
import { CodexProcess, array, object, string, type Message } from './process'
import { readCodexTurns, revertTarget } from './branch'
import { codexCatalog, codexModelSees } from './catalog'
import { codexThreadName } from './native'
import { describeError, logger } from '../log'
import { forkToProvider } from './provider-switch'
import { lockHolderReport } from './lock-holders'
import { FIREWALL_BLOCKED, isFirewallBlock } from '../retry'
import { NATIVE_TEXT } from '../native/text'
import { codexCommandParts } from './command'
import { codexQuotaPatch, parseCodexRateLimits } from './quota'
import { codexChanges, CodexTranslator, tokenCounts, codexReview } from './translate'
import { addModelUsage, mergeModelUsage, rejectedCall, sameTokens, verifiedCalls } from '../turn-usage'
import {
  CODEX_INPUT_ENV,
  CODEX_ROUTE_MODELS_ENV,
  CODEX_WINDOW_ENV,
  codexContextConfig,
  parseCodexInput,
  parseRouteModels,
} from './context-config'
import { pixelAutoWindow } from '../pixel/context-window'
import type { CatalogExtras } from './model-catalog'
import { codexGoal, goalUnsupported, sameGoal } from './goal'
import { queueSettings } from '../queue'
import { IMAGES_PROMPT, VISUAL_ANSWERS } from '../visualAnswers'

export interface CodexLaunchOptions {
  askQuestions: boolean
  /** 派发时线路最新的 PIXELSKY_CODEX_INPUT */
  currentInput?: (record: SessionRecord) => string | undefined
  steeringValidated?: boolean
  /** 用户追加的启动参数，放在 app-server --listen stdio:// 后面、像素星空自己的 -c 前面（docs/ui/engine-launch.md §3） */
  args?: string[]
  /** 自动压缩触发点（百分比）；null 用 Codex 自己的（GitHub #20） */
  autoCompactPct?: number | null
  /** 自动压缩的 token 数（docs/ui/compact-threshold-custom.md §3）；和比例只有一项 */
  autoCompactTokens?: number | null
  /** 云端 / 本机模型填的上下文窗口 */
  contextWindows?: ContextWindows
  /** 派出的子智能体用的模型 / 推理强度（docs/ui/codex-subagent-model.md）；不给跟随主会话 */
  subagentModel?: string | null
  /** 自有登录时 Codex 报的模型目录（宿主检测时取到的）；指定的子智能体模型不在里面时不带（docs/ui/codex-subagent-model.md §10） */
  ownModels?: () => readonly string[] | null
  subagentEffort?: Effort | null
  /** 不让派子代理：关 multi_agent（0.165 的 features list 里是 stable） */
  subagentOff?: boolean
  subagentAdvisor?: import('@pixelsky/protocol').SubagentAdvisor | null
  advisorPublicMetadata?: Pick<import('../host/cloud-model-metadata').CloudModelMetadata, 'get' | 'refresh'>
  modelDetails?: () => Readonly<Record<string, import('@pixelsky/protocol').ModelDetail>>
  subagentFollowAdvisor?: boolean
  currentSubagentFollowAdvisor?: () => boolean
  currentSubagentAdvisor?: () => import('@pixelsky/protocol').SubagentAdvisor | null
  evaluateSubagent?: AdvisorEvaluator
  dispatchBundle?: string | null
  /** 输入预测（docs/ui/codex-input-prediction.md）：off 不预测；cheap 用便宜的模型；same 用会话的模型 */
  inputPrediction?: 'off' | 'cheap' | 'same'
  /** 平台 / 自定义接口对话自动审核用的模型（docs/ui/codex-auto-review-model.md）；不给用对话的模型 */
  autoReviewModel?: string | null
  /** 检测到的 Codex 版本；null 是读不到（替换的命令不一定报版本） */
  version?: string | null
  /** Codex 带着 Default 模式提问开关起不来时记在适配器上：之后新开的会话不用再失败一次（重新检测后清掉） */
  askRejected?: () => boolean
  rejectAsk?: () => void
  /** 会话用默认模型时，Codex 报的当前模型 */
  defaultModel?: () => string | null
  /**
   * 经网关时要交给 model_catalog_json 的模型目录文件（docs/ui/context-settings-branch-switch.md §2.3.1）：放开 272K 上限、
   * 补上 Codex 没有资料的模型；window 是填的窗口，auto 是按系列自动定的。不需要时 null
   */
  modelCatalog?: (
    model: string,
    window: number | null,
    auto: number | null,
    extras: CatalogExtras,
  ) => Promise<string | null>
  /** Codex 报过的各模型窗口（没改窗口时记下），算自动压缩的 token 数用 */
  knownWindows?: Map<string, number>
  /** 以前派出过的子智能体（从 rollout 还原）：接着跑完时在原来的追踪上更新 */
  savedAgents?: () => AgentRun[]
  /** 这个会话占着的线程：拿到线程 id 时登记、换线程 / 进程退出 / 关闭时撤销（适配器的 ownThreads，列表上「正开着」不算它们） */
  ownThread?: (id: string, own: boolean) => void
}

/** 输入预测发给分叉的那句（docs/ui/codex-input-prediction.md §2） */
export const PREDICTION_PROMPT =
  'You are now the user of this conversation. Write the next message the user is most likely to send, in the language the user writes in. Output only that message, one to three sentences, with no explanation, no quotes and no tools. If you are not confident, output nothing.'

/** 预测回来的话：去掉首尾引号和空白，过长截断；空的返回 null */
export function cleanPrediction(text: string): string | null {
  const t = text
    .trim()
    .replace(/^["'“”「『]+|["'“”」』]+$/g, '')
    .trim()
  return t ? t.slice(0, 300) : null
}

/** 用户追加的参数里第一个由像素星空控制的（docs/ui/engine-launch.md §3）：--listen，改平台线路的 -c；都允许时返回 null */
export function reservedCodexArg(args: readonly string[]): string | null {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--listen' || arg.startsWith('--listen=')) return '--listen'
    let value: string | undefined
    if (arg === '-c' || arg === '--config') value = args[i + 1]
    else if (arg.startsWith('--config=')) value = arg.slice('--config='.length)
    else if (arg.startsWith('-c') && !arg.startsWith('--')) value = arg.slice(2).replace(/^=/, '')
    if (value === undefined) continue
    const key = value.split('=')[0].trim()
    if (key === 'model_provider' || key === 'model_providers' || key.startsWith('model_providers.pixelsky'))
      return `-c ${key}`
  }
  return null
}
const log = logger('engine.codex')

/** 线程正被别的进程写着（Codex 的报错文字） */
const ACTIVE_WRITER = /already has an active writer/i
/**
 * 撞上 active writer 后隔多久再试（docs/ui/codex-resume.md §13.3）：像素星空自己刚关的进程可能还没退完（退出即放锁），
 * 等一会儿就能接上；都不行才报 resume.live。测试里改短
 */
export const resumeRetry: { delaysMs: readonly number[] } = { delaysMs: [1_000, 2_000, 2_000] }

/**
 * 正在关的会话进程占着的线程 → 关完的时刻。宿主有几处不等旧进程退完就起新的（例如一轮里换了模型，D343），
 * 新进程接同一个线程前先等它（最多 CLOSING_WAIT_MS），不然撞上 active writer
 */
const closingThreads = new Map<string, Promise<void>>()
const CLOSING_WAIT_MS = 10_000
const VISUALIZE_SKILL = 'visualize:visualize'
const VISUALIZE_STARTUP_MS = 2_000
const explicitSkill = (text: string): string | undefined => /^\$(\S+)/.exec(text)?.[1]
/** 「允许中途向我提问」时打开的 Codex 开发中功能：Default 模式（非计划）下模型也有 request_user_input */
const DEFAULT_MODE_ASK = 'default_mode_request_user_input'
/** Codex 启动时连 ChatGPT 超时的原文（只有英文，界面翻不了）；重试后还超时就换成词典里的 ROUTING_TIMEOUT_TEXT */
const ROUTING_TIMEOUT = /workspace routing discovery timed out/i
const ROUTING_TIMEOUT_TEXT = 'Timed out connecting to ChatGPT. Check your network or proxy and try again'
/** 这个开关最早出现的版本（0.110.0 的 features.rs 里已有，更早的没核实），比 CODEX_MIN_VERSION 低 */
export const DEFAULT_MODE_ASK_MIN_VERSION = '0.110.0'
/** 这个版本的 Codex 认不认得开关；版本读不到时照常带，不认得的老版本靠「启动失败重试」和警告过滤兜底 */
export function defaultModeAskSupported(version: string | null | undefined): boolean {
  return !version || versionAtLeast(version, DEFAULT_MODE_ASK_MIN_VERSION)
}
/** 不认识的设置项警告里指向开关的那一行（形如 "  session-flags: `features.default_mode_request_user_input` is ignored."） */
const OWN_FEATURE_LINE = /`(?:features\.)?default_mode_request_user_input`/
/**
 * Codex 的配置类警告去掉像素星空自己打开的那项（只在开关是我们加的才去：用户自己的 config.toml / 参数也开了就原样留着）：
 * 开发中功能的警告去掉这一项，不认识的设置项（旧版 Codex 不认得开关）的警告去掉这一行并减掉个数；只剩它时返回 null 不报
 */
export function withoutOwnFeatures(text: string, added: boolean): string | null {
  if (!added) return text
  // isQuietWarning 认警告时先去掉开头的空白，这里也一样，不然开头带换行的警告匹配不上
  const body = text.trimStart()
  const features = /^Under-development features? enabled: ([^.]*)\./i.exec(body)
  if (features) {
    const rest = features[1]
      .split(',')
      .map(key => key.trim())
      .filter(key => key && key !== DEFAULT_MODE_ASK)
    if (!rest.length) return null
    return body.replace(features[1], rest.join(', '))
  }
  const [head, ...lines] = body.split('\n')
  const ignoring = /^(Codex is ignoring )(\d+)( unrecognized configuration setting)s?\b(.*)$/i.exec(head)
  const kept = lines.filter(line => !OWN_FEATURE_LINE.test(line))
  if (!ignoring || kept.length === lines.length) return text
  const count = Number(ignoring[2]) - (lines.length - kept.length)
  if (count <= 0) return null
  return [`${ignoring[1]}${count}${ignoring[3]}${count === 1 ? '' : 's'}${ignoring[4]}`, ...kept].join('\n')
}
/** Codex TurnError 里 message 之外的原始信息（附加说明、错误类型、HTTP 状态码），给界面「详情」用；没有时为 null */
export function turnErrorDetail(raw: unknown, willRetry?: unknown): string | null {
  const error = object(raw),
    lines: string[] = []
  const details = string(error.additionalDetails).trim()
  if (details) lines.push(details)
  const info = error.codexErrorInfo
  if (typeof info === 'string' && info) lines.push(`type: ${info}`)
  else if (info && typeof info === 'object')
    for (const [kind, value] of Object.entries(info as Record<string, unknown>)) {
      lines.push(`type: ${kind}`)
      const status = object(value).httpStatusCode
      if (typeof status === 'number') lines.push(`HTTP status: ${status}`)
    }
  if (!lines.length) return null
  if (typeof willRetry === 'boolean') lines.push(`will retry: ${willRetry ? 'yes' : 'no'}`)
  return lines.join('\n')
}

/**
 * Codex 自己在重连（error 通知带 willRetry: true，message 是「Reconnecting... 2/5」）：转成界面的「正在重试 n/m」状态条。
 * 原因优先写 HTTP 状态码，其次附加说明的第一行；Codex 不报等多久，retryAt 为 null
 */
export function codexRetryState(raw: unknown, turnId: string): RequestRetryState {
  const error = object(raw)
  const message = string(error.message).trim()
  const count = /(\d+)\s*\/\s*(\d+)/.exec(message)
  let status: number | null = null
  const info = error.codexErrorInfo
  if (info && typeof info === 'object')
    for (const value of Object.values(info as Record<string, unknown>)) {
      const code = object(value).httpStatusCode
      if (typeof code === 'number') status = code
    }
  const details = string(error.additionalDetails).trim().split('\n')[0].trim()
  const reason =
    status !== null
      ? `HTTP ${status}`
      : details
        ? details.slice(0, 300)
        : message.replace(/^Reconnecting\.*\s*(\d+\s*\/\s*\d+)?\s*/i, '').trim() || 'Connection lost'
  return {
    turnId,
    attempt: count ? Number(count[1]) : null,
    maxRetries: count ? Number(count[2]) : null,
    retryAt: null,
    reason,
  }
}

/**
 * Cloudflare 拦下的请求（docs/ui/error-retry.md §被拦截）：Codex 会一口气连发 10 次（WebSocket 5 次再 HTTPS 5 次），只会接着被拦。
 * 给详情用的几行：状态码、cf-ray、地址（原文是一整页 HTML，不放进对话）
 */
export function firewallDetail(text: string): string {
  const ray = /cf-ray:\s*([\w-]+)/i.exec(text)?.[1]
  const url = /url:\s*([^\s,]+)/i.exec(text)?.[1]
  return ['HTTP status: 403', ...(ray ? [`cf-ray: ${ray}`] : []), ...(url ? [`url: ${url}`] : [])].join('\n')
}

/** Codex 这一轮换了模型（model/rerouted）：给对话里的提示；原因认不出时写在详情里 */
export function codexRerouteNotice(params: Message): { text: string; detail: string | null } | null {
  const from = string(params.fromModel),
    to = string(params.toModel),
    reason = string(params.reason)
  if (!to || to === from) return null
  const text = `Codex switched the model from ${from || 'the selected model'} to ${to}`
  if (reason === 'highRiskCyberActivity')
    return { text: `${text}: the request was flagged as high-risk cybersecurity activity`, detail: null }
  return { text, detail: reason ? `reason: ${reason}` : null }
}

/**
 * Codex TurnError 的结构化信息（notice.error）：codexErrorInfo 的类型名（协议里是 camelCase，如 contextWindowExceeded）当错误代码，带 HTTP 状态码的取出来；
 * 归类走协议里的同一张代码表，没有可用信息时 undefined
 */
export function turnNoticeError(raw: unknown, text: string): NoticeError | undefined {
  const info = object(raw).codexErrorInfo
  let code: string | undefined, status: number | undefined
  if (typeof info === 'string' && info) code = info
  else if (info && typeof info === 'object') {
    const [kind, value] = Object.entries(info as Record<string, unknown>)[0] ?? []
    code = kind || undefined
    const http = object(value).httpStatusCode
    if (typeof http === 'number') status = http
  }
  return noticeErrorOf({ code, status, text })
}

/**
 * 「仍要执行」要的是核心事件（snake_case，source: unified_exec），不是通知的格式（docs/ui/codex-auto-review.md）。
 * 用 Codex 0.166.0 实测过命令这一种；其它动作按同样规则转
 */
export function denialEvent(params: Message): Message {
  const snake = (text: string): string => text.replace(/[A-Z]/g, c => '_' + c.toLowerCase())
  const review = object(params.review)
  return {
    id: params.reviewId,
    target_item_id: params.targetItemId ?? null,
    turn_id: params.turnId,
    status: 'denied',
    risk_level: review.riskLevel ?? null,
    user_authorization: review.userAuthorization ?? null,
    rationale: review.rationale ?? null,
    decision_source: params.decisionSource ?? null,
    action: Object.fromEntries(
      Object.entries(object(params.action)).map(([key, value]) => [
        snake(key),
        (key === 'type' || key === 'source') && typeof value === 'string' ? snake(value) : value,
      ]),
    ),
  }
}

/** extraDirs：项目的附加文件夹，和工作目录一样可写（docs/ui/multi-root-projects.md §3.3） */
export function codexPermission(mode: string, cwd?: string, extraDirs: readonly string[] = []): Message {
  return mode === 'full'
    ? { approvalPolicy: 'never', sandboxPolicy: { type: 'dangerFullAccess' } }
    : mode === 'plan'
      ? { approvalPolicy: 'on-request', sandboxPolicy: { type: 'readOnly', networkAccess: false } }
      : {
          approvalPolicy: mode === 'ask' ? 'untrusted' : 'on-request',
          sandboxPolicy: {
            type: 'workspaceWrite',
            writableRoots: cwd ? [cwd, ...extraDirs] : [],
            networkAccess: false,
            excludeTmpdirEnvVar: false,
            excludeSlashTmp: false,
          },
        }
}
type Approval = { id: string | number; method: string; params: Message; request: ApprovalRequest }
export function tomlValue(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(tomlValue).join(', ') + ']'
  if (value && typeof value === 'object')
    return (
      '{ ' +
      Object.entries(value)
        .filter(([, v]) => v !== undefined && v !== null)
        .map(([key, v]) => JSON.stringify(key) + ' = ' + tomlValue(v))
        .join(', ') +
      ' }'
    )
  return JSON.stringify(value)
}
/**
 * 起 Codex 时像素星空自己加的配置（界面进程和终端模式共用，docs/ui/tui-toggle.md §5.2）：
 * args 是用户追加的参数加上 -c 列表（不含子命令），env 是改好的环境（不改入参）
 */
export async function codexLaunchConfig(
  record: SessionRecord,
  baseEnv: NodeJS.ProcessEnv,
  ctx: Pick<SessionContext, 'maxRetries' | 'extensions'>,
  options: Partial<Pick<CodexLaunchOptions, 'askQuestions'>> &
    Pick<
      CodexLaunchOptions,
      | 'args'
      | 'defaultModel'
      | 'contextWindows'
      | 'autoCompactPct'
      | 'autoCompactTokens'
      | 'knownWindows'
      | 'modelCatalog'
      | 'subagentModel'
      | 'subagentEffort'
      | 'subagentOff'
      | 'subagentFollowAdvisor'
      | 'subagentAdvisor'
      | 'ownModels'
      | 'autoReviewModel'
    >,
  askFlag: boolean,
): Promise<{
  args: string[]
  env: NodeJS.ProcessEnv
  /** 经本机网关时的 provider 名（pixelsky / pixelsky-custom），不经网关为 null */
  gatewayProvider: string | null
  ownAskFlag: boolean
  windowOverridden: boolean
  /** 经网关时这条线路的模型（宿主没给时是空表）；不经网关为 null */
  routeModels: string[] | null
  /** 设置里指定的子智能体模型这条线路里没有、没带上：会话里提示一行 */
  subagentSkipped: string | null
  /** 生成的模型目录写了能听音频：只有这时音频才直接发，否则 Codex 会换成「audio content omitted」 */
  audio: boolean
}> {
  const environment = { ...baseEnv },
    // 用户追加的参数放在像素星空自己的 -c 前面：同一个配置项写两次时后写的生效
    args = [...(options.args ?? [])]
  const config = (key: string, value: unknown): void => {
    args.push('-c', `${key}=${tomlValue(value)}`)
  }
  // 平台和自定义 API 都经本机网关；provider 名分开，Codex 按 provider 存的状态互不串
  const gatewayProvider = record.platform ? 'pixelsky' : record.provider ? 'pixelsky-custom' : null
  if (gatewayProvider) {
    const base = environment.PIXELSKY_CODEX_BASE_URL
    if (!base || !environment.PIXELSKY_CODEX_TOKEN) throw new Error('Codex gateway is unavailable')
    const p = `model_providers.${gatewayProvider}`
    config('model_provider', gatewayProvider)
    config(`${p}.name`, record.platform ? 'Pixel Starry Sky' : 'Custom API')
    config(`${p}.base_url`, base)
    config(`${p}.wire_api`, 'responses')
    config(`${p}.env_key`, 'PIXELSKY_CODEX_TOKEN')
    config(`${p}.requires_openai_auth`, false)
    config(`${p}.supports_websockets`, false)
  }
  // 经网关时这条线路有哪些模型（宿主带来，docs/ui/codex-subagent-model.md §10）；只给我们自己核对用，不传给 Codex
  const routeModels = gatewayProvider ? (parseRouteModels(environment[CODEX_ROUTE_MODELS_ENV]) ?? []) : null
  delete environment[CODEX_ROUTE_MODELS_ENV]
  // 能不能看图、听音频（宿主带来）：自定义 API 两样都按它；平台线路只读音频（分组的 audio_input），看图照旧按平台规则
  const input = record.provider || record.platform ? parseCodexInput(environment[CODEX_INPUT_ENV]) : {}
  delete environment[CODEX_INPUT_ENV]
  // 子智能体会用到、线路里也有的模型：补进经网关生成的目录
  const routeSubagents = routeModels ? codexSubagentModels(options).filter(m => routeModels.includes(m)) : undefined
  if (ctx.maxRetries !== null && ctx.maxRetries !== undefined) {
    const provider = gatewayProvider ?? string(environment.PIXELSKY_CODEX_PROVIDER)
    // 两层同时使用 N 会放大为 (N+1)² 次请求。自定义仅控制 HTTP
    // 请求层，禁用整条流重新发起；null 保留原生两层策略。
    if (provider) {
      config(`model_providers.${provider}.request_max_retries`, ctx.maxRetries)
      config(`model_providers.${provider}.stream_max_retries`, 0)
    }
  }
  Object.assign(environment, ctx.extensions?.env)
  if (ctx.extensions?.pathDirs.length) {
    const key = Object.keys(environment).find(k => k.toLowerCase() === 'path') ?? 'PATH'
    environment[key] = [...ctx.extensions.pathDirs, environment[key] ?? ''].join(delimiter)
  }
  const ext = ctx.extensions
  // 队友派来的活：不带用户 config.toml 里的 MCP（Codex 没有只用项目配置的开关，项目里的也一起清掉）
  if (ext?.strictMcp) config('mcp_servers', {})
  for (const [key, value] of Object.entries(ext?.codexConfig ?? {})) config(key, value)
  if (askFlag) config(`features.${DEFAULT_MODE_ASK}`, true)
  // 用户追加的参数 / 配置也开了同一个功能时警告不是我们的；config.toml 要等 config/read 才知道，警告可能先到，先按我们的算
  const ownAskFlag =
    askFlag &&
    !(options.args ?? []).some(arg => arg.includes(DEFAULT_MODE_ASK)) &&
    !JSON.stringify(ext?.codexConfig ?? {}).includes(DEFAULT_MODE_ASK)
  // 上下文窗口和自动压缩（GitHub #20）：放在用户追加的参数后面，同一项以设置为准
  const model = record.model ?? options.defaultModel?.() ?? null
  const context = codexContextConfig({
    record,
    model,
    windows: options.contextWindows,
    autoCompactPct: options.autoCompactPct,
    autoCompactTokens: options.autoCompactTokens,
    providerWindow: environment[CODEX_WINDOW_ENV],
    known: model ? options.knownWindows?.get(model) : null,
  })
  delete environment[CODEX_WINDOW_ENV]
  if (context.window) config('model_context_window', context.window)
  // 经网关（云端线路、自定义 API）或自有配置下未收录的 GPT-6+ / 自定义 provider：
  // 1. 网关会话不拉 OpenAI 远程目录，按「允许中途向我提问」补齐 send_user_message_async，放行 request_user_input_async；
  // 2. 自有配置下若指定了未收录的新 GPT-6+ 型号或自定义 provider，也按需补齐目录（已收录型号与普通自有会话返回 null 不带参数）
  const asyncAsk = options.askQuestions !== false
  let audio = false
  const needsOwnAsync = !gatewayProvider && !!model && asyncAsk && /^gpt-[6-9](?:[.-]|$)/i.test(model)
  // 自己登录、模型能听（GPT-6.3+ 等）：目录里补上 audio，音频才直接发（docs/ui/codex-audio-input.md §2）
  const ownAudio = !gatewayProvider && !record.provider && !record.platform && !!model && autoAudioInput(model)
  if (
    (gatewayProvider || needsOwnAsync || ownAudio) &&
    model &&
    options.modelCatalog &&
    !(options.args ?? []).some(arg => arg.includes('model_catalog_json'))
  ) {
    const reviewModel = gatewayProvider ? options.autoReviewModel || null : null
    const extras: CatalogExtras = record.platform
      ? {
          ultrafast: platformUltrafastModel(model),
          images: autoImageInput(model, 'responses').images,
          reviewModel,
          asyncAsk,
          extraModels: routeSubagents,
          ...(input.audio ? { audio: true } : {}),
        }
      : {
          ...(reviewModel ? { reviewModel } : {}),
          asyncAsk,
          extraModels: routeSubagents,
          ...input,
          ...(ownAudio ? { audio: true } : {}),
          // 自己登录：以刷新后的模型表为底，不盖掉远程下发的模型和档位（docs/ui/persistent-effort.md §8）
          ...(gatewayProvider ? {} : { live: true }),
        }
    const file = await options.modelCatalog(model, context.window, pixelAutoWindow(model), extras).catch(() => null)
    if (file) config('model_catalog_json', file)
    audio = !!file && extras.audio === true
  }
  if (context.limit) config('model_auto_compact_token_limit', context.limit)
  // 子智能体的默认模型 / 强度：Codex 0.166 的 agents.default_subagent_*（自带模型的角色如 explorer 不受影响）。
  // 经平台线路 / 自定义接口时按线路的模型表核对（docs/ui/codex-subagent-model.md §10）：线路里没有就不带，跟着主会话
  let subagentSkipped: string | null = null
  // 会话自己设过子代理（输入框上方的按钮）时用它的，也不再跟 Agnes
  const subagent = effectiveSubagent(record.subagent, options)
  if (subagent.off) config('features.multi_agent', false)
  else if (record.subagent || !options.subagentFollowAdvisor) {
    const sub = subagent.model
    // 自有登录：目录读到了才核对（设置页的下拉合并了平台、自定义接口的模型，可能选到自有目录里没有的）
    const own = gatewayProvider ? null : options.ownModels?.()
    if (sub && ((routeModels && !routeModels.includes(sub)) || (own?.length && !own.includes(sub))))
      subagentSkipped = sub
    else {
      if (sub) config('agents.default_subagent_model', sub)
      if (subagent.effort) config('agents.default_subagent_reasoning_effort', subagent.effort)
    }
  }
  return {
    args,
    env: environment,
    gatewayProvider,
    ownAskFlag,
    windowOverridden: !!context.window,
    routeModels,
    subagentSkipped,
    audio,
  }
}

type Speed = 'off' | 'fast' | 'ultrafast'
const speedOf = (s: Pick<SessionSettings, 'fast' | 'ultrafast'>): Speed =>
  !s.fast ? 'off' : s.ultrafast ? 'ultrafast' : 'fast'

export class CodexSession implements EngineSession {
  private dispatchBridge?: Awaited<ReturnType<typeof startDispatchBridge>>
  private dispatchMode?: DispatchMode
  /** 起派遣组件时没成功的原因（docs/ui/codex-subagent-model.md §11） */
  private dispatchSetupIssue: AgnesIssue | null = null
  /** 这次起进程时把指向别处的旧登记换成了当前位置：下一轮开始时在对话里说一行 */
  private dispatchReplaced: string | null = null
  /** 最近一次检查的结果，跟着 flags 报给界面（输入框旁小灰标、设置卡状态行） */
  private agnes: { at: number; issue: AgnesIssue | null } | null = null
  private dispatchAbort = new AbortController()

  private async evaluateDispatch(input: DispatchRequest, signal: AbortSignal): Promise<DispatchDecision> {
    const settings = this.options.currentSubagentAdvisor
      ? this.options.currentSubagentAdvisor()
      : this.options.subagentAdvisor
    const mode = this.dispatchMode
    const catalog = this.catalog?.models ?? []
    const ids = this.workerModels()
    if (
      !this.active ||
      this.closed ||
      input.threadId !== this.threadId ||
      input.turnId !== this.nativeTurnId ||
      !settings?.dispatchMode ||
      settings.dispatchMode !== mode ||
      !this.dispatchRouteOk()
    )
      return { reason: 'Agnes could not match the dispatch to an active managed Codex turn.' }
    if (!hasConfiguredSubagent(settings, ids)) return { reason: 'Agnes has no available configured worker model.' }
    if (signal.aborted || this.dispatchAbort.signal.aborted) return { reason: 'Agnes evaluation was canceled.' }
    const decision = (model: string, effort: string | null | undefined): DispatchDecision => {
      const marker = mode === 'force' ? randomUUID() : undefined
      if (marker) this.translator.registerAgnesDispatch(marker, model)
      return { model, ...(effort ? { effort } : {}), ...(marker ? { marker } : {}) }
    }
    // 没选评估模型，或经平台线路 / 自定义接口（不花线路额度，D381）：按本机规则
    if (!settings.evaluator || !this.evaluatorRouteOk()) {
      const difficulty = localDifficulty(input.task, false)
      const model = selectedAdvisorModel(difficulty, settings, ids)
      if (!model) return { reason: 'Agnes has no configured model for this task difficulty.' }
      const effort = agnesEffort(
        catalog.find(candidate => candidate.id === model),
        difficulty,
      )
      return decision(model, effort)
    }
    const evaluation = this.options.evaluateSubagent
    if (!evaluation || !ids.includes(settings.evaluator))
      return { reason: 'Agnes has no available evaluator for this session.' }
    const combined = AbortSignal.any([signal, this.dispatchAbort.signal])
    if (settings.evaluatorPicksModel) await this.options.advisorPublicMetadata?.refresh()
    if (combined.aborted || this.nativeTurnId !== input.turnId)
      return { reason: 'Agnes canceled evaluation because the parent turn ended.' }
    const candidates = settings.evaluatorPicksModel
      ? advisorCandidates(settings, ids, this.options.modelDetails?.(), this.options.advisorPublicMetadata)
      : []
    let reason = 'Agnes did not return a recommendation.'
    const estimate = await evaluateAdvisor(
      settings.evaluator,
      input.task,
      evaluation,
      candidates,
      12_000,
      combined,
      failure => {
        reason = ADVISOR_FAILURE_TEXT[failure]
      },
    )
    if (!estimate || combined.aborted) return { reason }
    const current = this.options.currentSubagentAdvisor
      ? this.options.currentSubagentAdvisor()
      : this.options.subagentAdvisor
    if (JSON.stringify(current) !== JSON.stringify(settings))
      return { reason: 'Agnes configuration changed during evaluation.' }
    const model = selectedAdvisorModel(estimate.difficulty, settings, ids, estimate.model)
    if (!model) return { reason: 'Agnes has no recommendation for this specific task.' }
    const effort = agnesEffort(
      catalog.find(candidate => candidate.id === model),
      estimate.difficulty,
    )
    return decision(model, effort)
  }

  private proc: CodexProcess | null = null
  /** 进程还活着（宿主查某个账号目录还有没有人在用） */
  get processAlive(): boolean {
    return !!this.proc?.alive
  }
  /** 会话里的 MCP 服务器（mcpServerStatus/list），docs/ui/connectors.md；构造时建 */
  private mcpReporter!: McpReporter
  /** 启动状态推送（mcpServer/startupStatus/updated）记下的每个服务器的状态 */
  private readonly mcpStartup = new Map<string, { status: string; error?: string }>()
  private mcpTimer: ReturnType<typeof setTimeout> | null = null
  /** mcpServerStatus/list 上次报的名字（Codex 里的，没去后缀） */
  private mcpNames = new Set<string>()
  /** 当前进程启动时是不是走本机网关：额度的来源按它判断，不读当前记录（换通道要等下一条消息才换进程） */
  private procViaGateway = false
  /** 经网关时这条线路的模型（codexLaunchConfig 的 routeModels）；自有为 null */
  private routeModels: string[] | null = null
  /** 这个进程的模型目录里能听音频的模型（codexLaunchConfig 只给启动时的模型补 audio）；null 是都听不了 */
  private hearsAudio: string | null = null
  /** 指定的子智能体模型这条线路里没有、没带上；subagentNotice 是已经提示过的那个 */
  private subagentSkipped: string | null = null
  private subagentNotice: string | null = null
  private opening: Promise<void> | null = null
  private closed = false
  private threadId: string | null = null
  /** 线程现在在 Codex 里的名字（syncThreadName 用来判断要不要改） */
  private threadName = ''
  /** 已经向 options.ownThread 登记的线程 id */
  private ownedThread: string | null = null
  /** 恢复线程失败、改开了新线程的英文提示：要等聊天注入之后才发（注入成功且宿主已经说过「记录不在了」就不发） */
  private resumeNotice: { text: string; detail: string } | null = null
  /** 原来的线程接不上、改开了新线程，还没把聊天补进去：Codex 报的原因 */
  private lost: string | null = null
  private nativeTurnId: string | null = null
  private readonly finishedTurns = new Set<string>()
  private active: {
    id: string
    started: number
    model: string
    baseline: ReturnType<typeof tokenCounts>
    calls: UsageCall[]
    errorStatus?: number
    usageSeen: boolean
    activity: boolean
    advisorAbort?: AbortController
    /** Codex 自己开的一轮（目标模式接着做），不是像素星空发的 */
    auto?: boolean
    /** 自己开的一轮已经告诉宿主了（turn_started） */
    announced?: boolean
  } | null = null
  /** 线程的目标（docs/ui/codex-goal.md）；没有为 null */
  private goalState: SessionGoal | null = null
  /** 这个 Codex 有没有目标模式（thread/goal/*）；null 是还没问过 */
  private goalSupported: boolean | null = null
  private readonly gen: GenTimer
  /** turn/start 发出去了还没回：这时到的 turn/started 是自己发起的，不当成 Codex 自己开的 */
  private startInFlight = false
  /** 跑着的这一轮里改了速度：下一轮才生效的值；没改或改回去了是 null */
  private speedNext: Speed | null = null
  /** 发消息时 Codex 自己开的一轮还在跑：这条消息接管它（这是那一轮的原生 id），run() 用 turn/steer 把消息送进去 */
  private adopting: string | null = null
  private settings: SessionSettings
  private catalog: EngineCatalog | null = null
  private readonly approvals = new Map<string, Approval>()
  private readonly guidance = new Map<
    string,
    { text: string; attachments: ImageAttachment[]; accepted: boolean; observed: boolean }
  >()
  private readonly earlyConsumed = new Set<string>()
  private skills: SkillCommand[] = []
  private skillsRevision = 0
  private visualDeadline = 0
  private visualReady?: () => void
  private totals = tokenCounts({})
  private last = tokenCounts({})
  /** 子智能体线程已经算过的累计（按线程，docs/ui/usage.md §14）：它们的用量不在主线程里，单独报 */
  private readonly childTotals = new Map<string, ReturnType<typeof tokenCounts>>()
  /** 还没记进哪一轮的子智能体用量：这一轮结束时并进去；这一轮已经结束才报的，记进下一轮 */
  private childModels: Record<string, ModelTurnUsage> = {}
  /** 在这个进程里有过动静的子线程：没动静就报的用量是恢复时补报的历史，只当基线（同主线程的 activity） */
  private readonly childActive = new Set<string>()
  private contextWindow: number | null = null
  private compacting = false
  /** 压缩发出去、turn/started 还没到时停止了：等它开始时补发 turn/interrupt */
  private stoppedCompaction = false
  private translator: CodexTranslator
  /** 派出过的子智能体：每轮换新翻译器也要保留 */
  private readonly agents = new Map<string, AgentRun>()
  /** 正在跑的输入预测（分叉出的线程）；新一轮开始、关会话时取消，结果按 gen 丢弃过期的 */
  private prediction: { thread: string | null; turn: string | null; gen: number; text: string } | null = null
  private predictionGen = 0
  private reportedError: string | null = null
  /** 这一轮被 Cloudflare 拦下了、已经让 Codex 停手：结束时按 FIREWALL_BLOCKED 报（宿主隔一会儿自动重发） */
  private blocked: { detail: string } | null = null
  /** 这一轮正显示着 Codex 的重连状态条（codexRetryState）：有新输出或一轮结束时清掉 */
  private retryShown = false
  /** 同一毫秒内的多条报错也要各自保留，id 不能只靠时间戳 */
  private noticeSeq = 0
  private ownReviewer = 'user'
  /** 这一轮因为连续被自动审核拦下要停了 */
  private reviewStopped = false
  /** 最近被拦下的审查（条目 id → 通知），「仍要执行」要原样带回去 */
  private denials = new Map<string, Message>()
  /** 启动时带了 model_context_window：报上来的窗口是设置的值，不记成 Codex 自己的 */
  private windowOverridden = false
  /** 线程当前沿用的协作模式（turn/start 成功带过的或恢复时报的）；null 是还没带过，线程用的是没有模式指令的 Default */
  private modeSent: 'plan' | 'default' | null = null
  /** 协作模式里最后带的模型和推理强度：它优先于 turn/start 外层的 model / effort，中途换了就要重新带 */
  private modeModel: string | null = null
  private modeEffort: string | null = null
  /** thread/start 报的模型：会话跟随引擎默认、目录也没写当前模型时，计划模式用它 */
  private threadModel: string | null = null
  /** thread/start 报的推理强度（含 config.toml 里的 model_reasoning_effort）：会话跟随引擎默认时带协作模式用它，不能带 null 冲掉 */
  private threadEffort: string | null = null
  /** 当前 Codex 进程带了 Default 模式提问开关：带了才给模型 Default 模式的提问指令 */
  private askFlag = false
  /** 开关是像素星空加的（用户自己的 config.toml / 参数没开）：警告里才去掉这一项 */
  private ownAskFlag = false
  /** Codex 因为开关起不来：之后重连也不再带 */
  private askFlagRejected = false
  /** 当前这次启动的 initialize 进度：只有 initialize 失败（进程起不来）才可能是开关引起的 */
  private startup: 'pending' | 'done' | 'failed' = 'pending'
  /** 停止后等待 turn/completed 的回调，finish() 时统一唤醒 */
  private turnWaiters: Array<() => void> = []

  constructor(
    private readonly launcher: Launcher,
    private readonly env: NodeJS.ProcessEnv,
    private readonly ctx: SessionContext,
    private readonly options: CodexLaunchOptions,
  ) {
    this.gen = ctx.genTimer ?? new GenTimer()
    this.settings = { ...ctx.record() }
    this.mcpReporter = new McpReporter(
      e => ctx.emit(e),
      ['reconnect', 'login'],
      () => this.listMcp(),
    )
    try {
      for (const agent of options.savedAgents?.() ?? []) this.agents.set(agent.id, agent)
    } catch {
      // 读不到以前的追踪不影响会话
    }
    this.translator = new CodexTranslator(
      event => this.ctx.emit(event),
      () => this.last.total || null,
      this.agents,
      this.ctx.record().cwd,
      this.options.askQuestions !== false,
    )
  }
  private async open(): Promise<void> {
    if (this.closed) throw new Error('Codex session is closed')
    if (this.threadId && this.proc?.alive) return
    if (this.opening) return this.opening
    this.opening = this.connect().finally(() => {
      this.opening = null
    })
    return this.opening
  }
  private async connect(): Promise<void> {
    try {
      return await this.connectOnce()
    } catch (error) {
      if (!ROUTING_TIMEOUT.test(describeError(error))) throw error
      // 这个进程还没发过消息，重来没有副作用
      log.warn('连接 ChatGPT 超时，重新启动 Codex 再试一次', { error: describeError(error) })
      if (this.closed) throw error
      return this.connectOnce().catch(retryError => {
        throw ROUTING_TIMEOUT.test(describeError(retryError)) ? new Error(ROUTING_TIMEOUT_TEXT) : retryError
      })
    }
  }
  private async connectOnce(): Promise<void> {
    const ask =
      this.options.askQuestions &&
      !this.askFlagRejected &&
      !this.options.askRejected?.() &&
      defaultModeAskSupported(this.options.version)
    if (!ask) return this.launch(false)
    try {
      return await this.launch(true)
    } catch (error) {
      // 开关让 Codex 起不来（以后改名 / 去掉了）：不带开关重试一次，之后也不再带，也不再带 Default 模式的协作模式；
      // 开关只是锦上添花，起得来之后的失败（线程、网络）和它无关，照常报错
      if (this.closed || this.startup !== 'failed') throw error
      this.askFlagRejected = true
      this.options.rejectAsk?.()
      return this.launch(false)
    }
  }
  private async launch(askFlag: boolean): Promise<void> {
    this.askFlag = askFlag
    this.startup = 'pending'
    const record = this.ctx.record()
    const launched = await codexLaunchConfig(record, this.env, this.ctx, this.options, askFlag)
    this.dispatchBridge?.close()
    this.dispatchBridge = undefined
    const advisor = this.options.currentSubagentAdvisor
      ? this.options.currentSubagentAdvisor()
      : this.options.subagentAdvisor
    // 经平台线路 / 自定义接口也起派遣钩子，候选按线路的模型表核对（docs/ui/codex-subagent-model.md §10）
    this.dispatchMode = advisor?.dispatchMode
    this.routeModels = launched.routeModels
    this.hearsAudio = launched.audio ? (record.model ?? this.options.defaultModel?.() ?? null) : null
    this.subagentSkipped = launched.subagentSkipped
    this.dispatchSetupIssue = null
    this.dispatchReplaced = null
    // Never enable a bridge using environment variables inherited from a different app/session.
    delete launched.env.PIXELSKY_AGNES_MODE
    delete launched.env.PIXELSKY_AGNES_URL
    delete launched.env.PIXELSKY_AGNES_AUTH
    if (this.dispatchMode) {
      try {
        if (this.options.dispatchBundle)
          this.dispatchReplaced = (
            await registerBundledDispatch(
              this.launcher,
              this.env,
              this.options.dispatchBundle,
              undefined,
              advisor?.replaceRegistration ?? null,
            )
          ).replaced
        if (this.closed) throw new Error('Codex session is closed')
        this.dispatchBridge = await startDispatchBridge((input, signal) => this.evaluateDispatch(input, signal))
        Object.assign(launched.env, this.dispatchBridge.env, { PIXELSKY_AGNES_MODE: this.dispatchMode })
      } catch (error) {
        if (this.closed) throw error
        this.dispatchSetupIssue =
          error instanceof AgnesForeignRegistration
            ? { kind: 'foreign', location: error.location }
            : { kind: 'setup', message: error instanceof Error ? error.message : describeError(error) }
      }
    }
    const localDispatch = this.dispatchBridge
    const environment = launched.env,
      args = ['app-server', '--listen', 'stdio://', ...launched.args]
    const ext = this.ctx.extensions,
      gatewayProvider = launched.gatewayProvider
    this.procViaGateway = !!gatewayProvider
    this.ownAskFlag = launched.ownAskFlag
    this.windowOverridden = launched.windowOverridden
    const proc = new CodexProcess(
      this.launcher,
      args,
      record.cwd,
      environment,
      {
        notification: (method, params) => this.notification(method, params),
        request: (id, method, params) => this.request(id, method, params),
        exit: (_code, tail) => {
          localDispatch?.close()
          // 带开关启动时在 initialize 前退出：connect() 会不带开关重试，不在这里结束这一轮
          if (this.proc !== proc || (askFlag && this.startup === 'pending')) return
          if (!this.closed && this.active) this.finish('failed', tail || 'Codex process exited')
          this.threadId = null
          this.setGoal(null, false)
          this.mcpStartup.clear()
          this.mcpReporter.stale()
          this.own(null)
        },
      },
      { purpose: 'session', sessionId: record.id },
    )
    this.proc = proc
    this.skills = []
    this.skillsRevision = 0
    this.visualDeadline = Date.now() + VISUALIZE_STARTUP_MS
    try {
      // 额外技能根、turn/start 的 collaborationMode（计划模式）都是实验字段，一律声明实验接口（docs/codex-engine.md §3.5）
      await proc.initialize(true).catch(error => {
        this.startup = 'failed'
        throw error
      })
      this.startup = 'done'
      if (ext?.skillRoots?.length) await proc.request('skills/extraRoots/set', { extraRoots: ext.skillRoots })
      const bound = record.subscription?.engine === 'codex' && !viaGateway(record)
      const { catalog, config } = await codexCatalog(proc, bound, record.cwd)
      this.catalog = catalog
      if (bound && (this.catalog.authType !== 'chatgpt' || this.catalog.currentProvider !== 'openai'))
        throw new Error('此对话绑定的 ChatGPT 账号不可用，请重新登录或切换账号')
      // 用户自己的 config.toml 也开了同一个功能：警告是他们的，不替他们去掉
      if (this.ownAskFlag && (await this.userEnabledAsk(proc))) this.ownAskFlag = false
      const requirements = await proc.request('configRequirements/read').catch(() => ({}))
      const allowed = array(object(object(requirements).requirements).allowedApprovalPolicies)
      const policy = codexPermission(this.settings.permissionMode)
      if (allowed.length && !allowed.includes(policy.approvalPolicy))
        throw new Error('Codex managed requirements prohibit this permission mode')
      // 用户自己在 config.toml 配的审查人：不是自动审核模式时用它，不替用户改掉
      const own = string(config.approvals_reviewer)
      this.ownReviewer = own === 'auto_review' || own === 'guardian_subagent' ? own : 'user'
      const modelProvider = gatewayProvider ?? (string(environment.PIXELSKY_CODEX_PROVIDER) || undefined)
      const threadParams = {
        ...this.reviewer(),
        cwd: record.cwd,
        // 显式带上来源：resume / fork 不带时 Codex 沿用线程自己存的来源，平台会话接以前用别的来源开的线程会绕过网关
        ...(modelProvider ? { modelProvider } : {}),
        // 线程参数会覆盖配置里的开发者指令。保留当前项目生效的原文，再追加目录和图片展示规则。
        developerInstructions: [
          string(config.developer_instructions),
          record.extraDirs?.length ? extraDirsNote(record.extraDirs) : '',
          IMAGES_PROMPT,
        ]
          .filter(Boolean)
          .join('\n\n'),
        ...(record.model ? { model: record.model } : {}),
        // 线程记着上次的档位：接上旧线程就要盖掉，不然压缩、目标模式的自动轮次还按旧的走
        ...this.serviceTier(),
        approvalPolicy: policy.approvalPolicy,
        sandbox:
          this.settings.permissionMode === 'full'
            ? 'danger-full-access'
            : this.settings.permissionMode === 'plan'
              ? 'read-only'
              : 'workspace-write',
      }
      let thread: Message,
        resumeFailed = false,
        rewindFailed = false
      /** 原来的线程接不上时 Codex 报的原因（写日志、放进提示的详情） */
      let lost: string | null = null
      if (record.engineSessionId) {
        let threadId = record.engineSessionId
        // 同一个线程的上一个会话进程还在关：等它退完（退出即放锁）
        const previous = closingThreads.get(threadId)
        if (previous) {
          const started = Date.now()
          let timer: NodeJS.Timeout | undefined
          await Promise.race([previous, new Promise(resolve => (timer = setTimeout(resolve, CLOSING_WAIT_MS)))])
          clearTimeout(timer)
          log.info('等上一个进程退完再接线程', { sessionId: record.id, threadId, waitedMs: Date.now() - started })
        }
        try {
          thread = await this.resumeThread(
            proc,
            threadId,
            threadParams,
            environment.CODEX_HOME || join(homedir(), '.codex'),
          )
        } catch (error) {
          // 进程已经退出说明是连接问题，照常报错
          if (!proc.alive) throw error
          // 另一个进程（例如终端里的 codex）正写着这个线程：改开新线程会丢上下文，报给界面让用户选
          if (ACTIVE_WRITER.test((error as Error).message))
            throw codedError('resume.live', { source: record.imported?.source ?? 'other' })
          // 新版 Codex 不让线程换 provider，换了额度来源就接不上（docs/codex-engine.md §15）：
          // 分叉到当前来源，上下文整条带过去、轮次 id 不变；线程找不到或已损坏时分叉也失败，再改用新线程
          try {
            thread = await forkToProvider(proc, record, threadParams)
            threadId = string(object(thread.thread).id)
            log.info('接不上原来的 Codex 线程，分叉到新线程接着聊', {
              threadId: record.engineSessionId,
              forked: threadId,
              reason: describeError(error),
            })
          } catch (forkError) {
            if (!proc.alive) throw forkError
            lost = `thread/resume: ${describeError(error)}`
            thread = await proc.request('thread/start', threadParams)
            resumeFailed = true
          }
        }
        // 回退：下次启动才真正截断（thread/revert 会改写记录），撤销回退因此还来得及
        if (record.pendingRewind && !resumeFailed)
          try {
            const target = revertTarget(await readCodexTurns(proc, threadId), record.pendingRewind)
            if (target === 'missing') throw new Error('Codex rewind point not found')
            if (target) await proc.request('thread/revert', { threadId, beforeTurnId: target })
          } catch (error) {
            if (!proc.alive) throw error
            // 找不到截断点或回退失败：不能带着没截断的上下文继续，改用新线程
            lost = `thread/revert: ${describeError(error)}`
            thread = await proc.request('thread/start', threadParams)
            rewindFailed = true
          }
      } else if (record.pendingFork)
        try {
          // 分叉：从原线程保留到 at 这一轮为止（含），新线程带同样的启动参数
          thread = await proc.request('thread/fork', {
            threadId: record.pendingFork.from,
            lastTurnId: record.pendingFork.at,
            ...threadParams,
          })
        } catch (error) {
          if (!proc.alive) throw error
          lost = `thread/fork: ${describeError(error)}`
          thread = await proc.request('thread/start', threadParams)
        }
      else thread = await proc.request('thread/start', threadParams)
      this.threadId = string(object(thread.thread).id)
      this.threadName = string(object(thread.thread).name)
      this.threadModel = string(thread.model) || null
      // 恢复的线程会报它实际的协作模式（新建的不报）：可能还停在计划模式（上次退出前选的计划），下一轮需要时切回 default
      const held = object(thread.collaborationMode),
        heldSettings = object(held.settings)
      this.threadEffort = string(thread.reasoningEffort) || string(heldSettings.reasoning_effort) || null
      // 没开提问时线程里的 default 不是这次要带的，但它的模型和强度仍优先于外层，记下来换了才会重新带
      const heldDefault = string(held.mode) === 'default' && !this.asks()
      this.modeSent = string(held.mode) === 'plan' ? 'plan' : heldDefault ? 'default' : null
      this.modeModel = heldDefault ? string(heldSettings.model) || null : null
      this.modeEffort = heldDefault ? string(heldSettings.reasoning_effort) || null : null
      if (!this.threadId) throw new Error('Codex did not return a thread ID')
      this.ctx.setEngineSessionId(this.threadId)
      this.own(this.threadId)
      this.syncThreadName()
      this.refreshMcpSoon(0)
      // 接不上原来的线程：记下原因；下一轮开始时（run()）请宿主把整段聊天注进新线程，注不了才发这里的提示
      if (lost) {
        log.warn('接不上原来的 Codex 线程，改开了新线程', { threadId: record.engineSessionId ?? null, reason: lost })
        this.lost = lost
        this.resumeNotice = {
          text: resumeFailed
            ? 'Could not resume the Codex thread; started a new thread (previous context was not carried over)'
            : rewindFailed
              ? 'Could not rewind the Codex thread to this message; started a new thread (previous context was not carried over)'
              : 'Could not fork the Codex thread; started a new thread (previous context was not carried over)',
          detail: lost,
        }
      }
      // 截断点已处理（成功或改成新线程）：清掉记录里的 pendingRewind / pendingFork
      if (record.pendingRewind) this.ctx.clearPendingRewind?.()
      if (record.pendingFork) this.ctx.clearPendingFork?.()
      this.emitFlags()
      await this.readGoal(proc)
      await this.refreshSkills(proc)
    } catch (error) {
      this.proc = null
      await proc.close()
      throw error
    }
  }

  private async refreshSkills(proc: CodexProcess): Promise<void> {
    const revision = ++this.skillsRevision
    const { cwd } = this.ctx.record()
    const roots = this.ctx.extensions?.skillRoots
    const skills = await proc
      .request('skills/list', {
        cwds: [cwd],
        forceReload: revision > 1 || !!roots?.length,
        ...(roots?.length ? { perCwdExtraUserRoots: { [cwd]: roots } } : {}),
      })
      .catch(() => null)
    if (this.closed || this.proc !== proc || !proc.alive || revision !== this.skillsRevision) return
    if (!skills && revision > 1) return
    const listed = array(object(skills).data).flatMap(raw => array(object(raw).skills).map(object))
    this.skills = listed.flatMap(skill => {
      return skill.enabled === false || !string(skill.name) || !string(skill.path)
        ? []
        : [
            {
              name: string(skill.name),
              description: string(skill.description),
              source: 'engine' as const,
              invocation: 'skill' as const,
              path: string(skill.path),
            },
          ]
    })
    // 已明确禁用的技能也不用等。
    if (listed.some(skill => skill.name === VISUALIZE_SKILL)) {
      this.visualDeadline = 0
      this.visualReady?.()
    }
    this.ctx.emit({
      type: 'commands',
      commands: [
        {
          name: 'compact',
          description: 'Summarize the conversation to free up context',
          source: 'engine',
          builtin: true,
          invocation: 'slash',
        },
        ...(this.goalSupported
          ? [
              {
                name: 'goal',
                description: 'Set a goal Codex keeps working toward (/goal pause · resume · clear)',
                source: 'engine' as const,
                builtin: true,
                invocation: 'slash' as const,
              },
            ]
          : []),
        ...this.skills,
      ],
    })
  }

  // 远程插件通常在首份清单之后才到。只在进程刚启动时等通知，缺少插件不拖慢后续消息。
  private async waitForVisualize(): Promise<void> {
    const remaining = this.visualDeadline - Date.now()
    if (remaining <= 0) return
    await new Promise<void>(resolve => {
      const done = () => {
        clearTimeout(timer)
        this.visualReady = undefined
        resolve()
      }
      const timer = setTimeout(done, remaining)
      this.visualReady = done
    })
  }
  /**
   * thread/resume；撞上 active writer 时后台查一次是谁占着（写日志），隔一会儿重试几次再把错误交出去
   */
  private async resumeThread(
    proc: CodexProcess,
    threadId: string,
    params: Message,
    codexHome: string,
  ): Promise<Message> {
    for (let attempt = 0; ; attempt++) {
      try {
        const thread = await proc.request('thread/resume', { threadId, ...params })
        if (attempt)
          log.info('线程刚才被占着，重试后接上了', { sessionId: this.ctx.record().id, threadId, attempts: attempt + 1 })
        return thread
      } catch (error) {
        if (!proc.alive || !ACTIVE_WRITER.test((error as Error).message)) throw error
        if (attempt === 0) {
          const sessionId = this.ctx.record().id
          void lockHolderReport(codexHome, threadId)
            .then(report =>
              log.warn('线程被占着', { sessionId, threadId, codexVersion: this.options.version ?? null, ...report }),
            )
            .catch(() => undefined)
        }
        const delay = resumeRetry.delaysMs[attempt]
        if (delay === undefined || this.closed) throw error
        await new Promise(resolve => setTimeout(resolve, delay))
        if (!proc.alive || this.closed) throw error
      }
    }
  }
  /**
   * 经网关的线程在 Codex 自己的列表里打不开：名字带上「[像素星空]」前缀，跟着会话标题改；
   * 改用自己的账号接着聊时去掉前缀。改名失败（老版本 Codex 没有这个接口）不影响对话
   */
  private syncThreadName(): void {
    const proc = this.proc,
      id = this.threadId
    if (!proc?.alive || !id) return
    const record = this.ctx.record()
    const name = codexThreadName(this.threadName, record.title, viaGateway(record))
    if (name === null) return
    // 先记下，同一个名字不重复发
    this.threadName = name
    void proc.request('thread/name/set', { threadId: id, name }).catch(() => {})
  }
  /** 登记 / 撤销这个会话占着的线程（换了线程先撤销旧的；null 是不再占着） */
  private own(id: string | null): void {
    if (this.ownedThread === id) return
    if (this.ownedThread) this.options.ownThread?.(this.ownedThread, false)
    this.ownedThread = id
    if (id) this.options.ownThread?.(id, true)
  }
  /** 线程会记住审查人，所以每次都明说：切回别的模式时不会留在自动审核 */
  private reviewer(): { approvalsReviewer: string } {
    return { approvalsReviewer: this.settings.permissionMode === 'auto' ? 'auto_review' : this.ownReviewer }
  }
  private warn(text: string): void {
    this.ctx.emit({
      type: 'item_completed',
      item: { kind: 'notice', id: `cx-review-${Date.now()}-${++this.noticeSeq}`, level: 'warn', text },
    })
  }
  /** 自动审核的通知（docs/ui/codex-auto-review.md） */
  private autoReview(params: Message): void {
    const review = codexReview(params.review),
      target = string(params.targetItemId)
    if (!review) return
    // 网络审查没有对应的条目，被拦下时单独说一声
    if (!target) {
      if (review.status === 'denied') this.warn(AUTO_REVIEW_TEXT.networkDenied)
      return
    }
    this.translator.review(target, review)
    if (review.status !== 'denied') return
    this.denials.set(target, params)
    if (this.denials.size > 10) this.denials.delete(this.denials.keys().next().value!)
  }
  /** 「仍要执行」：Codex 把同意带进下一轮，不会自己开始，也不跳过审查。记录没了（进程换过）时报错，宿主照常往下走 */
  async approveReview(itemId: string): Promise<void> {
    const target = itemId.replace(/^cx-/, ''),
      denial = this.denials.get(target)
    if (!denial || !this.proc?.alive || !this.threadId) throw new Error('没有这次拦下的记录')
    await this.proc.request('thread/approveGuardianDeniedAction', {
      threadId: this.threadId,
      event: denialEvent(denial),
    })
    this.denials.delete(target)
    const review = codexReview(denial.review)
    if (review) this.translator.review(target, { ...review, overridden: true })
  }
  /** 把恢复失败的英文提示发出去（只发一次） */
  private flushResumeNotice(): void {
    const notice = this.resumeNotice
    this.resumeNotice = null
    if (!notice) return
    this.ctx.emit({
      type: 'item_completed',
      item: {
        kind: 'notice',
        id: `cx-resume-${Date.now()}-${++this.noticeSeq}`,
        level: 'warn',
        text: notice.text,
        detail: notice.detail,
      },
    })
  }
  /** 给模型 Default 模式的提问指令：允许提问且 Codex 带着开关启动 */
  private asks(): boolean {
    return this.options.askQuestions && this.askFlag
  }
  /** 用户自己的配置层（config.toml 等，不含命令行 -c）是否开了 Default 模式提问；读不到按没开算 */
  private async userEnabledAsk(proc: CodexProcess): Promise<boolean> {
    const result = await proc.request('config/read', { includeLayers: true }).catch(() => ({}))
    return array(object(result).layers).some(raw => {
      const layer = object(raw)
      return (
        string(object(layer.name).type) !== 'sessionFlags' &&
        object(object(layer.config).features)[DEFAULT_MODE_ASK] === true
      )
    })
  }
  restartsForAudio(record: SessionRecord): boolean {
    if (!viaGateway(record) || !this.options.currentInput) return false
    // 比较线路设置，不用 hearsAudio：目录生成失败、用户另给目录时不能每条音频都重启。
    const before = parseCodexInput(this.env[CODEX_INPUT_ENV]).audio === true
    return before !== (parseCodexInput(this.options.currentInput(record)).audio === true)
  }
  private input(
    text: string,
    attachments: ImageAttachment[],
    audio: readonly FileAttachment[] = [],
    visualAnswers = false,
  ): Message[] {
    // 线路不支持音频或目录生成失败：按普通文件写进正文，模型至少知道有这个文件
    // 中途换了别的模型（不重启进程）：目录里它没有 audio，直接发会被换成「audio content omitted」
    const current = this.settings?.model
    if ((!this.hearsAudio || (current && current !== this.hearsAudio)) && audio.length) {
      text = messageWithFiles(text, [...audio])
      audio = []
    }
    // 在合并摘要和文字交接拼好后才加技能前缀。只改发给 Codex 的这份，仍走手动技能的输入协议。
    const manual = explicitSkill(text)
    const name = manual ?? (visualAnswers ? VISUALIZE_SKILL : undefined)
    const skill = this.skills.find(s => s.name === name)
    if (visualAnswers && !manual) text = skill ? `$${skill.name} ${text}` : `${text}\n\n${VISUAL_ANSWERS}`
    const input: Message[] = text ? [{ type: 'text', text, text_elements: [] }] : []
    for (const image of attachments)
      input.push({ type: 'image', url: `data:${image.mediaType};base64,${image.dataBase64}` })
    // 音频：Codex 自己读文件编成 input_audio（docs/ui/codex-audio-input.md §1）
    for (const file of audio) input.push({ type: 'localAudio', path: file.path! })
    if (skill?.path) input.push({ type: 'skill', name: skill.name, path: skill.path })
    return input
  }
  send(
    text: string,
    turnId: string,
    userItemId: string,
    attachments: ImageAttachment[] = [],
    seed?: ChatSeed,
    _handoffImages?: ImageAttachment[],
    audio: FileAttachment[] = [],
  ): void {
    this.cancelPrediction()
    if (this.active?.auto && this.nativeTurnId) {
      // 目标模式下 Codex 自己开的一轮还在跑（宿主派发这条时它刚开始）：这条消息接管那一轮，不另报它的结束
      // （宿主的「一轮结束」不分是哪一轮，会把这条当成做完）；翻译器和用量起点沿用，run() 再把消息送进那一轮
      this.active.id = turnId
      this.active.auto = false
      this.active.announced = true
      this.adopting = this.nativeTurnId
      this.reportedError = null
      this.blocked = null
      const active = this.active
      void this.run(text, userItemId, attachments, seed, audio).catch(error => {
        if (this.active === active) this.finish('failed', (error as Error).message)
      })
      return
    }
    if (this.active) {
      this.ctx.emit({ type: 'turn_completed', turnId, outcome: 'failed', error: 'Codex turn already running' })
      return
    }
    this.startActive(turnId)
    this.nativeTurnId = null
    // 上次停掉的压缩一直没报 turn/started：不能把这一轮的当成它去中断
    this.stoppedCompaction = false
    const active = this.active
    void this.run(text, userItemId, attachments, seed, audio).catch(error => {
      if (this.active === active) this.finish('failed', (error as Error).message)
    })
  }
  /** 开一轮（自己发的、Codex 自己开的都走这里）：新的翻译器、用量起点 */
  /**
   * 输出时间（docs/ui/usage-learn.md §1.1）：从开始思考或说话量到这次请求的用量报告。
   * 命令执行的条目不起表，不然算上跑工具的时间
   */
  private startGen(): void {
    if (!this.gen.running) this.gen.begin(this.active?.model)
  }

  private startActive(turnId: string): void {
    this.reviewStopped = false
    this.gen.reset()
    this.active = {
      id: turnId,
      started: Date.now(),
      model: this.settings.model ?? this.catalog?.currentModel ?? '',
      baseline: { ...this.totals },
      calls: [],
      usageSeen: false,
      activity: false,
    }
    this.translator = new CodexTranslator(
      event => this.ctx.emit(event),
      () => this.last.total || null,
      this.agents,
      this.ctx.record().cwd,
      this.options.askQuestions !== false,
    )
    this.reportedError = null
    this.blocked = null
    this.retryShown = false
  }
  private async run(
    text: string,
    userItemId: string,
    attachments: ImageAttachment[],
    given?: ChatSeed,
    audio: FileAttachment[] = [],
  ): Promise<void> {
    let replay = given
    const active = this.active
    const visualAnswers = this.ctx.record().visualAnswers === true
    await this.open()
    if ((visualAnswers || explicitSkill(text) === VISUALIZE_SKILL) && this.active === active && !this.closed)
      await this.waitForVisualize()
    if (!this.active || this.active !== active || this.closed) return
    // 目标模式的命令：不发给模型（docs/ui/codex-goal.md §2）
    const goal = parseGoalCommand(text)
    if (goal) return this.runGoal(goal, active, userItemId, attachments)
    if (this.adopting) {
      const native = this.adopting
      let joined = false
      try {
        const result = await this.proc!.request('turn/steer', {
          threadId: this.threadId,
          expectedTurnId: native,
          clientUserMessageId: userItemId,
          input: this.input(text, attachments, audio, visualAnswers),
        })
        joined = string(result.turnId) === native && this.nativeTurnId === native
      } catch (error) {
        log.info('消息没能接进 Codex 自己开的一轮，等它结束后另开一轮', { error: describeError(error) })
      }
      if (joined) {
        this.adopting = null
        if (this.active === active)
          this.ctx.emit({ type: 'input_ack', id: userItemId, state: 'consumed', mode: 'normal' })
        return
      }
      // 没接上：等那一轮结束（它的结束不算这条消息的结束，见 notification），再照常开一轮
      while (this.nativeTurnId === native && this.active === active && !this.closed)
        await new Promise(resolve => setTimeout(resolve, 100))
      this.adopting = null
      if (this.active !== active || this.closed) return
    }
    const modelId = this.settings.model ?? this.catalog?.currentModel ?? null
    const selected = this.catalog?.models?.find(m => m.id === modelId)
    this.active.baseline = { ...this.totals }
    const sees = codexModelSees(this.catalog, modelId, !!this.ctx.record().platform)
    // 原来的线程接不上、新线程是空的：请宿主把这一轮之前的整段聊天做成回放（包含这一轮原本的 seed），注进新线程
    // 「已带过去」的提示等真的送进去（或改成文字交接）时才发；/compact 注不进去时不发，this.lost 留着下一轮再补
    let lostNotice: Item | null = null
    const reason = this.lost
    if (reason !== null) {
      // 记录文件没了时宿主已经把整段聊天放进 given（recreated）并提示过，不用再要一遍
      const recovered = given?.recreated ? null : this.ctx.lostSeed?.(userItemId, sees)
      if (recovered) {
        replay = { ...recovered.seed, recreated: true }
        this.resumeNotice = null
        const notice = recovered.notice
        lostNotice =
          notice.kind === 'notice'
            ? { ...notice, detail: [reason, notice.detail].filter(Boolean).join('\n\n') }
            : notice
      } else this.lost = null
    }
    const carried = (): void => {
      this.lost = null
      if (lostNotice) this.ctx.emit({ type: 'item_completed', item: lostNotice })
      lostNotice = null
    }
    if (attachments.length && !sees) throw new Error('This Codex model does not support images')
    if (this.settings.effort && selected && !selected.efforts.includes(this.settings.effort))
      throw new Error('This Codex model does not support the selected effort')
    this.active.model = this.settings.model ?? this.catalog?.currentModel ?? 'Codex'
    if (text === '/compact') {
      // 原来的线程接不上、新线程是空的：先把之前的聊天注进去再压缩，压缩出的摘要才有内容
      if (lostNotice && replay) {
        if (!(await this.injectSeed(replay, sees, true))) {
          // 注不进去，/compact 又不能在前面加文字交接：这次不压缩，游标清空，下一条普通消息把聊天带过去
          this.ctx.forgetSeen?.()
          this.ctx.emit({
            type: 'item_completed',
            item: {
              kind: 'notice',
              id: `cx-resume-${Date.now()}-${++this.noticeSeq}`,
              level: 'warn',
              text: NATIVE_TEXT.compactSkipped('Codex'),
              detail: reason,
            },
          })
          if (this.active === active) this.finish('completed', null)
          return
        }
        carried()
        // 注入期间已经停止（本地已结束）：不再开始压缩
        if (this.active !== active || this.closed) return
      }
      this.compacting = true
      this.ctx.emit({
        type: 'context',
        context: {
          model: this.active.model,
          used: this.last.total || null,
          window: null,
          input: null,
          cacheRead: null,
          cacheWrite: null,
          output: null,
          observedAt: Date.now(),
          source: 'request',
          stale: true,
          compacting: true,
          diagnostic: null,
          diagnosticStale: true,
        },
      })
      this.flushResumeNotice()
      try {
        await this.proc!.request('thread/compact/start', { threadId: this.threadId })
      } catch (error) {
        // 没开始压缩：停止时记下的补发中断用不上了
        this.stoppedCompaction = false
        throw error
      }
    } else {
      // 跨引擎接力：别的引擎期间的聊天先注入线程；注入不了就把交接材料加在消息前面
      carried()
      const seed = replay
      const injected = !seed || (await this.injectSeed(seed, sees))
      // 线程记录没了、宿主已经把整段聊天写进新线程并说过一句：不再重复报「没能恢复」；注入失败照旧报
      if (injected && seed?.recreated) this.resumeNotice = null
      else this.flushResumeNotice()
      const body = injected ? text : `${seed.fallback}\n\n${text}`
      // 退回文字交接时，材料里说明过的更早消息的图片排在消息自己的图片前面；模型不能看图就不带
      const images = !injected && sees ? [...(seed.fallbackImages ?? []), ...attachments] : attachments
      // 模型不能看图：host 以为带上的图片被丢掉了，告诉用户
      if (seed && !sees) this.droppedImages(injected ? seedImageCount(seed) : (seed.fallbackImages?.length ?? 0))
      if (!this.active || this.active !== active || this.closed) return
      const currentAdvisor = () =>
        this.options.currentSubagentAdvisor ? this.options.currentSubagentAdvisor() : this.options.subagentAdvisor
      const advisor = currentAdvisor()
      const catalog = this.catalog?.models ?? []
      const available = this.workerModels()
      const follows = () =>
        (this.options.currentSubagentFollowAdvisor?.() ?? this.options.subagentFollowAdvisor) === true
      const routeSupportsAdvice = this.dispatchRouteOk()
      const evaluatorOk = this.evaluatorRouteOk()
      const workerConfigured = advisor && hasConfiguredSubagent(advisor, available)
      // 指定的子智能体模型这条线路里没有：同一个会话说一次（docs/ui/codex-subagent-model.md §10）
      const skipped = this.subagentSkipped
      if (skipped && this.subagentNotice !== skipped) {
        this.subagentNotice = skipped
        this.ctx.emit({
          type: 'item_completed',
          item: {
            kind: 'notice',
            id: `cx-subagent-${Date.now()}-${++this.noticeSeq}`,
            level: 'info',
            text: `子智能体模型 ${skipped} 不在这条线路里，这个会话的子智能体跟着主会话（${active.model ?? this.ctx.record().model ?? 'Codex'}）。可以到 设置 › 本机引擎 › Codex 改。`,
            detail: null,
          },
        })
      }
      if (advisor?.dispatchMode) {
        const mode = advisor.dispatchMode
        let issue: AgnesIssue | null = this.dispatchSetupIssue
        if (!routeSupportsAdvice) issue = { kind: 'route' }
        else if (this.dispatchMode !== mode) issue = { kind: 'settings' }
        else if (!issue) {
          const hooks = this.dispatchBridge
            ? await this.proc!.request('hooks/list', { threadId: this.threadId }, 2_000).catch(() => null)
            : null
          if (!trustedDispatchHook(hooks)) issue = { kind: 'hooks' }
        }
        if (this.active !== active || this.closed) return
        // 强制档也记下（设置卡看得到原因），再报错停下
        if (issue && mode === 'force') {
          this.agnes = { at: Date.now(), issue }
          this.emitFlags()
          throw new Error(
            `Agnes 强制派遣没启动：${agnesIssueText(issue)}。到「设置 › Agnes」可以处理，或先切回「建议」档。`,
          )
        }
        const replaced = this.dispatchReplaced
        this.dispatchReplaced = null
        if (replaced)
          this.ctx.emit({
            type: 'item_completed',
            item: {
              kind: 'notice',
              id: `cx-agnes-${Date.now()}-${++this.noticeSeq}`,
              level: 'info',
              text: `Agnes 组件原来登记在另一个位置（${replaced}），已改用当前安装的。`,
              detail: null,
            },
          })
        // 「建议」档没用上不进对话（Codex 照常干活）：记成状态，界面在输入框旁和设置卡上显示（§11.5）
        if (issue && JSON.stringify(issue) !== JSON.stringify(this.agnes?.issue ?? null))
          log.warn('Agnes 派遣没用上', { threadId: this.threadId, reason: agnesIssueText(issue) })
        this.agnes = { at: Date.now(), issue }
        this.emitFlags()
      } else if (this.agnes) {
        // 关掉了 Agnes：清掉旧状态，输入框旁的小灰标跟着消失
        this.agnes = null
        this.emitFlags()
      }
      if (this.active !== active || this.closed) return
      let evaluatorStatus = !advisor?.evaluator
        ? '未选择评估模型'
        : !evaluatorOk
          ? '平台线路和自定义接口不用独立评估，按本机规则'
          : !available.includes(advisor.evaluator)
            ? '当前 Codex 目录找不到所选评估模型'
            : attachments.length
              ? '带附件的消息不发送给独立评估模型'
              : !routeSupportsAdvice
                ? '当前线路不支持独立评估'
                : '评估未返回有效结果'
      let advice: string | null = null
      let recommendation: string | null = null
      let sent = false
      let attribution: AgnesAttribution | undefined
      if (advisor && !advisor.dispatchMode && workerConfigured && text.trim() && !text.trimStart().startsWith('/')) {
        const isCurrent = (latest: ReturnType<typeof currentAdvisor>) =>
          !!latest &&
          latest.evaluator === advisor.evaluator &&
          latest.evaluatorPicksModel === advisor.evaluatorPicksModel &&
          latest.models.length === advisor.models.length &&
          latest.models.every((model, index) => model === advisor.models[index]) &&
          (latest.extraModels?.length ?? 0) === (advisor.extraModels?.length ?? 0) &&
          (latest.extraModels ?? []).every((model, index) => model === advisor.extraModels?.[index])
        const localTier = localDifficulty(text, attachments.length > 0)
        let estimate: Awaited<ReturnType<typeof evaluateAdvisor>> = null
        const evaluate = this.options.evaluateSubagent
        // Keep custom/platform prompts on their chosen route, and don't send attachments to the assessor.
        if (
          !attachments.length &&
          evaluatorOk &&
          advisor.evaluator &&
          evaluate &&
          available.includes(advisor.evaluator)
        ) {
          if (advisor.evaluatorPicksModel) await this.options.advisorPublicMetadata?.refresh()
          if (this.active !== active || this.closed) return
          if (isCurrent(currentAdvisor())) {
            const abort = new AbortController()
            active.advisorAbort = abort
            try {
              estimate = await evaluateAdvisor(
                advisor.evaluator,
                text,
                evaluate,
                advisor.evaluatorPicksModel
                  ? advisorCandidates(
                      advisor,
                      available,
                      this.options.modelDetails?.(),
                      this.options.advisorPublicMetadata,
                    )
                  : [],
                12_000,
                abort.signal,
                reason => {
                  evaluatorStatus = ADVISOR_FAILURE_TEXT[reason]
                },
              )
              if (estimate) evaluatorStatus = `已完成评估（${advisor.evaluator}）`
            } finally {
              delete active.advisorAbort
            }
          }
        }
        if (this.active !== active || this.closed) return
        const latest = currentAdvisor()
        if (latest) {
          if (!isCurrent(latest)) {
            estimate = null
            evaluatorStatus = '评估期间设置已变更'
          } else if (estimate?.model === null) {
            evaluatorStatus += '，未推荐模型'
          }
          const follow = follows() && routeSupportsAdvice
          if (follow || !follows()) {
            recommendation = selectedAdvisorModel(estimate?.difficulty ?? localTier, latest, available, estimate?.model)
          }
          if (estimate && recommendation) attribution = { model: recommendation, marker: randomUUID() }
          advice =
            recommendation &&
            subagentAdvice(
              estimate?.difficulty ?? localTier,
              latest,
              available,
              estimate?.model,
              follow ? catalog : undefined,
              attribution?.marker,
            )
        }
      }
      if (advice) {
        try {
          await this.proc!.request(
            'thread/inject_items',
            {
              threadId: this.threadId,
              items: [
                {
                  type: 'message',
                  role: 'developer',
                  content: [
                    {
                      type: 'input_text',
                      text: `Applies only to the next user task; ignore for later turns. ${advice}`,
                    },
                  ],
                },
              ],
            },
            2_000,
          )
          sent = true
          if (recommendation && this.active === active && !this.closed)
            this.translator.setAgnesAttribution(attribution ?? { model: recommendation })
        } catch {
          // Unsupported native servers receive no advice rather than putting it into the user's message.
        }
        if (this.active !== active || this.closed) return
      }
      const follow = follows()
      if (
        !advisor?.dispatchMode &&
        (follow || advisor?.evaluator) &&
        text.trim() &&
        !text.trimStart().startsWith('/')
      ) {
        const reason = !currentAdvisor()
          ? '未开启 Agnes'
          : !workerConfigured
            ? '没有已配置且在当前目录中可用的候选模型'
            : follow && !routeSupportsAdvice
              ? '当前线路不支持 Agnes 跟随'
              : !recommendation
                ? `${evaluatorStatus}；本轮没有推荐模型`
                : !sent
                  ? `建议 ${recommendation} 未能交给主模型`
                  : null
        const fallback = reason !== null || !attribution
        const status = reason
          ? `已回退至 Codex 常规派遣（未发送 Agnes 建议）。原因：${reason}`
          : !attribution
            ? `已回退至本地规则。原因：${evaluatorStatus}；建议 ${recommendation}，已交给主模型，尚未确认采用`
            : `${evaluatorStatus}；评估建议 ${recommendation}，已交给主模型，尚未确认采用`
        this.ctx.emit({
          type: 'item_completed',
          item: {
            kind: 'notice',
            id: `cx-agnes-${Date.now()}-${++this.noticeSeq}`,
            level: fallback ? 'warn' : 'info',
            text: `Agnes：${status}`,
            detail: null,
          },
        })
      }
      const collab = this.collaboration()
      const tier = this.serviceTier()
      log.info('Codex 这一轮的服务档位', {
        threadId: this.threadId,
        model: this.settings.model,
        fast: this.settings.fast,
        ...tier,
      })
      this.startInFlight = true
      const result = await this.proc!.request('turn/start', {
        threadId: this.threadId,
        clientUserMessageId: userItemId,
        input: this.input(body, images, audio, visualAnswers),
        ...codexPermission(this.settings.permissionMode, this.ctx.record().cwd, this.ctx.record().extraDirs),
        ...this.reviewer(),
        ...(this.settings.model ? { model: this.settings.model } : {}),
        ...(this.settings.effort ? { effort: this.settings.effort } : {}),
        summary: this.settings.thinkingSummaries ? 'concise' : 'none',
        ...collab.params,
        ...tier,
      }).finally(() => {
        this.startInFlight = false
      })
      // turn/start 被拒绝时不记：Codex 那边没收到，下一轮要照样重带
      collab.commit()
      const turnId = string(object(result.turn).id)
      if (this.active === active) this.nativeTurnId = turnId || this.nativeTurnId
      else if (turnId) {
        // 开轮途中已经停止（本地已结束），原生那一轮可能仍在执行：补发中断，并丢弃它之后的事件
        this.markFinished(turnId)
        this.proc?.request('turn/interrupt', { threadId: this.threadId, turnId }).catch(() => {})
      }
      this.ctx.emit({ type: 'input_ack', id: userItemId, state: 'consumed', mode: 'normal' })
      if (this.active === active) await this.releaseGoal(text, userItemId)
    }
  }
  /**
   * 消息已经送进这一轮，目标改回进行中（轮次进行中改不会多开一轮，这一轮做完 Codex 接着做）：
   * - 关进程时暂停的（docs/ui/codex-goal.md §2.1）：目标还是那次暂停的样子（期间没在别处改过）
   * - 卡住了（§2.2）：你回的这条当成帮它解卡（Codex 只让用户恢复，模型自己改不回来）；
   *   断线重连自动发的「继续」、斜杠命令不算。你要它暂停的不动
   */
  private async releaseGoal(text: string, userItemId: string): Promise<void> {
    const held = this.ctx.record().goalHeldAt
    if (held != null) this.ctx.holdGoal?.(null)
    const goal = this.goalState
    if (!goal || !this.proc?.alive) return
    const unheld = held != null && goal.status === 'paused' && goal.updatedAt === held
    const unblock =
      goal.status === 'blocked' && !userItemId.includes('-reconnect-') && !text.trimStart().startsWith('/')
    if (!unheld && !unblock) return
    try {
      const next = await this.applyGoal(this.proc, { kind: 'resume' })
      if (unblock && next?.status === 'active') this.goalNotice(NATIVE_TEXT.goalUnblocked)
    } catch (error) {
      log.info('目标没能改回进行中', { error: describeError(error) })
    }
  }
  async update(patch: Partial<SessionSettings>): Promise<void> {
    const before = this.speedNext ?? speedOf(this.settings)
    const speedPatched = patch.fast !== undefined || patch.ultrafast !== undefined
    const speed = speedPatched
      ? speedOf({ fast: patch.fast ?? before !== 'off', ultrafast: patch.ultrafast ?? before === 'ultrafast' })
      : before
    if (this.active) {
      // 跑着的这一轮改不了档位：记下来告诉界面，下一轮才生效
      if (speedPatched) {
        this.speedNext = speed === speedOf(this.settings) ? null : speed
        if (speed !== before) this.syncTier(speed)
        if (this.catalog) this.emitFlags()
      }
      return
    }
    this.speedNext = null
    this.settings = { ...this.settings, ...patch }
    if (speed !== before) this.syncTier(speed)
    // 换模型、换线路后 Fast 能不能开跟着变；目录还没读到时等 open() 再报
    if (
      this.catalog &&
      (patch.model !== undefined || speedPatched || patch.platform !== undefined || patch.provider !== undefined)
    )
      this.emitFlags()
  }
  /** 当前模型开 Fast 用的服务档位 */
  private fastTier(): string | undefined {
    const id = this.settings.model ?? this.catalog?.currentModel ?? this.threadModel
    return this.catalog?.models?.find(m => m.id === id)?.fastTier
  }
  /**
   * Fast 不设门禁（docs/codex-engine.md §3.5，2026-10-17 用户要求）：开关什么时候都能开，拿不准支不支持时只提示原因
   * （fastBlocked 带原因、fastAvailable 仍是 true）；确认支持（自己的 openai 登录、模型有 Fast 档位）时 null。
   * - codex_no_tier：目录里这个模型没有 Fast 档位（实测 Codex 不会发给接口，开了也没效果）
   * - codex_unverified：走平台、自定义接口或自己配的 provider：档位会发出去，生不生效、怎么计费看上游
   */
  private ultrafastOk(): boolean {
    const id = this.settings.model ?? this.catalog?.currentModel ?? this.threadModel ?? null
    return codexUltrafastAllowed(this.ctx.record(), this.catalog, id)
  }
  /** 换模型或线路后用不了 Ultrafast：退回 Fast 并说一声，换回来不悄悄恢复 8 倍扣费 */
  private dropUltrafast(): void {
    // 账号类型没读到（authType 是 undefined）：这次按 Fast 发，但不改用户的设置
    if (!this.catalog || this.catalog.authType === undefined || this.ultrafastOk()) return
    const wanted = this.speedNext === 'ultrafast'
    if (!wanted && !this.settings.ultrafast) return
    if (wanted) this.speedNext = speedOf(this.settings) === 'fast' ? null : 'fast'
    this.settings = { ...this.settings, ultrafast: false }
    this.ctx.setUltrafast?.(false)
    this.syncTier(this.speedNext ?? speedOf(this.settings))
    this.ctx.emit({
      type: 'item_completed',
      item: {
        kind: 'notice',
        id: `cx-ultrafast-${Date.now()}-${++this.noticeSeq}`,
        level: 'warn',
        text: ULTRAFAST_DROPPED,
        detail: null,
      },
    })
  }
  /** Agnes / 子智能体能用的模型：经平台线路 / 自定义接口时是这条线路的模型表，自有时是 Codex 报的目录 */
  private workerModels(): string[] {
    return this.routeModels ?? (this.catalog?.models ?? []).map(model => model.id)
  }
  /** 能不能用 Agnes 派遣：经网关（按线路的模型表核对）或自有的 OpenAI 登录；config.toml 里自己配的别家 provider 不知道有哪些模型 */
  private dispatchRouteOk(): boolean {
    return this.procViaGateway || (this.catalog?.currentProvider ?? 'openai') === 'openai'
  }
  /** 独立评估模型只在自有的 OpenAI 登录里用；经网关时按本机规则，不花线路额度（D381） */
  private evaluatorRouteOk(): boolean {
    return (
      !this.procViaGateway && !viaGateway(this.ctx.record()) && (this.catalog?.currentProvider ?? 'openai') === 'openai'
    )
  }
  private fastHint(): string | null {
    if (!this.fastTier()) return 'codex_no_tier'
    if (viaGateway(this.ctx.record()) || (this.catalog?.currentProvider ?? 'openai') !== 'openai')
      return 'codex_unverified'
    return null
  }
  private emitFlags(): void {
    this.dropUltrafast()
    const hint = this.fastHint()
    this.ctx.emit({
      type: 'flags',
      flags: {
        ...EMPTY_FLAGS,
        compactAvailable: true,
        contextAvailable: true,
        contextLive: true,
        steerAvailable: this.options.steeringValidated === true,
        fastAvailable: true,
        fastState: this.settings.fast ? 'on' : 'off',
        fastBlocked: hint,
        fastPending: this.speedNext !== null,
        ultracodeAvailable: false,
        ...(this.agnes ? { agnes: this.agnes } : {}),
      },
    })
  }
  /**
   * 计划模式用 Codex 原生的计划协作模式（模型有提问工具 request_user_input）；它会一直沿用，
   * 所以从计划切到别的权限后要带一次 default 切回来。允许提问时 Default 模式也有这个工具，
   * 第一轮就带一次 default，模型才拿到 Default 模式「少问、只问可选问题」的指令。
   * 协作模式里的模型和推理强度优先于 turn/start 外层的 model / effort，所以带过之后中途换了模型或强度也要重新带，
   * 不然线程还按旧的跑。developer_instructions 为 null 时用 Codex 内置的指令。
   * 带过什么要等 turn/start 成功后才记（commit），被拒绝的下一轮照样重带
   */
  private collaboration(): { params: Message; commit: () => void } {
    const none = { params: {}, commit: () => {} }
    const mode = this.settings.permissionMode === 'plan' ? 'plan' : 'default'
    const model = this.settings.model ?? this.catalog?.currentModel ?? this.threadModel
    // 会话跟随引擎默认时用 thread/start 报的实际强度（含 config.toml 里的），带 null 不知道会不会冲成模型默认
    const effort = this.settings.effort ?? this.threadEffort
    if (mode === 'default') {
      // 从计划切回来必须带；其余只在提问指令还没带过、或带过的模型 / 强度和现在的不一样时带
      const first = !this.modeSent && this.asks()
      const stale = this.modeSent === 'default' && (model !== this.modeModel || effort !== this.modeEffort)
      if (this.modeSent !== 'plan' && !first && !stale) return none
      // 只为提问指令或跟上模型带的 default 不是必须的：还不知道模型时先不带
      if (!model && this.modeSent !== 'plan') return none
      // 强度不知道、模型又有强度可选时也不带，宁可没有提问指令，也不带 null 去冲掉用户配置的强度；
      // 模型没有强度可选（目录里 efforts 为空）时 null 就是实际情况
      const supported = this.catalog?.models?.find(m => m.id === model)?.efforts.length
      if (effort === null && supported && this.modeSent !== 'plan') return none
    }
    if (!model) throw new Error('Codex plan mode needs a model')
    return {
      params: {
        collaborationMode: { mode, settings: { model, reasoning_effort: effort, developer_instructions: null } },
      },
      commit: () => {
        this.modeSent = mode
        this.modeModel = model
        this.modeEffort = effort
      },
    }
  }
  /**
   * Fast：每轮都写明档位。Codex 会把档位记在线程上（重启恢复后还在），也会读 config.toml 里的档位，
   * 关着时不写 default 就继续走 priority（docs/codex-engine.md §3.5）
   */
  private serviceTier(speed = speedOf(this.settings)): { serviceTier: string } {
    if (speed === 'off') return { serviceTier: 'default' }
    if (speed === 'ultrafast' && this.ultrafastOk()) return { serviceTier: 'ultrafast' }
    return { serviceTier: this.fastTier() ?? 'priority' }
  }
  /** 手动压缩、目标模式自动开的轮次不经过 turn/start，改开关时直接改线程记着的档位（下一轮起生效） */
  private syncTier(speed: Speed): void {
    if (!this.threadId || !this.proc?.alive) return
    void this.proc
      .request('thread/settings/update', { threadId: this.threadId, ...this.serviceTier(speed) })
      .catch(error => log.info('线程的服务档位没改成', { error: describeError(error) }))
  }
  async steer(
    text: string,
    id: string,
    attachments: ImageAttachment[] = [],
    audio: FileAttachment[] = [],
  ): Promise<void> {
    if (!this.active || !this.nativeTurnId || !this.options.steeringValidated)
      throw new Error('Codex active turn cannot accept guidance')
    this.guidance.set(id, { text, attachments, accepted: false, observed: false })
    try {
      const result = await this.proc!.request('turn/steer', {
        threadId: this.threadId,
        expectedTurnId: this.nativeTurnId,
        clientUserMessageId: id,
        input: this.input(text, attachments, audio),
      })
      if (string(result.turnId) !== this.nativeTurnId && this.active) throw new Error('Codex guidance turn mismatch')
      const pending = this.guidance.get(id)
      if (pending) {
        pending.accepted = true
        if (pending.observed) this.consume(id)
      }
    } catch (error) {
      this.guidance.delete(id)
      throw error
    }
  }
  private droppedImages(count: number): void {
    if (count <= 0) return
    this.ctx.emit({
      type: 'item_completed',
      item: {
        kind: 'notice',
        id: `cx-images-${Date.now()}-${++this.noticeSeq}`,
        level: 'warn',
        text: `The current model can't view images, so ${count} earlier image(s) were not actually passed along`,
        detail: null,
      },
    })
  }
  /** 把聊天作为原始 Responses 消息追加进线程的模型历史（thread/inject_items）；旧版 Codex 没有这个方法时返回 false */
  /** quiet：失败时不发「改成文字交接」的提示（/compact 没法带文字交接，调用方自己说明） */
  private async injectSeed(seed: ChatSeed, sees: boolean, quiet = false): Promise<boolean> {
    const message = (role: 'user' | 'assistant', text: string, images: readonly ImageAttachment[] = []): Message => ({
      type: 'message',
      role,
      content: [
        { type: role === 'user' ? 'input_text' : 'output_text', text },
        ...images.map(image => ({
          type: 'input_image',
          image_url: `data:${image.mediaType};base64,${image.dataBase64}`,
        })),
      ],
    })
    // 模型不能看图：只注入文字，用户话里写明图片没带上，不能让它以为看过
    const user = (turn: ChatTurn): Message =>
      turn.images?.length && !sees
        ? message('user', `${turn.user}（上面这些图片没有带上：当前模型不能看图）`)
        : message('user', turn.user, turn.images)
    try {
      await this.proc!.request('thread/inject_items', {
        threadId: this.threadId,
        items: seedTurns(seed).flatMap(turn => [user(turn), message('assistant', turn.assistant ?? NO_REPLY)]),
      })
      return true
    } catch (error) {
      if (!this.proc?.alive) throw error
      if (quiet) return false
      this.ctx.emit({
        type: 'item_completed',
        item: {
          kind: 'notice',
          id: `cx-seed-${Date.now()}-${++this.noticeSeq}`,
          level: 'warn',
          text: 'Could not add the previous conversation to the Codex thread; sent it as a text handoff instead',
          detail: null,
        },
      })
      return false
    }
  }
  private clearRetry(): void {
    if (!this.retryShown) return
    this.retryShown = false
    this.ctx.emit({ type: 'request_retry', retry: null })
  }
  private consume(id: string): void {
    if (this.guidance.delete(id)) this.ctx.emit({ type: 'input_ack', id, state: 'consumed', mode: 'guidance' })
  }
  /**
   * 借活着的 app-server 问账号额度（docs/ui/account-quota.md §3.3）：握手完成、不走网关才问，否则返回 null
   * （宿主改用适配器的只读进程）；绝不为它起进程
   */
  accountQuota(): Promise<QuotaReading> | null {
    const proc = this.proc
    if (this.closed || !proc?.alive || this.startup !== 'done' || this.procViaGateway) return null
    return proc
      .request('account/rateLimits/read', { excludeResetCreditDetails: false }, 10_000)
      .then(res => parseCodexRateLimits(res, Date.now()))
      .catch(error => {
        // 没用 ChatGPT 登录（API Key、自己配置的接口）：这个账号没有订阅额度
        if (/authentication required/i.test((error as Error).message)) return { kind: 'unsupported' as const }
        throw error
      })
  }
  /** 过一会儿取一次连接器状态：启动推送常常一连串到，合成一次 */
  private refreshMcpSoon(delay = 300): void {
    if (this.mcpTimer) clearTimeout(this.mcpTimer)
    this.mcpTimer = setTimeout(() => {
      this.mcpTimer = null
      void this.mcpReporter.refresh().catch(() => undefined)
    }, delay)
    this.mcpTimer.unref?.()
  }

  private async listMcp(): Promise<ReturnType<typeof codexMcpServers> | null> {
    const proc = this.proc
    if (this.closed || !proc?.alive || this.startup !== 'done') return null
    const data: unknown[] = []
    let cursor = ''
    for (let page = 0; page < 20; page++) {
      const r = await proc.request(
        'mcpServerStatus/list',
        {
          detail: 'toolsAndAuthOnly',
          ...(this.threadId ? { threadId: this.threadId } : {}),
          ...(cursor ? { cursor } : {}),
        },
        20_000,
      )
      data.push(...array(r.data))
      cursor = string(r.nextCursor)
      if (!cursor) break
    }
    this.mcpNames = new Set(data.map(raw => string(object(raw).name)))
    return codexMcpServers(data, this.mcpStartup)
  }

  /** 界面上的名字换回 Codex 里的：应用传的服务器上报时去掉了后缀 */
  private mcpRawName(name: string): string {
    return this.mcpNames.has(name) ? name : name + CODEX_MCP_SUFFIX
  }

  async mcp(op: McpOp): Promise<McpOpResult> {
    const proc = this.proc
    if (!proc?.alive || this.startup !== 'done') {
      if (op.kind === 'refresh') return { report: this.mcpReporter.report }
      throw new Error('引擎没有在运行')
    }
    let url: string | undefined
    if (op.kind === 'toggle') throw new Error('Codex 不支持只在这个会话停用连接器')
    if (op.kind === 'reconnect') {
      // Codex 只能整份重新加载 MCP 配置
      this.mcpStartup.delete(this.mcpRawName(op.name))
      await proc.request('config/mcpServer/reload', {}, 60_000)
    } else if (op.kind === 'login') {
      const r = await proc.request(
        'mcpServer/oauth/login',
        { name: this.mcpRawName(op.name), ...(this.threadId ? { threadId: this.threadId } : {}) },
        30_000,
      )
      url = string(r.authorizationUrl) || undefined
      if (!url) throw new Error('Codex 没有给出登录链接')
    }
    const report = await this.mcpReporter.refresh()
    return url ? { report, url } : { report }
  }

  private notification(method: string, params: Message): void {
    // 插件清单的变化没有 threadId，空闲时也要刷新。第一次查询前的变化由启动查询一起拿到。
    if (method === 'skills/changed') {
      if (this.proc && !this.closed && this.skillsRevision > 0) void this.refreshSkills(this.proc)
      return
    }
    // 连接器的启动状态在 thread/start 前后、没有进行中的轮次时到，先于 active 判断
    if (method === 'mcpServer/startupStatus/updated' || method === 'mcpServer/oauthLogin/completed') {
      const thread = string(params.threadId)
      if (thread && this.threadId && thread !== this.threadId) return
      const name = string(params.name)
      if (name && method === 'mcpServer/startupStatus/updated')
        this.mcpStartup.set(name, {
          status: string(params.status),
          ...(string(params.error) ? { error: string(params.error) } : {}),
        })
      if (name && method === 'mcpServer/oauthLogin/completed') this.mcpStartup.delete(name)
      this.refreshMcpSoon()
      return
    }
    // 账号额度的滚动更新不带 threadId，空闲时也会到，必须先于线程过滤和 active 判断；
    // 平台 / 自定义接口经本机网关，这里的数据不是用户自己的账号
    if (method === 'account/rateLimits/updated') {
      if (!this.procViaGateway) this.ctx.reportQuota?.(codexQuotaPatch(params.rateLimits, Date.now()))
      return
    }
    // 子智能体的审批也在这里结束，先于按线程过滤
    if (method === 'serverRequest/resolved') {
      const id = String(params.requestId)
      if (this.approvals.delete(id)) this.ctx.emit({ type: 'approval_resolved', requestId: id })
      return
    }
    const eventThread = string(params.threadId)
    if (eventThread && this.prediction && eventThread === this.prediction.thread)
      return this.predictionEvent(method, params)
    // 子智能体线程的事件只记进追踪（工具次数、token）
    if (eventThread && this.agents.has(eventThread)) {
      if (method === 'thread/tokenUsage/updated') this.childUsage(eventThread, params)
      else if ((method === 'item/started' || method === 'item/completed') && object(params.item).type !== 'userMessage')
        this.childActive.add(eventThread)
      return this.translator.child(eventThread, method, params)
    }
    if (eventThread && this.threadId && eventThread !== this.threadId) {
      if (this.active) this.translator.observeAgnesChild(eventThread, method, params)
      return
    }
    if (method === 'thread/goal/updated' || method === 'thread/goal/cleared') {
      this.goalSupported = true
      this.setGoal(method === 'thread/goal/cleared' ? null : codexGoal(params.goal), true)
      return
    }
    // 压缩发出去后、开始前就停止了（本地已结束）：它开始时补发中断，并丢弃它之后的事件
    if (this.stoppedCompaction && !this.active && method === 'turn/started') {
      this.stoppedCompaction = false
      const turnId = string(object(params.turn).id)
      if (turnId) {
        this.markFinished(turnId)
        this.proc?.request('turn/interrupt', { threadId: this.threadId, turnId }).catch(() => {})
      }
      return
    }
    // 子智能体可能在主轮结束后才跑完：没有进行中的轮次也要更新追踪
    if (!this.active && method === 'item/completed' && object(params.item).type === 'subAgentActivity')
      return this.translator.subagent(object(params.item), true)
    // Codex 自己开的一轮（目标模式接着做）：没有进行中的轮次、也不是自己刚发的 turn/start
    if (!this.active && method === 'turn/started' && !this.startInFlight && !this.closed) {
      const id = string(object(params.turn).id)
      if (id && !this.finishedTurns.has(id)) this.beginAuto()
    }
    if (!this.active) return
    const eventTurn = string(params.turnId || object(params.turn).id)
    if (eventTurn && this.finishedTurns.has(eventTurn)) return
    if (eventTurn && this.nativeTurnId && eventTurn !== this.nativeTurnId) return
    if (method === 'turn/started') this.nativeTurnId = string(object(params.turn).id)
    else if (method === 'turn/completed') {
      // 接管的那一轮在消息送进去之前结束了：不算这条消息的结束，run() 接着另开一轮
      if (this.adopting && eventTurn === this.adopting) {
        this.markFinished(eventTurn)
        this.nativeTurnId = null
        return
      }
      const turn = object(params.turn)
      // 不是用户点的停止：按失败收尾，会话和频道都能看到原因
      if (this.reviewStopped && turn.status === 'interrupted') return this.finish('failed', AUTO_REVIEW_TEXT.tooMany)
      const blocked = this.blocked ?? this.firewall(string(object(turn.error).message), false)
      if (blocked)
        return this.finish('failed', FIREWALL_BLOCKED, blocked.detail, {
          kind: 'busy',
          code: 'firewallBlocked',
          status: 403,
        })
      this.finish(
        turn.status === 'interrupted' ? 'interrupted' : turn.status === 'failed' ? 'failed' : 'completed',
        string(object(turn.error).message) || null,
        turnErrorDetail(turn.error),
        turnNoticeError(turn.error, string(object(turn.error).message)),
      )
    } else if (method === 'item/started' || method === 'item/completed') {
      const item = object(params.item)
      if (item.type === 'userMessage') {
        const id = string(item.clientId || item.clientUserMessageId),
          pending = this.guidance.get(id)
        if (pending) {
          pending.observed = true
          if (pending.accepted) this.consume(id)
        }
      } else {
        this.active.activity = true
        this.clearRetry()
        if (method === 'item/started' && (item.type === 'reasoning' || item.type === 'agentMessage')) this.startGen()
        this.translator.item(item, method === 'item/completed')
      }
    } else if (
      /^item\/(agentMessage|plan)\/delta$|^item\/reasoning\/summaryTextDelta$|^item\/commandExecution\/outputDelta$/.test(
        method,
      )
    ) {
      this.clearRetry()
      if (!method.startsWith('item/commandExecution')) {
        this.startGen()
        this.gen.first(string(params.delta))
      }
      this.translator.delta(method, params)
    } else if (method === 'item/autoApprovalReview/started' || method === 'item/autoApprovalReview/completed')
      this.autoReview(params)
    else if (method === 'guardianWarning') {
      // 每次审查都会发一条，只有这一条有用：连续被拦下，这一轮要停了（紧跟着的 interrupted 不是用户停的）
      if (/interrupting the turn/i.test(string(params.message))) this.reviewStopped = true
    } else if (method === 'turn/plan/updated') this.translator.plan(params)
    else if (method === 'thread/tokenUsage/updated') {
      const usage = object(params.tokenUsage)
      const previous = this.active.usageSeen ? this.totals : null
      this.totals = tokenCounts(usage.total)
      this.last = tokenCounts(usage.last)
      this.translator.usage(this.last.total)
      if (!this.active.activity) {
        this.active.baseline = { ...this.totals }
        this.active.usageSeen = true
      } else if (!this.active.usageSeen) {
        for (const key of ['input', 'cacheRead', 'cacheWrite', 'output', 'total'] as const)
          this.active.baseline[key] = Math.max(0, this.totals[key] - this.last[key])
        this.active.usageSeen = true
      }
      // 工具返回后可能重发上次通知。两次真实请求的 last 可以相同，按累计值判断。
      if (this.active.activity && !sameTokens(previous ?? this.active.baseline, this.totals)) {
        this.gen.update(this.active.model || 'Codex', this.last.output)
        const genMs = this.gen.flush({ turnOutput: this.totals.output - this.active.baseline.output })
        const { input, output, cacheRead, cacheWrite } = this.last
        if (input + output + cacheRead + cacheWrite > 0)
          this.active.calls.push({ at: Date.now(), input, output, cacheRead, cacheWrite, genMs })
      }
      const window = typeof usage.modelContextWindow === 'number' ? usage.modelContextWindow : null
      this.contextWindow = window
      if (window && !this.windowOverridden && this.active.model)
        this.options.knownWindows?.set(this.active.model, window)
      this.ctx.emit({
        type: 'usage',
        usage: {
          inputTokens: this.totals.input,
          outputTokens: this.totals.output,
          cacheReadTokens: this.totals.cacheRead,
          cacheWriteTokens: this.totals.cacheWrite,
          contextTokens: this.last.total,
          contextWindow: window,
          costUsd: null,
        },
      })
      this.ctx.emit({
        type: 'context',
        context: {
          model: this.active.model,
          used: this.last.total,
          window,
          input: this.last.input,
          cacheRead: this.last.cacheRead,
          cacheWrite: this.last.cacheWrite,
          output: this.last.output,
          observedAt: Date.now(),
          source: 'request',
          stale: false,
          compacting: false,
          diagnostic: null,
          diagnosticStale: true,
        },
      })
    } else if (this.blocked && (method === 'error' || method === 'warning')) {
      // 已经让 Codex 停手了：之后的重连、回退到 HTTPS 的提示、报错都不再显示（结束时报一句能看懂的）
      return
    } else if (
      (method === 'error' || method === 'warning') &&
      this.firewall(
        [string(object(params.error).message || params.message), string(object(params.error).additionalDetails)].join(
          '\n',
        ),
        // 经本机网关的（平台、自定义接口）403 是网关自己拒的，不是 Cloudflare
        !this.procViaGateway && codexRetryState(params.error, this.active.id).reason === 'HTTP 403',
      )
    ) {
      return
    } else if (method === 'error' && params.willRetry === true) {
      this.gen.discard()
      const retry = codexRetryState(params.error, this.active.id)
      const status = httpStatusOf(retry.reason)
      if (status && !this.procViaGateway) this.active.calls.push(rejectedCall(Date.now(), status))
      // Codex 自己在重连：显示成「正在重试 n/m」状态条，不再每次一条红色报错；最后还是失败时 turn/completed 会报
      this.retryShown = true
      this.ctx.emit({ type: 'request_retry', retry })
    } else if (method === 'model/rerouted') {
      const notice = codexRerouteNotice(params)
      if (!notice) return
      // 之后的用量、上下文窗口都记在实际用的模型上
      this.active.model = string(params.toModel)
      this.ctx.emit({
        type: 'item_completed',
        item: {
          kind: 'notice',
          id: `cx-reroute-${Date.now()}-${++this.noticeSeq}`,
          level: 'warn',
          text: notice.text,
          detail: notice.detail,
        },
      })
    } else if (method === 'error' || method === 'warning') {
      const text = string(object(params.error).message || params.message)
      if (method === 'error') this.reportedError = text
      const noticeError = method === 'error' ? turnNoticeError(params.error, text) : undefined
      if (method === 'error') this.active.errorStatus = noticeError?.status ?? httpStatusOf(text)
      // 用户 config.toml 引起、不影响使用的警告（每轮都发）：和这一轮无关，不进对话，报给宿主显示在设置里
      if (method === 'warning' && isQuietWarning(text)) {
        const own = withoutOwnFeatures(text, this.ownAskFlag)
        return own === null ? undefined : this.ctx.reportConfigWarning?.(own)
      }
      const detail = turnErrorDetail(params.error, params.willRetry)
      // 认得出原因的报错换成短语、原文进详情（docs/ui/error-phrases.md）；警告照原文
      const shown = method === 'error' ? phraseNotice(text, detail) : { text, detail }
      this.ctx.emit({
        type: 'item_completed',
        item: {
          kind: 'notice',
          id: `cx-${method}-${Date.now()}-${++this.noticeSeq}`,
          level: method === 'error' ? 'error' : 'warn',
          text: shown.text,
          detail: shown.detail,
          ...(method === 'error' && noticeError ? { error: noticeError } : {}),
        },
      })
    }
  }
  private request(id: string | number, method: string, params: Message): void {
    if (this.prediction && string(params.threadId) === this.prediction.thread) {
      this.proc?.respondError(id, 'Not available while predicting')
      return
    }
    // 每个会话一个 app-server 进程，里面别的线程只能是这一轮派出的子智能体：照常弹审批，标题带上是哪个
    const thread = string(params.threadId),
      subagent = !!thread && !!this.threadId && thread !== this.threadId
    if (!this.active || (!subagent && params.turnId && this.nativeTurnId && params.turnId !== this.nativeTurnId)) {
      this.proc?.respondError(id, 'No matching active turn')
      return
    }
    const agent = this.translator.agents.get(thread)?.label ?? thread.slice(0, 8)
    const title = (main: string, sub: string): string => (subagent ? sub.replace('{agent}', agent) : main)
    const key = String(id),
      // 子智能体的条目不在主对话里，卡片不挂到条目上
      itemId = params.itemId && !subagent ? 'cx-' + string(params.itemId) : null
    let request: ApprovalRequest
    if (method === 'item/commandExecution/requestApproval') {
      const { command, wrapper } = codexCommandParts(string(params.command))
      request = {
        requestId: key,
        itemId,
        kind: 'command',
        title: params.networkApprovalContext
          ? title('Codex network access', 'Codex subagent {agent} network access')
          : title('Codex command approval', 'Codex subagent {agent} command approval'),
        command,
        ...(wrapper ? { wrapper } : {}),
        description: string(params.reason),
        input: params.networkApprovalContext,
        alwaysScopes: ['session'],
      }
    } else if (method === 'item/fileChange/requestApproval')
      request = {
        requestId: key,
        itemId,
        kind: 'file_change',
        title: title('Codex file changes', 'Codex subagent {agent} file changes'),
        changes: codexChanges(params.changes ?? (itemId && object(this.translator.items.get(itemId)).changes)),
        description: string(params.reason),
        alwaysScopes: ['session'],
      }
    else if (method === 'item/tool/requestUserInput') {
      if (!this.options.askQuestions) {
        this.proc?.respond(id, { answers: {} })
        return
      }
      request = {
        requestId: key,
        itemId,
        kind: 'question',
        title: title('Codex question', 'Codex subagent {agent} question'),
        questions: array(params.questions).map(raw => {
          const question = object(raw)
          return {
            id: string(question.id),
            question: string(question.question),
            header: string(question.header),
            multiSelect: false,
            allowOther: question.isOther === true,
            secret: question.isSecret === true,
            options: array(question.options).map(o => ({
              label: string(object(o).label),
              description: string(object(o).description),
            })),
          }
        }),
        alwaysScopes: [],
      }
    } else if (method === 'item/permissions/requestApproval' || method === 'mcpServer/elicitation/request')
      request = {
        requestId: key,
        itemId,
        kind: 'tool',
        title: method.includes('permissions')
          ? title('Codex permission request', 'Codex subagent {agent} permission request')
          : title('MCP input request', 'MCP input request (subagent {agent})'),
        toolName: string(params.serverName) || 'Codex',
        input: params.permissions ?? params,
        description: string(params.reason || params.message),
        alwaysScopes: [],
        ...(params.requestedSchema ? { formSchema: params.requestedSchema } : {}),
      }
    else {
      this.proc?.respondError(id, 'Unsupported client request')
      return
    }
    if (Array.isArray(params.availableDecisions)) {
      request.canAllow = params.availableDecisions.includes('accept')
      request.canDeny = params.availableDecisions.includes('decline')
      if (!params.availableDecisions.includes('acceptForSession')) request.alwaysScopes = []
    }
    request.canAllowAll =
      request.canAllow !== false &&
      (request.kind === 'command' || request.kind === 'file_change' || method === 'item/permissions/requestApproval')
    this.approvals.set(key, { id, method, params, request })
    // 当前轮次的原生沙箱设置不能热切换，完全放行后在适配层处理其余审批。
    // 问答和 MCP 输入仍交给用户填写。
    if (this.settings.permissionMode === 'full' && request.canAllowAll) {
      this.answer(key, { type: 'allow' })
      return
    }
    this.ctx.emit({ type: 'approval_request', request })
  }
  answer(id: string, decision: ApprovalDecision): void {
    const approval = this.approvals.get(id)
    if (!approval || !this.proc?.alive) {
      // 找不到审批或进程已退出：同样结束这张卡片，不留下点不动的审批
      this.approvals.delete(id)
      this.ctx.emit({ type: 'approval_resolved', requestId: id })
      return
    }
    if (decision.type === 'allow_all') {
      if (!approval.request.canAllowAll) throw new Error('This request cannot enable full access')
      this.settings.permissionMode = 'full'
      this.ctx.setPermissionMode('full', true)
    }
    const allow = decision.type === 'allow' || decision.type === 'allow_always' || decision.type === 'allow_all'
    if (allow && approval.request.canAllow === false) return
    if (decision.type === 'allow_always' && !approval.request.alwaysScopes.includes(decision.scope)) return
    let response: unknown
    if (approval.method === 'item/tool/requestUserInput')
      response = {
        answers: Object.fromEntries(
          (approval.request.questions ?? []).map(q => [
            q.id!,
            { answers: decision.type === 'answer' ? [decision.answers[q.question] ?? ''] : [] },
          ]),
        ),
      }
    else if (approval.method === 'item/permissions/requestApproval')
      response = {
        permissions: allow ? approval.params.permissions : {},
        scope: decision.type === 'allow_always' || decision.type === 'allow_all' ? 'session' : 'turn',
      }
    else if (approval.method === 'mcpServer/elicitation/request')
      response = {
        action: decision.type === 'form' || allow ? 'accept' : 'decline',
        content: decision.type === 'form' ? decision.content : null,
      }
    else
      response = {
        decision:
          decision.type === 'allow_always'
            ? 'acceptForSession'
            : allow
              ? 'accept'
              : approval.request.canDeny === false
                ? 'cancel'
                : 'decline',
      }
    this.proc.respond(approval.id, response)
    this.approvals.delete(id)
    this.ctx.emit({ type: 'approval_resolved', requestId: id })
    if (decision.type === 'allow_all')
      for (const [pendingId, pending] of this.approvals)
        if (pending.request.canAllowAll) this.answer(pendingId, { type: 'allow' })
  }
  /**
   * 被 Cloudflare 拦下了（原文带 cf-ray 且是 403，或重连原因是 HTTP 403）：记下来、让 Codex 停手（turn/interrupt），
   * turn/completed 时报 FIREWALL_BLOCKED，宿主按「被拦截」隔一会儿自动重发（retry.ts blockedDelay）。不是的返回 null
   */
  private firewall(text: string, status403: boolean): { detail: string } | null {
    if (this.blocked) return this.blocked
    if (!status403 && !isFirewallBlock(text)) return null
    this.blocked = { detail: firewallDetail(text) }
    log.warn('请求被 Cloudflare 拦截，停止 Codex 自己的重连', { ray: /cf-ray:\s*([\w-]+)/i.exec(text)?.[1] ?? null })
    this.clearRetry()
    const turnId = this.nativeTurnId
    if (turnId && this.proc) this.proc.request('turn/interrupt', { threadId: this.threadId, turnId }).catch(() => {})
    return this.blocked
  }
  private finish(outcome: TurnOutcome, error: string | null, detail: string | null = null, info?: NoticeError): void {
    const active = this.active
    if (!active) return
    this.visualReady?.()
    if (active.auto) this.announce(active)
    this.adopting = null
    if (this.nativeTurnId) this.markFinished(this.nativeTurnId)
    this.active = null
    active.advisorAbort?.abort()
    this.dispatchAbort.abort()
    this.dispatchAbort = new AbortController()
    this.translator.setAgnesAttribution(undefined)
    if (this.speedNext !== null) {
      this.settings = {
        ...this.settings,
        fast: this.speedNext !== 'off',
        ultrafast: this.speedNext === 'ultrafast',
      }
      this.speedNext = null
      if (this.catalog) this.emitFlags()
      // 改开关时 turn/start 可能还没发出，它带的旧档位会盖掉刚才那次，这里再写一次
      this.syncTier(speedOf(this.settings))
    }
    // 状态条由 turn_completed 一起清掉
    this.retryShown = false
    // 第一轮开始时标题才从第一句话定下来；用户改了标题也在这里跟上
    this.syncThreadName()
    if (this.compacting) {
      this.compacting = false
      this.ctx.emit({
        type: 'context',
        context: {
          model: active.model,
          used: this.last.total || null,
          window: this.contextWindow,
          input: null,
          cacheRead: null,
          cacheWrite: null,
          output: null,
          observedAt: Date.now(),
          source: 'request',
          stale: true,
          compacting: false,
          diagnostic: null,
          diagnosticStale: true,
        },
      })
    }
    if (outcome === 'failed' && error && error !== this.reportedError)
      this.ctx.emit({
        type: 'item_completed',
        item: {
          kind: 'notice',
          id: 'cx-error-' + active.id,
          level: 'error',
          ...phraseNotice(error, detail),
          ...(info ? { error: info } : {}),
        },
      })
    this.translator.finish(outcome === 'completed' ? 'completed' : outcome === 'interrupted' ? 'interrupted' : 'failed')
    for (const id of this.approvals.keys()) this.ctx.emit({ type: 'approval_resolved', requestId: id })
    this.approvals.clear()
    for (const id of this.guidance.keys())
      this.ctx.emit({ type: 'input_ack', id, state: 'uncertain', mode: 'guidance' })
    this.guidance.clear()
    this.earlyConsumed.clear()
    const difference = (key: 'input' | 'cacheRead' | 'cacheWrite' | 'output'): number =>
      Math.max(0, this.totals[key] - active.baseline[key])
    if (!this.procViaGateway && outcome === 'failed') {
      const status = usageHttpStatus(info?.status ?? active.errorStatus ?? httpStatusOf(error ?? ''))
      if (status && status >= 400) active.calls.push(rejectedCall(Date.now(), status))
    }
    const models: Record<string, ModelTurnUsage> = {
      [active.model || 'Codex']: {
        input: difference('input'),
        cacheRead: difference('cacheRead'),
        cacheWrite: difference('cacheWrite'),
        output: difference('output'),
        calls: active.calls,
        costUsd: null,
      },
    }
    mergeModelUsage(models, this.childModels)
    this.childModels = {}
    for (const m of Object.values(models)) {
      const calls = verifiedCalls(m, m.calls)
      if (calls) m.requests = calls.length
      else delete m.calls
    }
    this.gen.apply(models, active.started)
    this.ctx.emit({
      type: 'turn_completed',
      turnId: active.id,
      outcome,
      error,
      usage: { durationMs: Date.now() - active.started, models },
    })
    this.nativeTurnId = null
    const waiters = this.turnWaiters
    this.turnWaiters = []
    for (const w of waiters) w()
    this.refreshMcpSoon()
    // 自己开的一轮（目标模式接着做）不预测：用户没在等着输入
    if (outcome === 'completed' && !active.auto) void this.predict()
  }

  /**
   * 子智能体线程报的累计用量：多出来的按它的模型记下。第一次见到时只算最近这次请求（之前的是别的进程算过的），
   * 还没动静就报的是恢复时补报的历史，一点不算
   */
  private childUsage(threadId: string, params: Message): void {
    const usage = object(params.tokenUsage)
    const total = tokenCounts(usage.total)
    const seen = this.childTotals.get(threadId)
    this.childTotals.set(threadId, total)
    const last = seen ? null : this.childActive.has(threadId) ? tokenCounts(usage.last) : tokenCounts({})
    const counts = {
      input: Math.max(0, last ? last.input : total.input - seen!.input),
      cacheRead: Math.max(0, last ? last.cacheRead : total.cacheRead - seen!.cacheRead),
      cacheWrite: Math.max(0, last ? last.cacheWrite : total.cacheWrite - seen!.cacheWrite),
      output: Math.max(0, last ? last.output : total.output - seen!.output),
    }
    if (!counts.input && !counts.cacheRead && !counts.cacheWrite && !counts.output) return
    const model =
      this.agents.get(threadId)?.model ||
      (this.subagentSkipped ? null : effectiveSubagent(this.ctx.record().subagent, this.options).model) ||
      this.active?.model ||
      'Codex'
    const m = addModelUsage(this.childModels, model, counts, null)
    if (sameTokens(counts, tokenCounts(usage.last))) (m.calls ??= []).push({ at: Date.now(), ...counts })
  }

  /**
   * 输入预测（docs/ui/codex-input-prediction.md）：一轮正常结束后在会话自己的进程里临时分叉（预测模式要求原线程在同一进程里加载着），
   * 分叉上问一句「用户下一句会说什么」，回来发 suggestion。分叉只读、不审批、不落盘；预测模式不被接受时退回普通临时分叉
   */
  private async predict(): Promise<void> {
    const mode = this.options.inputPrediction ?? 'off'
    const proc = this.proc
    // 只给自己的 ChatGPT / API Key 登录：经网关（平台线路、自定义接口）的请求在这一轮之外，记不进会话的花费
    // shortcut: 平台和自定义接口不预测，要开得先让网关把轮次外的请求记到会话的「其他调用」
    if (mode === 'off' || this.procViaGateway || !proc?.alive || !this.threadId || this.closed) return
    const gen = ++this.predictionGen
    const current = { thread: null as string | null, turn: null as string | null, gen, text: '' }
    this.prediction = current
    const base = { threadId: this.threadId, ephemeral: true, excludeTurns: true }
    try {
      const fork = await proc
        .request('thread/fork', { ...base, experimentalPredictionMode: true })
        .catch(() => proc.request('thread/fork', { ...base, approvalPolicy: 'never', sandbox: 'read-only' }))
      const thread = string(object(fork.thread).id)
      if (this.prediction !== current || !thread) return void (thread && this.dropFork(thread))
      current.thread = thread
      // 分叉沿用原线程的协作模式（计划模式、带提问指令的默认模式），它里面的模型 / 强度优先于外层的：
      // 显式带默认模式，写上预测用的模型和 low，不然会按会话的模型和强度去猜
      const model =
        (mode === 'cheap' ? this.cheapModel() : null) ?? this.settings.model ?? this.catalog?.currentModel ?? null
      const started = await proc.request('turn/start', {
        threadId: thread,
        input: [{ type: 'text', text: PREDICTION_PROMPT }],
        effort: 'low',
        approvalPolicy: 'never',
        sandboxPolicy: { type: 'readOnly' },
        ...(model
          ? {
              model,
              collaborationMode: {
                mode: 'default',
                settings: { model, reasoning_effort: 'low', developer_instructions: null },
              },
            }
          : {}),
      })
      current.turn = string(object(started.turn).id) || null
      if (this.prediction !== current) this.stopFork(current)
    } catch {
      if (this.prediction === current) this.prediction = null
    }
  }

  private predictionEvent(method: string, params: Message): void {
    const current = this.prediction!
    if (method === 'item/completed') {
      const item = object(params.item)
      if (item.type === 'agentMessage') current.text = string(item.text)
      return
    }
    if (method !== 'turn/completed') return
    this.prediction = null
    this.dropFork(current.thread!)
    const text = cleanPrediction(current.text)
    // 期间没开始新一轮、没关会话才发
    if (text && !this.active && !this.closed && current.gen === this.predictionGen)
      this.ctx.emit({ type: 'suggestion', text })
  }

  private cancelPrediction(): void {
    const current = this.prediction
    this.predictionGen++
    this.prediction = null
    if (current) this.stopFork(current)
  }

  private stopFork(p: { thread: string | null; turn: string | null }): void {
    if (p.thread && p.turn) this.proc?.request('turn/interrupt', { threadId: p.thread, turnId: p.turn }).catch(() => {})
    if (p.thread) this.dropFork(p.thread)
  }

  private dropFork(thread: string): void {
    this.proc?.request('thread/unsubscribe', { threadId: thread }).catch(() => {})
  }

  /**
   * 便宜的模型：目录里名字带 sol / mini 的第一个；找不到就跟会话（null）。
   * shortcut: 按名字认，Codex 目录以后标了价格档再改成按它挑
   */
  private cheapModel(): string | null {
    return this.catalog?.models?.find(m => /sol|mini/i.test(m.id))?.id ?? null
  }
  private markFinished(turnId: string): void {
    this.finishedTurns.add(turnId)
    if (this.finishedTurns.size > 200) this.finishedTurns.delete(this.finishedTurns.values().next().value!)
  }
  /** 等待当前轮次结束（turn/completed 或本地 finish），超时返回 false */
  private waitTurnEnd(timeoutMs: number): Promise<boolean> {
    if (!this.active) return Promise.resolve(true)
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        this.turnWaiters = this.turnWaiters.filter(w => w !== done)
        resolve(false)
      }, timeoutMs)
      const done = (): void => {
        clearTimeout(timer)
        resolve(true)
      }
      this.turnWaiters.push(done)
    })
  }
  async interrupt(): Promise<void> {
    if (this.opening) await this.opening.catch(() => {})
    // 有进行中的目标先暂停（最多等 2 秒），不然 Codex 马上再开一轮；两轮之间按停止也要暂停。
    // 关进程时暂停的记下来，下次发消息时改回进行中（docs/ui/codex-goal.md §2.1）
    if (this.goalState?.status === 'active' && this.threadId && this.proc?.alive)
      await Promise.race([
        this.proc
          .request('thread/goal/set', { threadId: this.threadId, status: 'paused', origin: 'user' })
          .then(r => {
            const goal = codexGoal(object(r).goal)
            this.setGoal(goal, false)
            if (this.closed && goal?.status === 'paused') this.ctx.holdGoal?.(goal.updatedAt)
          })
          .catch(() => {}),
        new Promise(resolve => setTimeout(resolve, 2_000)),
      ])
    if (!this.active) return
    if (!this.nativeTurnId) {
      // turn/start 还没返回：本地先结束，返回后 run() 会补发 turn/interrupt。
      // 压缩已经发出去、turn/started 还没到：记下来，压缩那一轮开始时补发 turn/interrupt
      if (this.compacting) this.stoppedCompaction = true
      this.finish('interrupted', null)
      return
    }
    try {
      await this.proc?.request('turn/interrupt', { threadId: this.threadId, turnId: this.nativeTurnId })
    } catch {
      // 中断请求本身失败：不再等待，直接结束进程，下次发消息时恢复
      this.proc?.kill()
      this.finish('interrupted', null)
      return
    }
    // 和 Claude 一致：等原生结束轮次（turn/completed）最多 5 秒，超时才强制结束进程
    if (this.active && !(await this.waitTurnEnd(5_000))) {
      this.proc?.kill()
      this.finish('interrupted', null)
    }
  }
  /** 目标模式（docs/ui/codex-goal.md）：看 / 设 / 暂停 / 继续 / 清除；不占轮次，Codex 在跑时也马上生效 */
  async goal(action: GoalAction): Promise<SessionGoal | null> {
    if (this.opening) await this.opening.catch(() => {})
    const proc = this.proc
    if (this.closed || !proc?.alive || !this.threadId) throw codedError(GOAL_NO_PROCESS)
    return this.applyGoal(proc, action)
  }

  private async applyGoal(proc: CodexProcess, action: GoalAction): Promise<SessionGoal | null> {
    if (this.goalSupported === false) throw new Error(NATIVE_TEXT.goalUnsupported)
    const threadId = this.threadId
    if (!threadId) throw codedError(GOAL_NO_PROCESS)
    // 用户自己动了目标：关进程时记下的暂停作废，按用户的来
    if (action.kind !== 'get' && this.ctx.record().goalHeldAt != null) this.ctx.holdGoal?.(null)
    const status = (next: 'paused' | 'active') =>
      proc.request('thread/goal/set', { threadId, status: next, origin: 'user' })
    try {
      let result: Message | null = null
      if (action.kind === 'get') result = await proc.request('thread/goal/get', { threadId }, 10_000)
      else if (action.kind === 'set')
        result = await proc.request('thread/goal/set', {
          threadId,
          objective: action.objective,
          status: 'active',
          origin: 'user',
        })
      else if (action.kind === 'clear') {
        await proc.request('thread/goal/clear', { threadId, origin: 'user' })
        this.goalSupported = true
        this.setGoal(null, false)
        return null
      } else {
        if (!this.goalState) throw new Error(NATIVE_TEXT.goalNone)
        result = await status(action.kind === 'pause' ? 'paused' : 'active')
      }
      this.goalSupported = true
      this.setGoal(codexGoal(object(result).goal), false)
      return this.goalState
    } catch (error) {
      if (goalUnsupported(error)) {
        this.goalSupported = false
        throw new Error(NATIVE_TEXT.goalUnsupported)
      }
      throw error
    }
  }

  /** 打开线程后读一次目标（恢复的线程可能带着目标）；旧版 Codex 没有这组接口时记下来，菜单里不列 /goal */
  private async readGoal(proc: CodexProcess): Promise<void> {
    if (!this.threadId) return
    try {
      const result = await proc.request('thread/goal/get', { threadId: this.threadId }, 10_000)
      this.goalSupported = true
      this.setGoal(codexGoal(object(result).goal), false)
    } catch (error) {
      this.goalSupported = false
      if (!goalUnsupported(error)) log.info('读不到 Codex 线程的目标', { error: describeError(error) })
    }
  }

  /** 目标变了：告诉界面；announce 时（Codex 自己报的）状态变成完成、卡住、额度 / 预算用完在对话里说一句 */
  private setGoal(next: SessionGoal | null, announce: boolean): void {
    const prev = this.goalState
    if (sameGoal(prev, next)) return
    this.goalState = next
    this.ctx.emit({ type: 'goal', goal: next })
    // prev 为 null：进程刚开、接上线程时 Codex 推来的现状（重开进程前已经说过），不再说一遍
    if (!announce || !next || !prev || prev.status === next.status) return
    const text =
      next.status === 'complete'
        ? NATIVE_TEXT.goalComplete(next.objective)
        : next.status === 'blocked'
          ? NATIVE_TEXT.goalBlocked(next.objective)
          : next.status === 'usageLimited'
            ? NATIVE_TEXT.goalUsageLimited
            : next.status === 'budgetLimited'
              ? NATIVE_TEXT.goalBudgetLimited
              : null
    if (text) this.goalNotice(text, next.status === 'complete' ? 'info' : 'warn')
  }

  private goalNotice(text: string, level: 'info' | 'warn' = 'info'): void {
    this.ctx.emit({
      type: 'item_completed',
      item: { kind: 'notice', id: `cx-goal-${Date.now()}-${++this.noticeSeq}`, level, text, detail: null },
    })
  }

  /**
   * 输入框发来的 /goal（进程没在跑时按普通消息发过来的）：做完在对话里说一句。设目标 / 继续后 Codex 自己开轮：
   * 3 秒内开始了就接在这一轮里（这条消息那一轮就是目标的第一轮），没开始就结束这一轮
   */
  private async runGoal(
    action: GoalAction,
    active: NonNullable<CodexSession['active']>,
    userItemId: string,
    attachments: ImageAttachment[],
  ): Promise<void> {
    this.adopting = null
    this.ctx.emit({ type: 'input_ack', id: userItemId, state: 'consumed', mode: 'normal' })
    const end = (): void => {
      if (this.active === active && !this.nativeTurnId) this.finish('completed', null)
    }
    if (attachments.length) {
      this.goalNotice(NATIVE_TEXT.goalImages, 'warn')
      return end()
    }
    let goal: SessionGoal | null
    try {
      goal = await this.applyGoal(this.proc!, action)
    } catch (error) {
      this.goalNotice((error as Error).message, 'warn')
      return end()
    }
    if (this.active !== active) return
    if (action.kind === 'get')
      this.goalNotice(
        goal ? NATIVE_TEXT.goalShow(goal.objective, NATIVE_TEXT.goalStatus[goal.status]) : NATIVE_TEXT.goalNone,
      )
    else if (action.kind === 'pause') this.goalNotice(NATIVE_TEXT.goalPaused)
    else if (action.kind === 'clear') this.goalNotice(NATIVE_TEXT.goalCleared)
    else {
      this.goalNotice(action.kind === 'set' ? NATIVE_TEXT.goalSet(action.objective) : NATIVE_TEXT.goalResumed)
      for (let i = 0; i < 30 && this.active === active && !this.nativeTurnId && !this.closed; i++)
        await new Promise(resolve => setTimeout(resolve, 100))
      if (this.active === active && !this.nativeTurnId) this.goalNotice(NATIVE_TEXT.goalWaiting)
    }
    end()
  }

  /**
   * Codex 自己开了一轮（目标模式接着做）：自己开一轮，和普通的一轮一样显示、统计、收尾。
   * 告诉宿主晚一个宏任务：宿主刚好要派发排队的消息时让它先派发（不然目标一直在跑，排队的消息永远等不到空闲），
   * 派发来的消息接管这一轮（send）
   */
  private beginAuto(): void {
    const turnId = randomUUID()
    this.startActive(turnId)
    const active = this.active!
    active.auto = true
    active.announced = false
    setTimeout(() => this.announce(active), 0)
  }

  private announce(active: NonNullable<CodexSession['active']>): void {
    if (this.active !== active || !active.auto || active.announced) return
    active.announced = true
    this.ctx.emit({ type: 'turn_started', turnId: active.id, execution: queueSettings(this.ctx.record()) })
  }

  async close(opts: CloseOptions = {}): Promise<void> {
    this.closed = true
    this.visualReady?.()
    this.dispatchBridge?.close()
    this.dispatchBridge = undefined
    // 还在启动（opening）时线程 id 还没拿到，但进程可能马上就接上记录里的线程：按记录里的登记
    const thread =
      this.proc?.alive || this.opening ? (this.threadId ?? this.ctx.record().engineSessionId ?? null) : null
    const done = (async () => {
      this.cancelPrediction()
      if (this.mcpTimer) clearTimeout(this.mcpTimer)
      this.mcpReporter.dispose()
      this.own(null)
      await this.interrupt()
      await this.proc?.close(opts.quick ? QUICK_CLOSE_MS : undefined)
    })()
    if (thread) {
      const settled = done.catch(() => undefined)
      closingThreads.set(thread, settled)
      void settled.then(() => {
        if (closingThreads.get(thread) === settled) closingThreads.delete(thread)
      })
    }
    try {
      await done
    } finally {
      this.ctx.extensions?.dispose?.()
    }
  }
}

/** 告诉 Codex 项目还有哪些文件夹（docs/ui/multi-root-projects.md §3.3） */
export function extraDirsNote(dirs: readonly string[]): string {
  return [
    'This project also includes these folders besides the working directory. You can read and edit files in them:',
    ...dirs.map(dir => `- ${dir}`),
  ].join('\n')
}

/** Agnes 没用上的原因说成一句话（强制档报错、日志；界面按 kind 自己翻译） */
export function agnesIssueText(issue: AgnesIssue): string {
  switch (issue.kind) {
    case 'foreign':
      return `Codex 里的 Agnes 组件登记指向 ${issue.location ?? '别处'}，不是像素星空自带的`
    case 'hooks':
      return 'Agnes 的钩子还没被信任，在 Codex 里运行 /hooks 把它标为信任后重新打开会话'
    case 'settings':
      return '设置改过了，重新打开这个会话后生效'
    case 'route':
      return '当前线路不支持 Agnes 派遣建议'
    default:
      return issue.message ?? '内置组件没有启动'
  }
}
