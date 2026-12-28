// Claude Code 适配器
import { homedir } from 'node:os'
import { basename, delimiter, dirname, join } from 'node:path'
import {
  EFFORTS,
  codedError,
  effectiveSubagent,
  type AgentRuns,
  type SubagentUsage,
  type ContextWindows,
  type Effort,
  type EngineCatalog,
  type EngineInfo,
  type EngineModel,
  type EngineUpdateResult,
  type Item,
  type ModelTurnUsage,
  type SessionRecord,
  viaGateway,
} from '@pixelsky/protocol'
import { QUICK_CLOSE_MS } from '../adapter'
import type {
  AccountProbe,
  CloseOptions,
  EngineAdapter,
  EngineSession,
  Launcher,
  SideLook,
  LoginProcess,
  SessionContext,
  TuiLaunch,
} from '../adapter'
import type { QuotaReading } from '../quota'
import { engineEnv, systemProxyEnv } from '../env'
import { globalNpm, npmForInstall, npmInstallGlobal, withPath, type NodeRuntime } from '../npm'
import { IS_WINDOWS, outputTail, run, runInteractive, runStream, startupReason } from '../exec'
import { npmPrefixOf } from '../codex/update'
import { engineBase } from '../registry'
import { Rerun } from '../rerun'
import {
  ClaudeUserRules,
  claudeAccountEnv,
  claudeRealDir,
  configDirBusy,
  forgetClaudeAccount,
  holdConfigDir,
  nativeMcpServers,
  writeAccountMcpFile,
  prepareClaudeAccount,
} from './accounts'
import { claudeInstaller, customClaude, discoverClaude, parseAuthStatus, type ClaudeDiscovery } from './discover'
import { claudePlanFor } from './tier'
import { oneShotOnce, rewindFilesOnce, sideQuestionOnce, type HelperTarget, type RewindFilesReply } from './helper'
import { OneShotError, type OneShotReply, type OneShotRequest } from '../oneshot'
import { ClaudeProcess, ownClaudePids, type ClaudeProcessPurpose } from './process'
import { procTable } from '../proc-table'
import { claudeLoginTimes, describeLoginTimes } from './credentials'
import { LoginGate, RESUME_GATE_MIN_MS } from './login-gate'
import { logger } from '../log'
import { parseClaudeUsage, unknownControl } from './quota'
import { obj, str } from './shape'
import {
  ClaudeSession,
  claudeTuiArgs,
  claudeSettingsArgument,
  reservedClaudeArg,
  type ClaudeLaunchOptions,
} from './session'
import { loadSavedRuns, loadSubagentTranscript, loadSubagentUsage, usageSince } from './runs'
import {
  anchorPosition,
  claudeSessionDir,
  claudeTranscriptExists,
  defaultProjectsDir,
  findClaudeTranscript,
  findLeafAnchor,
  findRewindAnchor,
  pointLastPrompt,
} from './transcript'
import {
  liveClaudeSessions,
  listClaudeSessions,
  newerTurns,
  readClaudeSession,
  settingsSince,
  lastUsageOf,
  type ClaudeSessionList,
  type ListOptions,
  type LiveState,
  type NativeRead,
  type NewerTurns,
  type ReadOptions,
} from './native'
import type { SettingsChange } from '../native/types'
import { bareModel } from './transcript-index'
import { LONG_CONTEXT_ENV, claudeModelName, windowSettings } from './long-context'
import { appPromptFile } from './auto-plan'

export interface ClaudeAdapterOptions {
  networkGuard?: (env: NodeJS.ProcessEnv) => Promise<void>
  sessionEnv?: (record: SessionRecord) => NodeJS.ProcessEnv
  /** 用户在设置里替换的命令（绝对路径或 PATH 上的命令名，docs/ui/engine-launch.md） */
  overridePath?: () => string | null
  /** 基础环境变量（默认 process.env，启动前会清理） */
  env?: NodeJS.ProcessEnv
  /** 用户在设置里追加的环境变量（在清理后的基础环境之上；平台会话的网关变量仍然最后覆盖） */
  extraEnv?: () => Record<string, string>
  /** 系统代理（http://主机:端口）；没开代理、开关关了时为 null。用户自己设了代理变量时不用（env.ts systemProxyEnv） */
  systemProxy?: () => string | null
  /** 设置 › 本机引擎里的引擎级选项（输出风格、允许提问、自动压缩触发点、追加参数、接收其他会话的消息），每次启动进程时读 */
  launchOptions?: () => ClaudeLaunchOptions & {
    autoCompactPct: number | null
    autoCompactTokens?: number | null
    /** 子代理的默认模型 / 强度 / 让不让派（设置 › 子智能体 › 对话里的子代理）；会话自己设过的优先 */
    subagentModel?: string | null
    subagentEffort?: Effort | null
    contextWindows?: ContextWindows
    /** 多步任务自动列计划（docs/ui/progress-card.md §10）；没给时开 */
    autoPlan?: boolean
  }
  /** 桌面端的私有 Node.js：官方安装器装不上时改用 npm，没装 Node.js 就先装它；补在 PATH 最后（docs/ui/engine-update.md §7） */
  nodeRuntime?: NodeRuntime
  /** 测试用：直接指定要启动的程序，跳过查找和检测 */
  launcher?: Launcher
  /** 测试用：Claude 会话记录目录 */
  projectsDir?: string
  /** 明确通过真实追加输入验证后由宿主开放；桌面正式配置当前不设置。 */
  steeringValidated?: boolean
  /** 当前订阅账号的目录（docs/ui/engine-accounts-claude.md）；null 是原来的配置目录 */
  account?: (id?: string) => string | null
  /** 引擎数据目录：「始终允许（所有项目）」在添加的账号下记在这里（claude-user-rules.json） */
  dataDir?: string
}

/**
 * 输出风格 / 模型列表的缓存时间；过期后先返回旧值、后台刷新（每次刷新都要起一个 claude.exe 握手）。
 * 换账号、登录退出、改路径 / 参数、安装更新、重新检测都会清缓存（dropCatalog），和有效期无关；
 * 只有在 ~/.claude 里改输出风格、Claude Code 自己后台升级这类变化要等过期（docs/memory-tier2.md §1）
 */
export const CATALOG_TTL = 6 * 60 * 60_000
/** 后台刷新握手失败、留着旧列表时，隔多久再试 */
const CATALOG_RETRY = 60_000
/**
 * 临时进程（握手、读额度、预热）的参数：stream-json 收发控制请求，不发消息。
 * 不起用户配置的 MCP 服务器（--strict-mcp-config，又没给 --mcp-config）：用不到，npx 起服务器能让一次握手拖到二十多秒、和会话抢资源
 */
const PROBE_ARGS = [
  '-p',
  '--input-format',
  'stream-json',
  '--output-format',
  'stream-json',
  '--verbose',
  '--strict-mcp-config',
]
/**
 * 临时进程用完：先关输入让它自己退出，这么久没退才强制结束（docs/ui/claude-login-recovery.md §1 第 2 条）。
 * 正在刷新登录时被强制结束，服务器已经换了新凭据、新的却没写回文件，登录就丢了
 */
