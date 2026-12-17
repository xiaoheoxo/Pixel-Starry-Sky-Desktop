// Codex 经网关时的模型目录（docs/ui/context-settings-branch-switch.md §2.3.1，D173）：Codex 把 model_context_window
// 限制在模型资料的 max_context_window 以内，没有资料的模型（grok、glm……）上限只有 272000，还报「没有模型资料」。
// 需要时生成一份 model_catalog_json：自带目录（codex debug models --bundled）加上这个模型的一项。
// 没有资料的模型照 Codex 的默认资料，只改窗口；默认资料的提示词不在目录里，按版本实测一次（假服务记下第一条 developer 消息）
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Launcher } from '../adapter'
import { killTree, run, removeTree } from '../exec'
import { logger } from '../log'

const log = logger('engine.codex')

/** 目录里的一项：只认用到的几个字段，其余原样带上 */
export interface CatalogModel {
  slug: string
  context_window?: number | null
  max_context_window?: number | null
  [key: string]: unknown
}

/** Codex 默认资料的窗口（没有资料的模型） */
export const FALLBACK_WINDOW = 272_000

/**
 * 没有资料的模型：照 Codex 默认资料的一项（实测发出的请求和默认资料一致），只改窗口。
 * 字段是 Codex 0.163 的必填项；其余缺省值和默认资料一样。
 * images：这个模型能不能看图（平台线路按模型能力表）。写成只收文字时，Codex 会把历史里的图换成一句文字再发；
 * 不写时 Codex 当它能看，换到不能看图的模型后旧截图照发，上游报错、会话卡死（0.169 实测）。undefined 不写
 */
export function fallbackEntry(
  slug: string,
  window: number,
  instructions: string,
  images?: boolean,
  audio?: boolean,
): CatalogModel {
  return {
    slug,
    display_name: slug,
    context_window: window,
    max_context_window: window,
    supported_reasoning_levels: [],
    shell_type: 'default',
    visibility: 'none',
    supported_in_api: true,
    priority: 99,
    support_verbosity: false,
    truncation_policy: { mode: 'bytes', limit: 10_000 },
    experimental_supported_tools: [],
    base_instructions: instructions,
    ...(images === undefined && !audio ? {} : { input_modalities: modalities(images !== false, !!audio) }),
  }
}

const modalities = (images: boolean, audio: boolean): string[] => [
  'text',
  ...(images ? ['image'] : []),
  ...(audio ? ['audio'] : []),
]

/** 自带目录里的一项加上能听音频（Codex 不写 input_modalities 时当作能看图） */
function withAudio(entry: CatalogModel): CatalogModel {
  const own = Array.isArray(entry.input_modalities) ? (entry.input_modalities as unknown[]) : ['text', 'image']
  return own.includes('audio') ? entry : { ...entry, input_modalities: [...own, 'audio'] }
}

/** 型号系列：gpt-6.2-sol → 系列 gpt-sol、版本 [6, 2]；认不出返回 null */
function seriesOf(slug: string): { family: string; version: number[] } | null {
  const m = /^([a-z]+)-(\d+(?:\.\d+)*)-([a-z]+)$/i.exec(slug)
  return m ? { family: `${m[1]}-${m[3]}`.toLowerCase(), version: m[2].split('.').map(Number) } : null
}

const newerVersion = (a: number[], b: number[]): boolean => {
  for (let i = 0; i < Math.max(a.length, b.length); i++)
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0)
  return false
}

/** Codex 在模型目录里控制 request_user_input_async 放行的能力名（实测 0.169） */
export const ASYNC_ASK_TOOL = 'send_user_message_async'

/**
 * 没资料的新模型的推理档位与实验工具：抄 Codex 自带资料里同一系列、版本最高、有档位的那个（gpt-6.2-sol 抄 gpt-6.1-sol）。
 * 默认资料的档位是空的，Codex 会把模型报成不能调强度（平台上 Codex 还没收录的 6.2 系列就是这样）。
 * 找不到同系列的（自定义接口的 deepseek 之类）返回空，照旧不写
 */