export const PROBE_CLOSE_MS = 3_000
/** 预热进程就是为了把登录刷新完，多给些时间 */
const WARMUP_CLOSE_MS = 10_000

const log = logger('engine.claude')

function isEffort(x: unknown): x is Effort {
  return typeof x === 'string' && (EFFORTS as readonly string[]).includes(x)
}

/** 握手进程（主目录、PROBE_ARGS、自己的账号环境）initialize 回包里的整份目录 */
function catalogFromInit(init: Record<string, unknown>): EngineCatalog {
  const styles = Array.isArray(init.available_output_styles)
    ? init.available_output_styles.filter((x): x is string => typeof x === 'string')
    : []
  return {
    outputStyles: styles,
    currentOutputStyle: typeof init.output_style === 'string' ? init.output_style : null,
    models: claudeModels(init.models),
  }
}

/**
 * 握手回包里的 models（Claude Code 的字段：value、displayName、description、resolvedModel、supportsEffort、supportedEffortLevels）
 * 转成目录模型。value 为 default 的一项不进列表（界面已有「默认」行）。
 */
export function claudeModels(raw: unknown): EngineModel[] {
  if (!Array.isArray(raw)) return []
  const out: EngineModel[] = []
  for (const m of raw as unknown[]) {
    if (!m || typeof m !== 'object') continue
    const o = m as Record<string, unknown>
    if (typeof o.value !== 'string' || o.value === 'default') continue
    const levels = o.supportsEffort === false || !Array.isArray(o.supportedEffortLevels) ? [] : o.supportedEffortLevels
    out.push({
      id: o.value,
      label: typeof o.displayName === 'string' && o.displayName ? o.displayName : o.value,
      description: typeof o.description === 'string' ? o.description : undefined,
      resolved: typeof o.resolvedModel === 'string' ? o.resolvedModel : undefined,
      efforts: levels.filter(isEffort),
      defaultEffort: null,
      inputModalities: ['text', 'image'],
      isDefault: false,
    })
  }
  return out
}

/** 平台线路在请求重试设置为「跟随引擎」时的上限；自定义了就按自定义（docs/ui/error-retry.md） */
export const PLATFORM_MAX_RETRIES = 3

/**
 * 完整模型名对应的别名（模型目录里 opus → claude-opus-5-5）：找不到就原样用。
 * default 也指向某个完整名：优先用具体的别名，免得「改成 opus」记成「跟随默认」
 */
export function modelAlias(models: readonly Pick<EngineModel, 'id' | 'resolved'>[], model: string): string {
  const hit = models.find(m => m.resolved === model && m.id !== 'default') ?? models.find(m => m.resolved === model)
  return hit?.id ?? model
}

/** /model 结果里的名字（「opus (claude-opus-5-5)」「Opus 5.5」「claude-opus-5-5」）对应的模型目录 id；认不出为 null */
export function pickedModel(models: readonly Pick<EngineModel, 'id' | 'resolved'>[], name: string): string | null {
  const [, shown = '', inner] = /^(.*?)(?: \(([^)]*)\))?$/.exec(name) ?? []
  const long = /1m context/i.test(inner ?? '')
  const lower = shown.toLowerCase()
  // 目录里没有这一项，括号里只是它平时用的模型
  if (/^opusplan/.test(shown)) return shown
  for (const n of [shown, lower, 'claude-' + lower.replace(/[ .]+/g, '-'), long ? '' : inner]) {
    if (!n || n === 'default') continue
    const alias = models.some(m => m.id === n) ? n : modelAlias(models, n)
    if (alias === n && !models.some(m => m.id === n)) continue
    // 选的是 1M 版本：没有对应的一项就认不出，不当成普通版
    return long ? (models.find(m => m.id === `${alias}[1m]`)?.id ?? null) : alias
  }
  // 目录里没有、但写的就是完整名（平台、自定义接口、旧版本模型）
  return [inner, shown].find(n => n && /^[\w./:[\]-]*[-\d][\w./:[\]-]*$/.test(n)) ?? null
}

/** 计划模式里 Claude Code 自动换别的模型发请求的几个 */
const PLAN_SWAPS = /haiku|opusplan/i

export class ClaudeAdapter implements EngineAdapter {
  private cached: ClaudeDiscovery | null = null
  private readonly detection = new Rerun(() => this.detect().then(d => (this.cached = d)))
  private catalogCache: { at: number; value: EngineCatalog } | null = null
  private probing: Promise<EngineCatalog> | null = null
  private probingForce = false
  /** 额度的临时进程（没有会话进程时问 get_usage 用，问完就关）：同一时间最多一个；应用退出时 close() 杀掉 */
  private quotaProbe: { account: string; promise: Promise<QuotaReading> } | null = null
  /** 额度临时进程（当前账号的、账号表里别的账号的）：应用退出时杀掉 */
  private readonly quotaProcs = new Set<ClaudeProcess>()
  /** close() 之后（应用退出）不再起任何额度临时进程 */
  private closedForQuota = false
  /** 这个版本认不认识 get_usage；null 还没试过。dropCatalog()（重新检测 / 更新 / 安装）时清回 null，升级后重新试 */
  private usageRequest: boolean | null = null
  /** 清缓存时自增：握手期间缓存被清过（重新检测 / 更新 / 安装），旧握手的结果不再写进缓存 */
  private catalogGen = 0
  /** 原生安装器和 npm 装的版本号一致，都按这个包查最新版本 */
  readonly npmPackage = '@anthropic-ai/claude-code'
  /** 跨引擎接力：别的引擎期间的聊天直接写进 Claude Code 的会话记录（chat-log.ts） */
  readonly seedsHistory = true

  /** 「始终允许（所有项目）」在添加的账号下由像素星空记（所有账号的会话启动时带上） */
  private readonly userRules: ClaudeUserRules | null
  /** 刷新登录的排队（docs/ui/claude-login-recovery.md §1 第 2 条）；读不到到期时间时打开软件后排一次 */
  private readonly loginGate = new LoginGate(dir => claudeLoginTimes(dir))

  constructor(private readonly opts: ClaudeAdapterOptions = {}) {
    this.userRules = opts.dataDir ? new ClaudeUserRules(join(opts.dataDir, 'claude-user-rules.json')) : null
    this.loginGate.arm()
  }

  /** 电脑从待机唤醒：待机够久时，读不到到期时间的账号下一次后台读取前先预热 */
  resumed(sleptMs: number): void {
    if (sleptMs >= RESUME_GATE_MIN_MS) this.loginGate.arm()
  }

  /** 这个配置目录的登录时间（写日志用，不含凭据）：对话报登录失效时记一笔，分清是自然过期还是被作废 */
  loginTimes(dir: string | null = this.opts.account?.() ?? null): Record<string, unknown> {
    return describeLoginTimes(
      claudeLoginTimes(claudeRealDir(dir ? claudeAccountEnv(this.baseEnv(), dir) : this.baseEnv())),
    )
  }

  /**
   * 起后台临时进程（握手、读额度、账号探测、单独问一次）之前：访问凭据快过期时先只起一个预热进程把登录刷新完，
   * 别的最多等 15 秒。对话进程不走这里
   */
  private async freshLogin(launcher: Launcher, env: NodeJS.ProcessEnv): Promise<void> {
    if (this.closedForQuota) return
    const dir = claudeRealDir(env)
    const started = Date.now()
    const result = await this.loginGate.before(dir, () => this.warmUp(launcher, env))
    if (result === 'skip') return
    log.info('先刷新登录', {
      result,
      waitMs: Date.now() - started,
      // 配置目录的最后一段：原来的是 .claude，添加的账号是 a_xxxx
      dir: basename(dir),
      ...describeLoginTimes(claudeLoginTimes(dir)),
    })
  }

  /** 预热：问一次 get_usage（要用访问凭据，过期了 Claude Code 会先刷新），然后正常关闭、给足时间写回凭据 */
  private async warmUp(launcher: Launcher, env: NodeJS.ProcessEnv): Promise<void> {
    if (this.opts.networkGuard) await this.opts.networkGuard(env)
    if (this.closedForQuota) throw new Error('应用正在退出')
    const proc = this.probeProcess(launcher, env, 'login-warmup')
    try {
      await proc.request('initialize', {}, 30_000)
      if (this.opts.networkGuard) await this.opts.networkGuard(env)
      await proc.request('get_usage', { skip_behaviors: true }, 20_000).catch(() => undefined)
    } finally {
      this.release(proc, WARMUP_CLOSE_MS)
    }
  }

  /** 临时进程：在主目录、带上追加的参数，不处理消息；登记进 quotaProcs，应用退出时 close() 一起结束 */
  private probeProcess(launcher: Launcher, env: NodeJS.ProcessEnv, purpose: ClaudeProcessPurpose): ClaudeProcess {
    const proc = new ClaudeProcess(
      launcher,
      [...PROBE_ARGS, ...this.launchArgs()],
      homedir(),
      env,
      {
        onMessage: () => undefined,
        onControlRequest: () => undefined,
        onControlCancel: () => undefined,
        onExit: () => undefined,
      },
      purpose,
    )
    this.quotaProcs.add(proc)
    return proc
  }

  /** 临时进程用完：关输入让它自己退出，timeoutMs 没退才强制结束；退了再从 quotaProcs 里拿掉 */
  private release(proc: ClaudeProcess, timeoutMs = PROBE_CLOSE_MS): void {
    void proc.close(timeoutMs).finally(() => this.quotaProcs.delete(proc))
  }

  /** 不带订阅账号的环境：配置目录是用户原来的 */
  private baseEnv(): NodeJS.ProcessEnv {
    const base = engineEnv(this.opts.env ?? process.env)
    const extra = this.opts.extraEnv?.() ?? {}
    // 补的代理变量放最后：只在用户没设代理时才有，NO_PROXY 已经并进了用户原有的
    return withPath(
      { ...base, ...extra, ...systemProxyEnv(base, extra, this.opts.systemProxy?.() ?? null) },
      this.opts.nodeRuntime?.paths() ?? [],
    )
  }

  /** 启动 Claude Code 用的环境：选了别的订阅账号时 CLAUDE_CONFIG_DIR 换成那个账号的目录（先准备好目录） */
  private env(dir: string | null | undefined = this.opts.account?.()): NodeJS.ProcessEnv {
    const env = this.baseEnv()
    if (!dir) return env
    this.prepareAccount(env, dir)
    return claudeAccountEnv(env, dir)
  }

  /** 账号目录接回原目录、空闲时同步设置：同一个目录 2 秒内只做一次（env() 调得很频繁）；有进程在用时跳过、下次再做 */
  private readonly prepared = new Map<string, number>()
  private prepareAccount(env: NodeJS.ProcessEnv, dir: string): void {
    if (Date.now() - (this.prepared.get(dir) ?? 0) < 2000) return
    if (prepareClaudeAccount(env, dir)) this.prepared.set(dir, Date.now())
  }

  /** 用这个环境跑一段（子进程）：期间登记这个配置目录在用 */
  private async holding<T>(env: NodeJS.ProcessEnv, fn: () => Promise<T>): Promise<T> {
    const release = holdConfigDir(env.CLAUDE_CONFIG_DIR)
    try {
      return await fn()
    } finally {
      release()
    }
  }

  private discover(force: boolean): Promise<ClaudeDiscovery> {
    if (this.cached && !this.cached.guardBlocked && !force) return Promise.resolve(this.cached)
    // 重新检测时命令或参数可能变了，输出风格列表也要重新握手
    if (force) this.dropCatalog()
    // 强制检测碰上在跑的那次：那次的环境可能是换号前的，跑完再检测一次
    return this.detection.run(force)
  }

  private async detect(): Promise<ClaudeDiscovery> {
    const d: ClaudeDiscovery = this.opts.launcher
      ? {
          info: {
            ...engineBase('claude'),
            status: 'ready',
            version: null,
            path: this.opts.launcher.command,
            message: null,
          },
          launcher: this.opts.launcher,
          projectsDir: this.opts.projectsDir ?? null,
        }
      : await this.detectWith(this.env())
    // 没有 PowerShell / curl 也能一键安装：改用 npm（没装 Node.js 时桌面端先装私有的）；用户替换了命令的不给装
    if (d.info.status === 'missing' && d.info.launch === 'stock' && this.opts.nodeRuntime)
      d.info = { ...d.info, installable: true }
    // 追加了参数：再握手一次。--version 不检查其它参数，写错的参数要以会话的方式启动才报（docs/ui/engine-launch.md §9.2）。
    // 失败只记原因、不标为不可用：这里在主目录启动，相对路径的参数在项目目录里可能是对的
    if (d.launcher && this.launchArgs().length && (d.info.status === 'ready' || d.info.status === 'unauthenticated')) {
      const r = await this.handshake(d.launcher).catch((err: Error) => ({ error: err.message }))
      if (r && 'error' in r) d.info.launchError = r.error
      else if (r) this.catalogCache = { at: Date.now(), value: r.catalog }
    }
    return d
  }

  private detectWith(env: NodeJS.ProcessEnv): Promise<ClaudeDiscovery> {
    return this.holding(env, () => discoverClaude(this.opts.overridePath?.() ?? null, env, {}, this.opts.networkGuard))
  }

  /** 用户追加的启动参数 */
  private launchArgs(): string[] {
    return this.opts.launchOptions?.().args ?? []
  }

  async info(force = false): Promise<EngineInfo> {
    return (await this.discover(force)).info
  }

  async infoForSession(record: SessionRecord): Promise<EngineInfo> {
    const d = await this.discover(false)
    // 网关会话有独立的身份和线路，本机订阅账号的探测失败不阻止网关。
    if (
      record.subscription?.engine === 'claude' &&
      !viaGateway(record) &&
      d.info.status === 'unauthenticated' &&
      !d.guardBlocked
    )
      return { ...d.info, status: 'ready' }
    return d.guardBlocked && viaGateway(record) ? { ...d.info, status: 'unauthenticated' } : d.info
  }

  checkLaunch(command: string | null, args: readonly string[]): void {
    if (command) {
      const custom = customClaude(command, this.env())
      if ('error' in custom) throw new Error(custom.error)
    }
    const reserved = reservedClaudeArg(args)
    if (reserved) throw codedError('launch.reserved', { arg: reserved })
  }