export function reasoningFromSibling(bundled: readonly CatalogModel[], slug: string): Partial<CatalogModel> {
  const own = seriesOf(slug)
  if (!own) return {}
  let best: { entry: CatalogModel; version: number[] } | null = null
  for (const entry of bundled) {
    const s = seriesOf(entry.slug)
    const levels = entry.supported_reasoning_levels
    if (!s || s.family !== own.family || !Array.isArray(levels) || !levels.length) continue
    if (!best || newerVersion(s.version, best.version)) best = { entry, version: s.version }
  }
  if (!best) return {}
  const { supported_reasoning_levels, default_reasoning_level, experimental_supported_tools } = best.entry
  const tools = Array.isArray(experimental_supported_tools)
    ? experimental_supported_tools.filter((t): t is string => typeof t === 'string')
    : []
  return {
    supported_reasoning_levels,
    ...(default_reasoning_level === undefined ? {} : { default_reasoning_level }),
    ...(tools.length ? { experimental_supported_tools: tools } : {}),
  }
}

/** 生成目录时的附加项：ultrafast 见 withUltrafast；images 见 fallbackEntry（只用于 Codex 没资料的模型） */
export interface CatalogExtras {
  ultrafast?: boolean
  images?: boolean
  /** 这个模型能听音频（docs/ui/codex-audio-input.md §2）：input_modalities 加 audio，自带目录里有的也复制一项 */
  audio?: boolean
  /**
   * 是否允许模型调用异步提问 request_user_input_async：true 确保含 send_user_message_async，false 剔除，undefined 不改动原项
   */
  asyncAsk?: boolean
  /**
   * 自动审核用的模型（docs/ui/codex-auto-review-model.md）；不给就用对话的模型。写进这一项的 auto_review_model_override：
   * 不写的话 Codex 拿到目录文件后会改用自带目录里隐藏的 codex-auto-review（实测 0.169），经网关的线路上没有它
   */
  reviewModel?: string | null
  /**
   * 经网关时子智能体会用到、线路里也有的模型（docs/ui/codex-subagent-model.md §10）：自带目录里没有的补一项，
   * Codex 才知道它的窗口和强度档
   */
  extraModels?: readonly string[]
  /**
   * 自己登录、不经网关（docs/ui/persistent-effort.md §8）：以 Codex 刷新后的模型表为底（codex debug models，含登录后远程下发的
   * 模型和档位，如 GPT-6.3 Astra 的 Persistent），读不到再用自带表。Codex 拿到目录文件后就不再用远程表，只用自带表会盖掉它们
   */
  live?: boolean
}

/** 按 asyncAsk 增删目录项的 send_user_message_async，无变化时返回原引用 */
export function withAsyncAsk(entry: CatalogModel, asyncAsk?: boolean): CatalogModel {
  if (asyncAsk === undefined) return entry
  const tools = Array.isArray(entry.experimental_supported_tools)
    ? entry.experimental_supported_tools.filter((t): t is string => typeof t === 'string')
    : []
  const has = tools.includes(ASYNC_ASK_TOOL)
  if (asyncAsk === has) return entry
  return {
    ...entry,
    experimental_supported_tools: asyncAsk ? [...tools, ASYNC_ASK_TOOL] : tools.filter(t => t !== ASYNC_ASK_TOOL),
  }
}

/** 平台线路的 Ultrafast 档位（Codex 目录里 service_tiers 的一项）；Fast 一起声明，没有资料的模型原本两个都没有 */
const ULTRAFAST_TIER = { id: 'ultrafast', name: 'Ultrafast', description: 'Lowest latency; higher usage' }
const PRIORITY_TIER = { id: 'priority', name: 'Fast', description: 'Faster responses; higher usage' }

/** 给一项加上 Fast、Ultrafast 档位（已有的不重复、不改） */
export function withUltrafast(entry: CatalogModel): CatalogModel {
  const tiers = Array.isArray(entry.service_tiers) ? (entry.service_tiers as Array<{ id?: unknown }>) : []
  const has = (id: string): boolean => tiers.some(t => t && typeof t === 'object' && t.id === id)
  const speed = Array.isArray(entry.additional_speed_tiers) ? (entry.additional_speed_tiers as unknown[]) : []
  return {
    ...entry,
    service_tiers: [
      ...tiers,
      ...(has('priority') ? [] : [PRIORITY_TIER]),
      ...(has('ultrafast') ? [] : [ULTRAFAST_TIER]),
    ],
    additional_speed_tiers: speed.includes('fast') ? speed : [...speed, 'fast'],
  }
}

/**
 * 要不要生成目录、生成什么（纯函数）。window 是填的窗口，auto 是按系列自动定的：
 * - 自带目录里有这个模型：填的窗口大于它的上限才复制这一项改窗口，否则 null（只带 model_context_window 就够）；
 * - 没有：加一项默认资料，窗口取 填的 ?? 自动的 ?? 默认的 272000，推理档位抄同系列的（reasoningFromSibling）；没有提示词时 null（照现在用默认资料）
 * extras.ultrafast：平台线路上这个模型能开 Ultrafast，这一项要声明 Fast、Ultrafast 档位（有资料的模型因此也要复制一份）；
 * extras.images：没资料的模型能不能看图
 * extras.reviewModel：自动审核用别的模型时，有资料的模型也要复制一份写上；生成的这一项总写上审核模型（默认对话模型）
 */
export function catalogWith(
  bundled: readonly CatalogModel[],
  model: string,
  window: number | null,
  auto: number | null,
  instructions: string | null,
  extras: CatalogExtras = {},
): { models: CatalogModel[] } | null {
  const ultrafast = extras.ultrafast === true
  const review = extras.reviewModel || model
  const decorate = (entry: CatalogModel): CatalogModel => ({
    ...withAsyncAsk(ultrafast ? withUltrafast(entry) : entry, extras.asyncAsk),
    auto_review_model_override: review,
  })
  // 子智能体要用、自带目录里没有的模型：照默认资料补一项（没有提示词资料时补不了）
  const added: CatalogModel[] = instructions
    ? [...new Set(extras.extraModels ?? [])]
        .filter(id => id !== model && !bundled.some(m => m.slug === id))
        .map(id => ({
          ...fallbackEntry(id, FALLBACK_WINDOW, instructions, extras.images),
          ...reasoningFromSibling(bundled, id),
        }))
    : []
  const own = bundled.find(m => m.slug === model)
  if (own) {
    const max = own.max_context_window ?? own.context_window ?? FALLBACK_WINDOW
    const wider = !!window && window > max
    const asyncChanged = withAsyncAsk(own, extras.asyncAsk) !== own
    // 不给目录文件时 Codex 的自动审核本来就用对话的模型：只有窗口变宽、开 Ultrafast、换审核模型、改异步提问能力或要补子智能体模型时才生成
    // 要能听就总生成：自带目录本来就写了 audio 时返回 null，宿主会以为没写、把音频降成路径
    const audio = extras.audio === true
    if (!wider && !ultrafast && review === model && !asyncChanged && !added.length && !audio) return null
    const sized = wider ? { ...own, context_window: window, max_context_window: window } : own
    const changed = decorate(audio ? withAudio(sized) : sized)
    return { models: [...bundled.map(m => (m === own ? changed : m)), ...added] }
  }
  if (!instructions) return null
  return {
    models: [
      ...bundled,
      decorate({
        ...fallbackEntry(model, window ?? auto ?? FALLBACK_WINDOW, instructions, extras.images, extras.audio),
        ...reasoningFromSibling(bundled, model),
      }),
      ...added,
    ],
  }
}

/** 隔离的环境：空的临时 CODEX_HOME，不读用户的配置、不写用户的数据 */
function isolated(env: NodeJS.ProcessEnv, home: string): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env, CODEX_HOME: home, PIXELSKY_CATALOG_KEY: 'x' }
  delete out.CODEX_SQLITE_HOME
  const noProxy = [out.NO_PROXY ?? out.no_proxy, '127.0.0.1', 'localhost'].filter(Boolean).join(',')
  out.NO_PROXY = out.no_proxy = noProxy
  return out
}

/** 删临时目录：Codex 刚退出时 sqlite 可能还占着，失败就留给系统清理 */
function removeLater(dir: string): void {
  setTimeout(() => {
    try {
      removeTree(dir, { maxRetries: 3, retryDelay: 200 })
    } catch {
      // 临时目录，删不掉也不影响
    }
  }, 500).unref?.()
}

/** codex debug models 的输出；不是目录时 null */
function parseCatalog(stdout: string): CatalogModel[] | null {
  try {
    const parsed = JSON.parse(stdout) as { models?: unknown }
    if (!Array.isArray(parsed.models)) return null
    return parsed.models.filter(
      (m): m is CatalogModel => !!m && typeof m === 'object' && typeof (m as CatalogModel).slug === 'string',
    )
  } catch {
    return null
  }
}