  /**
   * 对话记录目录：固定用原目录的（docs/ui/engine-accounts-claude.md §2.5）。账号目录里的 projects 是联接回来的，
   * 内容一样，但路径换了会让缓存、「同一个会话」的判断对不上
   */
  private projectsDir(): string {
    if (this.opts.projectsDir) return this.opts.projectsDir
    if (this.opts.account?.()) return defaultProjectsDir(this.baseEnv())
    return this.cached?.projectsDir ?? defaultProjectsDir(this.baseEnv())
  }

  private sessionDir(record: SessionRecord): string | null {
    return claudeSessionDir(this.projectsDir(), record.cwd, record.engineSessionId ?? record.id)
  }

  loadRuns(record: SessionRecord): AgentRuns {
    const dir = this.sessionDir(record)
    return dir ? loadSavedRuns(dir) : { workflows: [], agents: [] }
  }

  async rewindAnchor(record: SessionRecord, userItemIds: string[]): Promise<{ at: string | null } | null> {
    const file = findClaudeTranscript(this.projectsDir(), record.cwd, record.engineSessionId ?? record.id)
    if (!file) return null
    // 一条都不给是带上整个会话开分支：截在记录末端
    return userItemIds.length ? findRewindAnchor(file, userItemIds) : findLeafAnchor(file)
  }

  async beforeCompaction(record: SessionRecord, userItemId: string): Promise<boolean> {
    const file = findClaudeTranscript(this.projectsDir(), record.cwd, record.engineSessionId ?? record.id)
    return !!file && (await anchorPosition(file, userItemId)) === 'compacted'
  }

  nativeSessions(cwd: string, opts?: ListOptions): Promise<ClaudeSessionList> {
    return listClaudeSessions(this.projectsDir(), cwd, opts)
  }

  readNativeSession(cwd: string, id: string, opts?: ReadOptions): Promise<NativeRead | null> {
    return readClaudeSession(this.projectsDir(), cwd, id, opts)
  }

  newerNativeTurns(
    cwd: string,
    id: string,
    after: string,
    opts?: { turns?: number; afterTurn?: boolean },
  ): Promise<NewerTurns | null> {
    // 终端里正开着：最后那一轮还没回完的不补（和 Codex 一样），等它结束了下次再补
    const live = this.nativeLive([{ id, mtimeMs: 0 }]).get(id)
    return newerTurns(this.projectsDir(), cwd, id, after, {
      turns: opts?.turns,
      afterTurn: opts?.afterTurn,
      live: live === 'terminal' || live === 'other',
    })
  }

  /** 记录里是完整模型名或显示名，会话设置和模型菜单里是别名（opus）：换回别名，菜单才认得（docs/ui/tui-toggle.md §13） */
  async tuiSettings(
    cwd: string,
    id: string,
    since: number,
    launched: { model: string | null; effort: string | null },
    record: SessionRecord,
  ): Promise<SettingsChange | null> {
    const found = await settingsSince(this.projectsDir(), cwd, id, since, launched)
    if (!found) return null
    const { picked, pending, ...changed } = found
    if (!changed.model && !picked) return changed
    // 平台 / 自定义接口的模型名就是完整名，不换成本机登录的别名
    const models = viaGateway(record) ? [] : ((await this.catalog().catch(() => null))?.models ?? [])
    const chosen = picked ? pickedModel(models, picked) : null
    const full = (name: string): string => bareModel(models.find(m => m.id === name)?.resolved ?? name)
    // 请求里的名字不带 [1m]：和会话带的、刚选的是同一个时用它们的写法。
    // 刚选的认不出是哪个：先按之前的，发出下一个请求就有完整名了
    const now = changed.model
    const own = [chosen, launched.model].find(n => n && now && full(n) === bareModel(now))
    const model = chosen && (pending || PLAN_SWAPS.test(chosen)) ? chosen : (own ?? (now && modelAlias(models, now)))
    return { effort: changed.effort, ...(model && { model }) }
  }

  tuiRuns(record: SessionRecord, since: number, live: boolean): AgentRuns {
    const dir = this.sessionDir(record)
    return dir ? loadSavedRuns(dir, { since, live }) : { workflows: [], agents: [] }
  }

  async tuiContext(cwd: string, id: string) {
    const u = await lastUsageOf(this.projectsDir(), cwd, id)
    // 和会话进程的 ContextReader 一样：占用 = 输入 + 缓存读 + 缓存写；窗口宿主按模型补
    return u && { ...u, used: u.input + u.cacheRead + u.cacheWrite, window: null }
  }

  hasNativeSession(record: SessionRecord): boolean {
    return claudeTranscriptExists(this.projectsDir(), record.cwd, record.engineSessionId ?? record.id)
  }

  /** pid 登记在 Claude Code 配置目录（projects 的上一级）的 sessions 下 */
  nativeLive(rows: readonly { id: string; mtimeMs: number }[]): Map<string, LiveState> {
    return liveClaudeSessions(dirname(this.projectsDir()), rows, ownClaudePids, procTable)
  }

  subagentTranscript(record: SessionRecord, agentId: string): Item[] {
    const dir = this.sessionDir(record)
    if (!dir) throw new Error('这个会话还没有保存记录')
    return loadSubagentTranscript(dir, agentId, record.cwd)
  }

  subagentUsage(record: SessionRecord): Record<string, SubagentUsage> {
    const dir = this.sessionDir(record)
    return dir ? loadSubagentUsage(dir) : {}
  }

  tuiUsage(record: SessionRecord, since: number): Record<string, ModelTurnUsage> {
    const file = findClaudeTranscript(this.projectsDir(), record.cwd, record.engineSessionId ?? record.id)
    return file ? usageSince(file, since) : {}
  }

  /** 会话进程和辅助进程共用的环境：平台网关变量、重试次数、自动压缩点、文件检查点、插件 PATH */
  private sessionAccount(record: SessionRecord): string | null {
    if (viaGateway(record)) return null
    const id = record.subscription?.engine === 'claude' ? record.subscription.id : undefined
    return this.opts.account?.(id) ?? null
  }