/** 自带目录（codex debug models --bundled）；旧版 Codex 没有这个命令、出错时 null */
export async function readBundledCatalog(launcher: Launcher, env: NodeJS.ProcessEnv): Promise<CatalogModel[] | null> {
  const home = mkdtempSync(join(tmpdir(), 'pixelsky-codex-catalog-'))
  try {
    const r = await run(launcher, ['debug', 'models', '--bundled'], isolated(env, home), 20_000)
    return r.ok ? parseCatalog(r.stdout) : null
  } finally {
    removeLater(home)
  }
}

/**
 * 刷新后的目录（codex debug models，不带 --bundled）：用会话真实的环境（用户的 CODEX_HOME 和登录），
 * Codex 先按登录拉远程模型表、再输出它实际会用的目录。没登录时 Codex 自己退回自带表；出错、超时 null
 */
export async function readRefreshedCatalog(launcher: Launcher, env: NodeJS.ProcessEnv): Promise<CatalogModel[] | null> {
  const r = await run(launcher, ['debug', 'models'], env, 15_000)
  const models = r.ok ? parseCatalog(r.stdout) : null
  return models?.length ? models : null
}

/** 刷新后的目录缓存多久：远程表会变，不能像自带表那样按版本一直用 */
export const LIVE_CATALOG_TTL = 10 * 60_000

/**
 * Codex 默认资料的提示词：本机起一个假的 Responses 服务，用空的临时 CODEX_HOME 启动 app-server 发一句，
 * 记下请求里的第一条 developer 消息（就是默认资料的 base_instructions）。拿不到时 null
 */
export async function captureFallbackInstructions(
  launcher: Launcher,
  env: NodeJS.ProcessEnv,
  timeoutMs = 30_000,
): Promise<string | null> {
  const home = mkdtempSync(join(tmpdir(), 'pixelsky-codex-catalog-'))
  let captured: string | null = null
  let finish!: () => void
  const done = new Promise<void>(resolve => (finish = resolve))
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', chunk => (body += chunk))
    req.on('end', () => {
      try {
        const input = (JSON.parse(body) as { input?: unknown }).input
        const first = Array.isArray(input)
          ? (input as Array<{ role?: unknown; content?: Array<{ text?: unknown }> }>).find(x => x.role === 'developer')
          : undefined
        const text = first?.content?.[0]?.text
        if (typeof text === 'string' && text.trim()) captured = text
      } catch {
        // 不是我们要的请求
      }
      // 回一个出错，Codex 不再往下做
      res.writeHead(400, { 'Content-Type': 'application/json' }).end('{"error":{"message":"probe"}}')
      finish()
    })
  })
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => resolve())
    })
    const port = (server.address() as { port: number }).port
    const provider = `{ name = "probe", base_url = "http://127.0.0.1:${port}/v1", wire_api = "responses", env_key = "PIXELSKY_CATALOG_KEY", request_max_retries = 0, stream_max_retries = 0 }`
    const child = spawn(
      launcher.command,
      [
        ...launcher.args,
        'app-server',
        '--listen',
        'stdio://',
        '-c',
        `model_providers.probe=${provider}`,
        '-c',
        'model_provider="probe"',
        '-c',
        'model="pixelsky-probe-model"',
      ],
      { cwd: home, env: isolated(env, home), windowsHide: true, stdio: 'pipe' },
    )
    child.on('error', () => finish())
    child.on('exit', () => finish())
    child.stderr.on('data', () => {})
    child.stdin.on('error', () => {})
    let buf = ''
    let threadId: string | null = null
    const send = (id: number, method: string, params: unknown): void => {
      child.stdin.write(JSON.stringify({ id, method, params }) + '\n')
    }
    child.stdout.on('data', (data: Buffer) => {
      buf += data.toString('utf8')
      let i
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i)
        buf = buf.slice(i + 1)
        let msg: { id?: number; result?: { thread?: { id?: string } } }
        try {
          msg = JSON.parse(line) as typeof msg
        } catch {
          continue
        }
        if (msg.id === 1) {
          child.stdin.write(JSON.stringify({ method: 'initialized' }) + '\n')
          send(2, 'thread/start', { cwd: home })
        } else if (msg.id === 2 && !threadId) {
          threadId = msg.result?.thread?.id ?? null
          if (!threadId) finish()
          else send(3, 'turn/start', { threadId, input: [{ type: 'text', text: 'hi' }] })
        }
      }
    })
    send(1, 'initialize', { clientInfo: { name: 'pixelsky-catalog', version: '0' } })
    const timer = setTimeout(finish, timeoutMs)
    await done
    clearTimeout(timer)
    killTree(child)
    return captured
  } catch (error) {
    log.info('capture codex fallback instructions failed', { error: (error as Error).message })
    return null
  } finally {
    server.close()
    removeLater(home)
  }
}

/**
 * 每个适配器一个：自带目录和默认提示词按 Codex 的路径和版本缓存（提示词另存到临时目录，重启应用不用再测）；
 * file() 返回要交给 model_catalog_json 的文件路径，不需要时 null
 */
export class CodexCatalog {
  private readonly cache = new Map<string, Promise<{ bundled: CatalogModel[] | null; instructions: string | null }>>()
  /** 刷新后的目录：按 Codex 路径、版本、CODEX_HOME 缓存 LIVE_CATALOG_TTL；读不到也记住，期间不再每次等它 */
  private readonly live = new Map<string, { at: number; models: Promise<CatalogModel[] | null> }>()
  constructor(private readonly dir = join(tmpdir(), 'pixelsky-codex-catalog')) {}

  private sources(launcher: Launcher, version: string | null, env: NodeJS.ProcessEnv) {
    const key = createHash('sha256')
      .update(JSON.stringify([launcher.command, launcher.args, version]))
      .digest('hex')
      .slice(0, 16)
    let hit = this.cache.get(key)
    if (!hit) {
      hit = (async () => {
        const bundled = await readBundledCatalog(launcher, env)
        if (!bundled) return { bundled: null, instructions: null }
        const saved = join(this.dir, `instructions-${key}.txt`)
        let instructions: string | null = null
        try {
          instructions = readFileSync(saved, 'utf8') || null
        } catch {
          instructions = await captureFallbackInstructions(launcher, env)
          if (instructions)
            try {
              mkdirSync(this.dir, { recursive: true })
              writeFileSync(saved, instructions)
            } catch {
              // 存不下次再测
            }
        }
        return { bundled, instructions }
      })()
      this.cache.set(key, hit)
      // 失败了下次再试（Codex 正在更新、临时目录写不了）
      void hit.then(r => {
        if (!r.bundled) this.cache.delete(key)
      })
    }
    return hit
  }

  private refreshed(
    launcher: Launcher,
    version: string | null,
    env: NodeJS.ProcessEnv,
  ): Promise<CatalogModel[] | null> {
    const key = JSON.stringify([launcher.command, launcher.args, version, env.CODEX_HOME ?? ''])
    const now = Date.now()
    const hit = this.live.get(key)
    if (hit && now - hit.at < LIVE_CATALOG_TTL) return hit.models
    const models = readRefreshedCatalog(launcher, env)
    this.live.set(key, { at: now, models })
    return models
  }

  /** liveEnv：extras.live 时读刷新后目录用的环境（会话真实的环境）；不给就只用自带表 */
  async file(
    launcher: Launcher,
    version: string | null,
    env: NodeJS.ProcessEnv,
    model: string,
    window: number | null,
    auto: number | null,
    extras: CatalogExtras = {},
    liveEnv?: NodeJS.ProcessEnv,
  ): Promise<string | null> {
    const live = extras.live && liveEnv ? this.refreshed(launcher, version, liveEnv) : null
    const [{ bundled, instructions }, refreshed] = await Promise.all([this.sources(launcher, version, env), live])
    const base = refreshed ?? bundled
    if (!base) return null
    const catalog = catalogWith(base, model, window, auto, instructions, extras)
    if (!catalog) return null
    const text = JSON.stringify(catalog)
    const path = join(this.dir, `catalog-${createHash('sha256').update(text).digest('hex').slice(0, 16)}.json`)
    try {
      mkdirSync(this.dir, { recursive: true })
      writeFileSync(path, text)
      return path
    } catch (error) {
      log.warn('write codex catalog failed', { error: (error as Error).message })
      return null
    }
  }
}