  private launchEnv(
    record: SessionRecord,
    maxRetries: number | null,
    pathDirs: readonly string[] = [],
  ): NodeJS.ProcessEnv {
    // 走网关的会话（像素星空平台、自定义接口）不用订阅账号，配置目录是原来的
    const env = viaGateway(record) ? this.baseEnv() : this.env(this.sessionAccount(record))
    const platformEnv = this.opts.sessionEnv?.(record)
    if (viaGateway(record)) {
      if (!platformEnv?.PIXELSKY_GATEWAY_SETTINGS) throw new Error('本机网关不可用，请重启应用')
      for (const key of Object.keys(env)) {
        if (
          /^(ANTHROPIC_|CLAUDE_CODE_OAUTH_TOKEN|CLAUDE_CODE_USE_BEDROCK|CLAUDE_CODE_USE_VERTEX|CLAUDE_CODE_USE_FOUNDRY)/i.test(
            key,
          )
        )
          delete env[key]
      }
      Object.assign(env, platformEnv)
    }
    if (maxRetries !== null) env.CLAUDE_CODE_MAX_RETRIES = String(maxRetries)
    const launch = this.opts.launchOptions?.()
    // 自动压缩触发点（docs/ui/engine-settings-redesign.md §3.2）：上下文用到窗口的这个百分比时压缩
    if (launch?.autoCompactPct) env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE = String(launch.autoCompactPct)
    // 按 token 数（docs/ui/compact-threshold-custom.md §3）：Claude Code 自带的压缩窗口，它在这个窗口末尾留出余量时压缩
    if (launch?.autoCompactTokens) env.CLAUDE_CODE_AUTO_COMPACT_WINDOW = String(launch.autoCompactTokens)
    // 云端 / 本机模型填的上下文窗口超过 200K 时带 [1m]（GitHub #20）；自定义 API 的名单由网关给
    const long = this.windows(record)?.long ?? []
    if (long.length) env[LONG_CONTEXT_ENV] = JSON.stringify(long)
    // 文件检查点：-p 模式默认不记，回退时要靠它恢复代码（docs/ui/rewind-fork-sidechat.md §1）；
    // 用户设了 CLAUDE_CODE_DISABLE_FILE_CHECKPOINTING 时 Claude Code 自己会关掉
    env.CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING = 'true'
    // 任务清单工具（TaskCreate / TaskUpdate）：-p 模式默认不给模型，不开的话进度卡片和对话里的计划永远出不来；
    // 用户自己设了（包括设成 0）就照用户的
    env.CLAUDE_CODE_ENABLE_TODO_TOOLS ??= '1'
    if (pathDirs.length) env.PATH = [...pathDirs, env.PATH ?? env.Path ?? ''].join(delimiter)
    return env
  }

  /** 这个会话的来源（云端 / 本机）在设置里填的模型窗口；自定义 API 的在接口配置里，由网关处理 */
  private windows(record: SessionRecord): ReturnType<typeof windowSettings> | null {
    if (record.provider) return null
    const windows = this.opts.launchOptions?.().contextWindows
    if (!windows) return null
    const list = { ...windows[record.platform ? 'platform' : 'self'] }
    // 本机模型列表里是别名（opus）：按别名指向的完整模型名也写一份，Claude Code 按哪个名字查都对得上
    for (const m of this.catalogCache?.value.models ?? [])
      if (m.resolved && list[m.id] && !(m.resolved in list)) list[m.resolved] = list[m.id]
    return windowSettings(list)
  }

  private readyLauncher(record: SessionRecord): Launcher {
    const d = this.cached
    if (
      !d?.launcher ||
      (d.info.status !== 'ready' &&
        !(viaGateway(record) && (d.guardBlocked || d.info.status === 'unauthenticated')) &&
        !(record.subscription?.engine === 'claude' && !d.guardBlocked && d.info.status === 'unauthenticated'))
    )
      throw new Error(d?.info.message ?? 'Claude Code 不可用')
    return d.launcher
  }

  createSession(ctx: SessionContext): EngineSession {
    const launcher = this.readyLauncher(ctx.record())
    const d = this.cached!
    // 设置是「跟随引擎」时，平台线路也只重试 PLATFORM_MAX_RETRIES 次：Claude Code 自己默认约 10 次，
    // 网络中途断开时每次都重发整段上下文、重新计费（压缩请求不走缓存，一次就要几毛钱）
    const maxRetries = ctx.maxRetries ?? (ctx.record().platform ? PLATFORM_MAX_RETRIES : null)
    const env = this.launchEnv(ctx.record(), maxRetries, ctx.extensions?.pathDirs)
    const launch = this.opts.launchOptions?.()
    // 子代理的模型和强度（2.1.331 实测有这三个变量）：主模型派活时不用写 model，Claude Code 自己换上；
    // FORCE 让角色文件里写了 model 的也用它。进程启动时读，改了以后宿主换进程接上原对话（turn.ts 的 launch）
    // 没选（跟随主模型）时不动这几个变量：用户自己在引擎的环境变量里设的照旧算数
    const subagent = effectiveSubagent(ctx.record().subagent, launch)
    if (!subagent.off) {
      if (subagent.model) {
        env.CLAUDE_CODE_SUBAGENT_MODEL = claudeModelName(subagent.model, env)
        env.CLAUDE_CODE_SUBAGENT_MODEL_FORCE = '1'
      }
      if (subagent.effort) env.CLAUDE_CODE_SUBAGENT_EFFORT = subagent.effort
    }
    // 添加的订阅账号（走网关的会话不用账号目录）：原文件里的 MCP 服务器每次启动现读，「所有项目」的规则像素星空自己记
    const accountDir = this.sessionAccount(ctx.record())
    const base = this.baseEnv()
    const options = this.opts
    const gateway = viaGateway(ctx.record())
    return new ClaudeSession(ctx, {
      get networkGuard() {
        return gateway ? undefined : options.networkGuard
      },
      account: accountDir ? { dir: accountDir, mcpServers: cwd => nativeMcpServers(base, cwd) } : undefined,
      userRules: this.userRules ?? undefined,
      // shortcut: 删会话时这个小文件不删，多了再跟着会话目录一起清
      sessionRules: this.opts.dataDir
        ? new ClaudeUserRules(join(this.opts.dataDir, 'claude-session-rules', `${ctx.record().id}.json`))
        : undefined,
      maxRetries,
      launch: launch
        ? {
            outputStyle: launch.outputStyle,
            askQuestions: launch.askQuestions,
            args: launch.args,
            peerMessages: launch.peerMessages,
            subagentOff: subagent.off,
            modelSettings: this.windows(ctx.record())?.modelSettings ?? null,
            // 终端模式不加：Claude Code 自己的界面本来就显示任务清单，进度卡片只在界面模式里
            promptFile: appPromptFile(launch.autoPlan !== false, env, this.opts.dataDir, ctx.autoVisuals),
          }
        : undefined,
      launcher,
      env,
      projectsDir:
        this.opts.projectsDir ?? (accountDir ? defaultProjectsDir(base) : (d.projectsDir ?? defaultProjectsDir(env))),
      steeringValidated: this.opts.steeringValidated,
      extensions: ctx.extensions,
      // 会话自己的 initialize 回包不写全局目录：会话在项目目录里启动，模型列表可能被项目设置（availableModels）限定过，
      // 目录有效期 6 小时，写进去会错很久（docs/memory-tier2.md §1）。全局目录只来自主目录的握手和读额度进程
    })
  }

  /**
   * 辅助进程：--resume 这个会话，平台会话带网关设置。要读当前分支（GitHub #82）：回退了还没发新消息时
   * 用 --resume-session-at 截到回退点（和主会话下次启动一样）；否则先让记录的 last-prompt 指向当前末端（pointLastPrompt）
   */
  private async helperTarget(record: SessionRecord): Promise<HelperTarget> {
    const sid = record.engineSessionId
    const file = sid ? findClaudeTranscript(this.projectsDir(), record.cwd, sid) : null
    if (!sid || !file) throw new Error('这个会话还没有 Claude Code 记录')
    // 回退点在压缩之前时 Claude Code 读不到那里（主会话下次启动会自己复制记录接上），辅助进程就按默认的读
    const pending =
      record.pendingRewind && (await anchorPosition(file, record.pendingRewind)) === 'loaded'
        ? record.pendingRewind
        : null
    if (!record.pendingRewind)
      try {
        pointLastPrompt(file, sid)
      } catch {
        // 写不了就按 Claude Code 默认的读
      }
    const env = this.launchEnv(record, null)
    if (!viaGateway(record) && this.opts.networkGuard) await this.opts.networkGuard(env)
    const gateway = viaGateway(record) ? env.PIXELSKY_GATEWAY_SETTINGS : undefined
    return {
      launcher: this.readyLauncher(record),
      cwd: record.cwd,
      env,
      resumeArgs: [
        '--resume',
        sid,
        ...(pending ? [`--resume-session-at=${pending}`] : []),
        ...(gateway ? ['--settings', gateway] : []),
      ],
    }
  }

  /** 回退恢复代码：预览（dryRun）或真的还原到这条用户消息之前（docs/ui/rewind-fork-sidechat.md §1） */
  async rewindFiles(
    record: SessionRecord,
    userItemId: string,
    dryRun: boolean,
    beforeRestore?: (files: string[]) => void,
  ): Promise<RewindFilesReply> {
    return rewindFilesOnce(await this.helperTarget(record), userItemId, dryRun, beforeRestore)
  }

  /**
   * 终端（TUI）模式启动参数（docs/ui/tui-toggle.md §5.2）。
   * 已有 engineSessionId 用 --resume；没有则分配新 id 用 --session-id（宿主写入记录）。
   */
  tuiLaunch(record: SessionRecord, extensions?: import('@pixelsky/protocol').ExtensionLaunch): TuiLaunch {
    if (record.engine !== 'claude') throw new Error('终端模式一期只支持 Claude Code')
    if (this.opts.networkGuard && !viaGateway(record))
      throw new Error('Claude 联网保护无法检查终端中的每次输入，请使用界面模式。')
    const launcher = this.readyLauncher(record)
    // 和界面进程一样：会话 id 是 engineSessionId，没有时用对话 id；记录文件已经有了才 --resume，否则 --session-id 开新的
    // （只看 engineSessionId 有没有不行：新对话第一次切时宿主刚写进去，文件还不存在，--resume 会报找不到会话）
    const engineSessionId = record.engineSessionId ?? record.id
    const resume = claudeTranscriptExists(this.projectsDir(), record.cwd, engineSessionId)
    const maxRetries = record.platform ? PLATFORM_MAX_RETRIES : null
    const env = this.launchEnv(record, maxRetries, extensions?.pathDirs ?? [])
    if (extensions?.env) Object.assign(env, extensions.env)
    const launch = this.opts.launchOptions?.()
    const args = claudeTuiArgs(record, engineSessionId, resume, launch ? { args: launch.args } : undefined)
    for (const dir of record.extraDirs ?? []) args.push('--add-dir', dir)
    for (const path of extensions?.pluginDirs ?? []) args.push('--plugin-dir', path)
    // --mcp-config：扩展的 + 添加的订阅账号原文件里的（与 ClaudeSession.mcpConfigFile 同思路）
    let mcpFile: string | null | undefined = extensions?.mcpFile
    const accountDir = this.sessionAccount(record)
    if (accountDir) {
      try {
        mcpFile =
          writeAccountMcpFile(
            accountDir,
            nativeMcpServers(this.baseEnv(), record.cwd),
            extensions?.mcpFile ?? undefined,
          ) ?? mcpFile
      } catch {
        // 写不了就只带扩展的
      }
    }
    if (mcpFile) args.push('--mcp-config', mcpFile)
    const gateway = viaGateway(record) ? env.PIXELSKY_GATEWAY_SETTINGS : undefined
    if (viaGateway(record) && !gateway) throw new Error('本机网关不可用，请重启应用')
    const modelSettings = this.windows(record)?.modelSettings
    const allow = [...new Set([...(extensions?.allowTools ?? []), ...(this.userRules?.list() ?? [])])]
    const extra: Record<string, unknown> = {
      crossSessionInbound: launch?.peerMessages ? 'accept' : 'refuse',
      ...(launch?.outputStyle ? { outputStyle: launch.outputStyle } : {}),
      ...(modelSettings ? { modelSettings } : {}),
      ...(allow.length ? { permissions: { allow } } : {}),
    }
    const settingsArg = claudeSettingsArgument(gateway, maxRetries, extra)
    if (settingsArg) args.push('--settings', settingsArg)
    return {
      command: launcher.command,
      args: [...launcher.args, ...args],
      env,
      cwd: record.cwd,
      engineSessionId,
    }
  }

  /** 旁聊：带着这个会话的上下文单独问一次，没有工具、不写记录（docs/ui/rewind-fork-sidechat.md §3） */
  async sideQuestion(record: SessionRecord, prompt: string, signal: AbortSignal, look?: SideLook): Promise<string> {
    const target = await this.helperTarget(record)
    return sideQuestionOnce(target, prompt, record.model && claudeModelName(record.model, target.env), signal, look)
  }

  /** 不带会话、用当前订阅账号单独问一次（AI 写提交信息，docs/ui/ai-commit-channels.md §4） */
  async oneShot(req: OneShotRequest, signal: AbortSignal): Promise<OneShotReply> {
    const d = await this.discover(false)
    const status = d.info.status
    if (!d.launcher || status === 'missing' || status === 'outdated' || status === 'unsupported')
      throw new OneShotError('notInstalled', d.info.message ?? 'Claude Code 没有安装')
    if (status === 'unauthenticated') throw new OneShotError('notAuthorized', d.info.message ?? 'Claude Code 没有登录')
    if (status !== 'ready') throw new OneShotError('failed', d.info.message ?? 'Claude Code 不可用')
    const env = this.env()
    await this.freshLogin(d.launcher, env)
    if (this.opts.networkGuard) await this.opts.networkGuard(env)
    return oneShotOnce(d.launcher, env, { ...req, model: req.model && claudeModelName(req.model, env) }, signal)
  }

  /**
   * 输出风格列表：启动一个 Claude Code 进程，只做初始化握手（initialize 控制请求）就结束，
   * 不发消息、不调用模型。握手回包里有 available_output_styles 和 output_style（docs/ui/engine-settings-redesign.md §5）。
   */
  async catalog(force = false, account?: string): Promise<EngineCatalog> {
    if (account !== undefined) {
      const { launcher } = await this.discover(false)
      if (!launcher) throw new Error('Claude Code unavailable')
      const r = await this.handshake(launcher, this.opts.account?.(account))
      if (!r || 'error' in r) throw new Error(r?.error || '读取 Claude 模型失败')
      return r.catalog
    }
    const hit = this.catalogCache
    if (!force && hit) {
      // 过期了也先给旧值，后台刷新一次（同一时间只刷一个，失败就留着旧值）
      if (Date.now() - hit.at >= CATALOG_TTL) void this.refreshCatalog(false).catch(() => undefined)
      return hit.value
    }
    return this.refreshCatalog(force)
  }

  private dropCatalog(): void {
    this.catalogCache = null
    this.catalogGen++
    this.usageRequest = null
  }

  /**
   * 没有会话进程时读一次账号额度（docs/ui/account-quota.md §3.2）：起一个临时进程问 get_usage，问完就关。
   * 有会话进程时宿主改借会话的进程（EngineSession.accountQuota），不走这里
   */
  async accountQuota(): Promise<QuotaReading> {
    if (this.closedForQuota) throw new Error('Claude Code unavailable: 应用正在退出')
    // 改了替换命令正在重新检测：等它做完，否则拿旧命令起进程，回包把旧命令的目录写进缓存
    const d = await (this.detection.pending() ?? this.discover(false))
    if (!d.launcher || d.info.status !== 'ready') return { kind: 'unsupported' }
    if (this.usageRequest === false) return { kind: 'no-request' }
    // 同一时间只起一个，且按账号区分：别的账号的读取还在跑时等它结束再起，不拿它的结果顶替
    const account = d.info.account?.email?.trim().toLowerCase() ?? ''
    for (let running = this.quotaProbe; running; running = this.quotaProbe) {
      if (running.account === account) return running.promise
      await running.promise.catch(() => undefined)
    }
    if (this.closedForQuota) throw new Error('Claude Code unavailable: 应用正在退出')
    const promise = this.probeQuota(d.launcher, this.env(), true).finally(() => {
      if (this.quotaProbe?.promise === promise) this.quotaProbe = null
    })
    this.quotaProbe = { account, promise }
    return promise
  }

  /**
   * 和握手一样在主目录、用自己的账号环境（不带网关变量）；initialize 30 秒、get_usage 20 秒；无论成败都关掉进程（先等它自己退出）。
   * current 为假是读别的订阅账号（账号表）：模型列表和「认不认识 get_usage」不记进缓存
   */
  private async probeQuota(launcher: Launcher, env: NodeJS.ProcessEnv, current: boolean): Promise<QuotaReading> {
    // 目录代次和调用方算 env 在同一个同步段里取：之后清过目录（换账号、改参数），这个进程的回包就不写
    const gen = this.catalogGen
    if (this.closedForQuota) throw new Error('Claude Code unavailable: 应用正在退出')
    await this.freshLogin(launcher, env)
    if (this.closedForQuota) throw new Error('Claude Code unavailable: 应用正在退出')
    if (this.opts.networkGuard) await this.opts.networkGuard(env)
    if (this.closedForQuota) throw new Error('应用正在退出')
    const proc = this.probeProcess(launcher, env, current ? 'quota' : 'account')
    try {
      const init = await proc.request('initialize', {}, 30_000)
      // 当前账号的额度进程和握手进程同源（主目录、同样的参数和环境）：回包就是一份完整目录，顺手写进缓存并续期，
      // 省掉一次只为握手起的进程（docs/memory-tier2.md §1）。握手期间清过缓存（换账号、改参数）就不写
      if (current && gen === this.catalogGen) {
        const catalog = catalogFromInit(init)
        if (catalog.models?.length || catalog.outputStyles.length)
          this.catalogCache = { at: Date.now(), value: catalog }
      }
      const email = str(obj(init.account).email) || null
      let raw: Record<string, unknown>
      try {
        if (this.opts.networkGuard) await this.opts.networkGuard(env)
        raw = await proc.request('get_usage', { skip_behaviors: true }, 20_000)
      } catch (err) {
        if (!unknownControl(err)) throw err
        if (current) this.usageRequest = false
        return { kind: 'no-request' }
      }
      const reading = parseClaudeUsage(raw, Date.now())
      if (current) this.usageRequest = reading.kind !== 'no-request'
      return reading.kind === 'ok' ? { ...reading, account: email, plan: claudePlanFor(reading.plan, env) } : reading
    } finally {
      this.release(proc)
    }
  }

  /** 应用退出：立刻结束还在跑的临时进程（握手、读额度、预热，含正在正常关闭的） */
  async close(opts: CloseOptions = {}): Promise<void> {
    this.closedForQuota = true
    const procs = [...this.quotaProcs]
    this.quotaProcs.clear()
    if (!procs.length) return
    for (const proc of procs) proc.kill()
    let timer: NodeJS.Timeout | undefined
    await Promise.race([
      Promise.all(procs.map(p => p.exitPromise)),
      new Promise<void>(resolve => {
        timer = setTimeout(resolve, opts.quick ? QUICK_CLOSE_MS : 5_000)
      }),
    ])
    clearTimeout(timer)
  }

  private refreshCatalog(force: boolean): Promise<EngineCatalog> {
    if (this.probing) {
      // 正在跑的是后台刷新（可能按旧参数握手）时，force 要等它结束后重新握手一次
      if (force && !this.probingForce) return this.probing.catch(() => undefined).then(() => this.refreshCatalog(true))
      return this.probing
    }
    this.probingForce = force
    const gen = this.catalogGen
    this.probing = this.probe(force)
      .then(({ value, failed }) => {
        // 握手期间缓存被清过：这份结果是按旧参数 / 旧版本得到的，只返回、不缓存
        if (gen !== this.catalogGen) return value
        // 握手失败（引擎可用但没握上手）不当成新鲜：1 分钟后再试，不用等满 30 分钟；
        // 后台刷新时留着旧值，别把能用的列表换成空的（引擎真的不可用时走下面，正常写入空目录）
        if (failed) {
          const old = this.catalogCache
          const keep = !force && old?.value.models?.length ? old.value : value
          this.catalogCache = { at: Date.now() - CATALOG_TTL + CATALOG_RETRY, value: keep }
          return keep
        }
        this.catalogCache = { at: Date.now(), value }
        return value
      })
      .finally(() => {
        this.probing = null
        this.probingForce = false
      })
    return this.probing
  }

  private async probe(force: boolean): Promise<{ value: EngineCatalog; failed: boolean }> {
    // 检测正在进行时（追加了参数会握手）等它做完，它的握手结果就是这里要的
    const d = await (this.detection.pending() ?? this.discover(false))
    if (!force && this.catalogCache && Date.now() - this.catalogCache.at < CATALOG_TTL)
      return { value: this.catalogCache.value, failed: false }
    const usable = !!d.launcher && (d.info.status === 'ready' || d.info.status === 'unauthenticated')
    const r = usable ? await this.handshake(d.launcher!) : null
    if (r && 'catalog' in r) return { value: r.catalog, failed: false }
    return { value: { outputStyles: [], currentOutputStyle: null }, failed: usable }
  }

  /**
   * 以会话的方式启动一个 Claude Code 进程（带上追加的参数），只做初始化握手就结束。
   * 回应前进程就退出了给出原因；超时或别的失败返回 null。
   */
  private async handshake(
    launcher: Launcher,
    dir?: string | null,
  ): Promise<{ catalog: EngineCatalog } | { error: string } | null> {
    const env = this.env(dir)
    await this.freshLogin(launcher, env)
    if (this.opts.networkGuard) await this.opts.networkGuard(env)
    if (this.closedForQuota) throw new Error('应用正在退出')
    const proc = this.probeProcess(launcher, env, 'catalog')
    try {
      const init = await proc.request('initialize', {}, 30_000)
      return { catalog: catalogFromInit(init) }
    } catch (err) {
      if (proc.alive) return null
      return { error: startupReason(proc.stderrTail) || (err as Error).message }
    } finally {
      this.release(proc)
    }
  }

  /**
   * 检查更新：运行 claude update（最多 5 分钟）。没成功、这份又是 npm 全局装的：改用 npm 装到原来的位置（官方源不行再换镜像）。
   * 官方安装器装的不换 npm：会多出一份，检测先找到的还是旧的那份
   */
  async update(onLine: (line: string) => void = () => undefined): Promise<EngineUpdateResult> {
    const d = await this.discover(false)
    if (!d.launcher) throw new Error(d.info.message ?? '没找到 Claude Code')
    const env = this.env()
    const r = await this.holding(env, () => runStream(d.launcher!, ['update'], env, 5 * 60_000, onLine))
    // 版本由宿主重新检测后填上（重新检测会广播给界面）
    let result: EngineUpdateResult = { ok: r.ok, output: outputTail(r), version: null }
    const prefix = !r.ok && d.info.path ? npmPrefixOf(d.info.path, IS_WINDOWS, this.npmPackage) : null
    const npm = prefix ? await npmForInstall(env, this.opts.nodeRuntime, onLine) : null
    if (npm && prefix) {
      onLine('claude update 没成功，改用 npm 更新 Claude Code')
      const n = await this.holding(env, () =>
        npmInstallGlobal({ ...npm, prefix }, this.npmPackage, env, onLine, 5 * 60_000),
      )
      // 两种都没成：把 claude update 的输出也带上
      result = n.ok
        ? n
        : {
            ...n,
            output: `${result.output}
${n.output}`.trim(),
          }
    }
    this.dropCatalog()
    return result
  }

  /** 授权登录：claude auth login（浏览器登录；命令自己会打开浏览器，粘贴授权码从 stdin 写入） */
  async login(method: 'browser' | 'device', onLine: (line: string) => void): Promise<LoginProcess> {
    return this.accountLogin(undefined, method, onLine)
  }

  /** 取消授权：claude auth logout */
  async logout(): Promise<EngineUpdateResult> {
    return this.accountLogout(undefined)
  }

  /** 登录到某个订阅账号的目录（添加账号、重新登录）；dir 为 null 是原来的目录，不传是当前账号 */
  async accountLogin(
    dir: string | null | undefined,
    method: 'browser' | 'device',
    onLine: (line: string) => void,
  ): Promise<LoginProcess> {
    if (method !== 'browser') throw new Error('Claude Code 不支持设备码登录')
    const launcher = await this.loginLauncher()
    const env = this.env(dir)
    if (this.opts.networkGuard) await this.opts.networkGuard(env)
    const release = holdConfigDir(env.CLAUDE_CONFIG_DIR)
    const proc = runInteractive(launcher, ['auth', 'login'], env, onLine)
    void proc.done.finally(release).catch(() => undefined)
    return proc
  }

  /** 退出某个订阅账号（移除账号）；dir 为 null 是原来的目录，不传是当前账号 */
  async accountLogout(dir: string | null | undefined): Promise<EngineUpdateResult> {
    const launcher = await this.loginLauncher()
    const env = this.env(dir)
    const r = await this.holding(env, () => run(launcher, ['auth', 'logout'], env))
    return { ok: r.ok, output: outputTail(r), version: null }
  }

  /** 所有 Claude Code 进程（会话、额度临时进程、登录等）都在登记处记着用哪个配置目录 */
  accountInUse(dir: string): boolean {
    return configDirBusy(dir)
  }

  /** 删除账号：只删账号目录里本机的凭据文件（不退出登录、不联网） */
  accountForget(dir: string): void {
    forgetClaudeAccount(dir)
  }

  /**
   * 临时读一个账号（docs/ui/engine-accounts-claude.md §2.4）：claude auth status 拿登录状态、邮箱、套餐（不调用模型）；
   * 是订阅登录时再起额度临时进程问 get_usage（不发消息，问完就关）
   */
  async accountProbe(dir: string | null): Promise<AccountProbe> {
    const launcher = await this.loginLauncher()
    const env = this.env(dir)
    if (this.opts.networkGuard) await this.opts.networkGuard(env)
    // 账号表逐个探测：这个账号的访问凭据快过期时先预热，免得读状态 / 读额度的临时进程在刷新到一半时被结束
    await this.freshLogin(launcher, env)
    if (this.opts.networkGuard) await this.opts.networkGuard(env)
    const r = await this.holding(env, () => run(launcher, ['auth', 'status', '--json'], env))
    const status = parseAuthStatus(r.stdout)
    if (!status) throw new Error(outputTail(r) || '读不到 Claude Code 的登录状态')
    const email = status.account?.email ?? null
    const plan = claudePlanFor(status.account?.plan, env)
    if (!status.loggedIn) return { signedIn: false, email, plan, quota: null }
    if (status.method !== 'claude.ai') return { signedIn: true, email, plan, quota: null }
    let quota: QuotaReading
    try {
      quota = await this.probeQuota(launcher, env, false)
    } catch (error) {
      // 登录失效：读额度时才发现
      if (/401|unauthori[sz]ed|authentication|log ?in/i.test((error as Error).message))
        return { signedIn: false, email, plan, quota: null }
      throw error
    }
    return { signedIn: true, email, plan, quota }
  }

  private async loginLauncher(): Promise<Launcher> {
    const d = await this.discover(false)
    if (!d.launcher) throw new Error(d.info.message ?? '没找到 Claude Code')
    return d.launcher
  }

  /**
   * 一键安装：先跑官方安装器（最多 10 分钟），装到 ~/.local/bin，检测本来就会找那里；
   * 没有安装器或没装成（常见是连不上 claude.ai）时改用 npm 装 @anthropic-ai/claude-code，
   * 没装 Node.js 就用桌面端给的私有那份（docs/ui/engine-update.md §7）
   */
  async install(onLine: (line: string) => void = () => undefined): Promise<EngineUpdateResult> {
    const env = this.env()
    const installer = claudeInstaller(env)
    const canNpm = !!this.opts.nodeRuntime || !!globalNpm(env)
    if (!installer && !canNpm) throw new Error('没找到 PowerShell / curl，请按提示在终端安装 Claude Code')
    let official: EngineUpdateResult | null = null
    if (installer) {
      const r = await this.holding(env, () => runStream(installer, [], env, 10 * 60_000, onLine))
      official = { ok: r.ok, output: outputTail(r), version: null }
    }
    if (!official?.ok && canNpm) {
      if (official) onLine('官方安装器没装成，改用 npm 安装 Claude Code')
      const npm = await npmForInstall(env, this.opts.nodeRuntime, onLine)
      if (npm) {
        const r = await npmInstallGlobal(npm, this.npmPackage, env, onLine, 10 * 60_000)
        // 两种都没装成：把官方安装器的输出也带上，方便看是哪一步出的错
        official = r.ok || !official ? r : { ...r, output: `${official.output}\n${r.output}`.trim() }
      }
    }
    this.dropCatalog()
    return official!
  }
}
