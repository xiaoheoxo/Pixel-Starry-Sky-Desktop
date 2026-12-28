import { createServer, type Server } from 'node:http'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { describeError, logger, type CompactionRequestReport } from '@pixelsky/engine'
import { SHRINK_IMAGE_FROM, USAGE_ACCOUNT_PIXELSKY, type SessionRecord } from '@pixelsky/protocol'
import type { ResolvedProvider } from '../core/providers/store'
import {
  balanceProblem,
  classifyError,
  geminiPath,
  providerHeaders,
  redact,
  smallModelOf,
  upstreamMessage,
  upstreamUrl,
  type Fetch,
} from '../core/providers/upstream'
import { stripLongContextSuffix } from './pixel-env'
import { speaksPi } from '../../shared/provider-protocols'
import { shrinkImages, trimOldImages } from './codex-images'
import { BIG_REQUEST_BYTES } from '../account/cloud-route'
import { chatUsage, withUsageOption } from './chat-usage'
import { CacheUsageFix } from './usageFix'
import { compactionTap, type CompactionTap } from './compaction-tap'
import { WATCH_LIMIT, responseModel, sameModel } from './model-swap'
import { platformModelApi } from '../../shared/platform-models'
import { vendorFallbackModel } from './vendor-models'
import type { SubagentTarget } from '../../shared/types/subagents'
import type { CallContext, rememberCall } from './billing'
import { SUBAGENT_OPTIONS_PATH } from './subagent-options'

const log = logger('gateway')

/** buf 里最后一个完整 SSE 事件结束的位置（事件以空行结尾，\n\n 或 \r\n\r\n）；一个都没有时是 0 */
export function eventEnd(buf: Buffer): number {
  const lf = buf.lastIndexOf('\n\n'),
    crlf = buf.lastIndexOf('\r\n\r\n')
  return Math.max(lf < 0 ? 0 : lf + 2, crlf < 0 ? 0 : crlf + 4)
}

/**
 * Gemini 流整理成每个事件都是 `data: <内容>\n\n`。agy 用的 Google genai 客户端按空行切事件、要求每块以 `data:` 开头，
 * 见到注释行（`: ping`）、多余的空行（中转保活）、event: / id: 行就报「iterateResponseStream: invalid stream chunk」，
 * 断开重发整段上下文。只保留 data: 行，JSON 内容不动。
 * 多行 data 用 \n 拼进同一个 `data:` 后面（不拆回多行 data:）：genai 把「data: 之后的整块」当 JSON 解析，换行是合法空白。
 * 传进来的是完整事件（eventEnd 切好的）；流结束时最后一段没有空行也照样补发
 */
export function normalizeGeminiSse(text: string): string {
  let out = ''
  let data: string[] = []
  const emit = (): void => {
    if (data.length) out += `data: ${data.join('\n')}\n\n`
    data = []
  }
  for (const raw of text.split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw
    if (line === '') emit()
    else if (line.startsWith('data:')) data.push(line.slice(line.startsWith('data: ') ? 6 : 5))
  }
  emit()
  return out
}

/**
 * 上游中途断开时的说明。只用中文：Pi 按错误原文里的英文关键词（terminated、connection、timeout、stream ended、5xx 状态码……）
 * 决定要不要自动重试，重试会重发整段上下文、重新计费（pi-ai utils/retry.js）
 */
export const MID_STREAM_TEXT = '上游连接中途断开，这次请求已停止（不自动反复重试，避免重复计费）'

const midStreamError = `event: error\ndata: ${JSON.stringify({
  type: 'error',
  error: { type: 'api_error', message: MID_STREAM_TEXT },
})}\n\n`

/** Responses 中途断开：收尾用 response.failed（Pi 和 OpenAI SDK 都认这个终止事件；错误代码避开 server_error 这类会重试的词） */
const responsesFailed = (code = 'stream_interrupted', message = MID_STREAM_TEXT): string =>
  `event: response.failed\ndata: ${JSON.stringify({
    type: 'response.failed',
    response: {
      id: `resp_pixelsky_${randomUUID().replace(/-/g, '')}`,
      object: 'response',
      status: 'failed',
      error: { code, message },
      output: [],
    },
  })}\n\n`

/** 本机网关收的请求体上限 */
export const BODY_LIMIT = 64 * 1024 * 1024
const OPTIONS_BODY_LIMIT = 64 * 1024
/** Antigravity（agy）的 Gemini 请求：/v1beta/models/{模型}:{方法}，平台线路转到云端同名接口（docs/antigravity-engine.md §13） */
export const GEMINI_PATH =
  /^\/v1beta\/models\/([A-Za-z0-9._-]{1,128}):(generateContent|streamGenerateContent|countTokens)$/
/** Codex 超限时最多读进来多大来删旧图；再大就直接回上下文超限 */
const TRIM_LIMIT = 4 * BODY_LIMIT
/** Codex 超过上限时的说明（Codex 按错误代码显示它自己的「上下文窗口不够」，这句只进日志和原始事件） */
const TOO_LARGE_TEXT = 'Request exceeds size limit (64 MB): compact the conversation'

/** Chat Completions 中途断开：OpenAI SDK 读到带 error 的数据块就报错 */
const chatFailed = `data: ${JSON.stringify({ error: { type: 'stream_interrupted', message: MID_STREAM_TEXT } })}\n\n`

/** 转发出去的这段 SSE 里有没有正常的收尾事件：Messages 的 message_stop、Responses 的终止事件、Chat 的 finish_reason 或 [DONE]，或者已有错误事件 */
const TERMINAL = {
  messages: /^event:\s*(?:message_stop|error)\s*$|"type"\s*:\s*"message_stop"/m,
  responses: /"type"\s*:\s*"(?:response\.(?:completed|incomplete|failed)|error)"|^event:\s*error\s*$/m,
  chat: /"finish_reason"\s*:\s*"|^data:\s*(?:\[DONE\]|\{\s*"error"\s*:)/m,
} as const

/**
 * 本机网关自己回的错误：类型按状态码（以前一律 authentication_error，502、413 这类也被界面认成要重新登录）。
 * OpenAI 格式的 402 用 insufficient_quota：Pi 认这个词，不会自动重试
 */
export function gatewayErrorType(status: number, openai = false): string {
  if (status === 401) return 'authentication_error'
  if (status === 402) return openai ? 'insufficient_quota' : 'billing_error'
  if (status === 403) return 'permission_error'
  if (status === 404) return 'not_found_error'
  if (status === 413) return 'request_too_large'
  if (status === 429) return 'rate_limit_error'
  if (status === 503 || status === 529) return 'overloaded_error'
  if (status >= 500) return 'api_error'
  return 'invalid_request_error'
}

/** 余额不足 / 额度用完时给像素星空的说明：带上 billing，Pi 不会自动重试（这类错误重试也没用） */
export function balanceText(kind: 'balance' | 'quota', where: string, detail: string): string {
  const head = kind === 'balance' ? `${where}余额不足，请充值后重试` : `${where}的额度已用完`
  const tail = detail.length > 200 ? detail.slice(0, 200) + '…' : detail
  return `${head}（billing${tail ? '：' + tail : ''}）`
}

/** 像素星空的上游错误里这几种状态码可能其实是余额不足（Sub2api 用 403 / 429 回），要看一眼错误体 */
const BALANCE_STATUSES = new Set([400, 403, 429])

/** 像素星空把会话的模型名原样发出：去掉 Claude Code 的 `[1m]` 后缀，上游不认（Claude Code 自己发之前会去掉） */
export function withoutLongContextSuffix(body: string): string {
  if (!body.includes('[1m]') && !body.includes('[1M]')) return body
  const parsed = JSON.parse(body) as { model?: unknown }
  if (typeof parsed.model !== 'string') return body
  const model = stripLongContextSuffix(parsed.model)
  return model === parsed.model ? body : JSON.stringify({ ...parsed, model })
}

/** 计数接口这些状态码当作「没有这个接口」 */
const COUNT_TOKENS_MISSING = new Set([404, 405, 501])
const COUNT_TOKENS_RECHECK_MS = 60 * 60_000

/**
 * 平台的「在途预留」冲突（docs/ui/queue-jump-balance-403.md）：Sub2api 给每个请求先按估算占住一笔余额，
 * 被中断的请求要等后台计费扣完才释放；紧接着的请求（插队、停了马上再发）会因为「余额 − 在途 < 估算」被拒，
 * 回 403 billing_error「insufficient balance」，过几秒就好。同一个平台账号最近这么久内断开过请求，才认为是这种情况
 */
export const RESERVATION_WINDOW_MS = 20_000
/** 认出预留冲突后隔这么久重发一次（只重发一次；被拒的请求 Sub2api 没转发，不扣费） */
export const RESERVATION_RETRY_MS = 2_500

/** 等 ms；引擎断开（signal）时立刻抛出，交给外面按「引擎先断开了连接」收尾 */
const sleep = (ms: number, signal: AbortSignal): Promise<void> => delay(ms, undefined, { signal })

/**
 * 是不是 Sub2api 在途预留拒绝的回应：403 且错误文字正好是「insufficient balance」（Messages 和 Responses 的错误体都认）。
 * 余额真的用完（鉴权层）写的是「Insufficient account balance」，不算；余额低于预留门槛回的是同一句，分不出来，只多重发一次
 */
export function reservationConflict(status: number, text: string): boolean {
  if (status !== 403) return false
  try {
    const message = (JSON.parse(text) as { error?: { message?: unknown } }).error?.message
    return typeof message === 'string' && message.trim().toLowerCase() === 'insufficient balance'
  } catch {
    return false
  }
}

export interface GatewaySession {
  secret: string
  recordId: string
  /** 像素星空子智能体单独走的站点（设置 › 子智能体）：这把密钥的请求按它选上游，其余照会话记录 */
  target?: SubagentTarget
}

/** 子智能体的请求：会话记录换成子智能体的站点和模型（计费、日志仍记在这个会话上） */
export function subagentRecord(record: SessionRecord, target: SubagentTarget): SessionRecord {
  return {
    ...record,
    platform: target.kind === 'platform' ? { groupId: target.groupId, account: target.account } : null,
    provider: target.kind === 'custom' ? { id: target.providerId } : null,
    model: target.model,
  }
}

type TrackRequest = (requestId: string, model: string, chargeId?: string, httpStatus?: number) => void | Promise<void>

/** 在网关改写错误响应之前，用发出时的 ID 记录上游原码。SSH 补报失败不能阻断响应。 */
async function reportResponse(
  track: TrackRequest | undefined,
  id: string,
  model: string,
  upstream: Response,
): Promise<string | null> {
  const raw = upstream.headers.get('x-client-request-id')
  const chargeId = raw && raw !== id && /^[a-f0-9-]{36}$/.test(raw) ? raw : undefined
  try {
    await track?.(id, model, chargeId, upstream.status)
  } catch (error) {
    log.warn('记不上请求状态和计费 ID', { requestId: id, chargeId, error: describeError(error) })
  }
  return chargeId ?? null
}

/**
 * 本机网关：平台和自定义 API 的会话都经过它（docs/ui/custom-api.md §4.1）。引擎只拿到本机地址和会话密钥，
 * 每个请求按会话的当前记录选上游：平台发往云端服务，自定义 API 换上真实 Key 发往用户填的地址。
 */
export function platformGateway(options: {
  sessions: Map<string, GatewaySession>
  record: (id: string) => SessionRecord | null | Promise<SessionRecord | null>
  account: () => string | null
  fetch: (path: string, init: RequestInit) => Promise<Response>
  /** Claude Code 压缩请求换模型；models 是这条线路 / 这个接口可用的模型 */
  rewrite?: (body: string, models: () => Promise<string[]>) => Promise<string>
  /** 平台线路的模型，压缩换模型时核对 */
  routeModels?: (groupId: string) => Promise<string[]>
  /** Codex 自动审核用的模型（设置 › Codex，docs/ui/codex-auto-review-model.md）；null 跟随对话模型 */
  reviewModel?: () => string | null
  /** Codex 子智能体会用的模型（设置里指定的、Agnes 候选，docs/ui/codex-subagent-model.md §10）：分组里有就放行 */
  subagentModels?: () => readonly string[]
  /** 自定义 API：按 id 取接口配置（带真实 Key） */
  provider?: (id: string) => ResolvedProvider | null
  /** 直接发往自定义接口的 fetch（测试时替换） */
  upstream?: Fetch
  rememberCall?: typeof rememberCall
  /** 先登记请求 ID，响应到达后按同一 ID 补报计费 ID 和 HTTP 状态码。 */
  requestContext?: (record: SessionRecord) => TrackRequest | undefined
  /** Claude Code 压缩请求的实时进度（接通、首字、已输出多少、上游报错），按会话报给宿主 */
  compaction?: (record: SessionRecord, report: CompactionRequestReport) => void
  /** 在途预留冲突的等待（测试时缩短）：最近断开过的时间窗口、重发前等多久 */
  reservationRetry?: { windowMs: number; delayMs: number }
  /** Codex 请求里的大图缩小（docs/ui/pixel-request-size.md §8.2）：返回更小的 data URL，缩不了返回 null */
  shrinkImage?: (dataUrl: string) => string | null
  /** 主模型调度：命令行问现在能选哪些模型；密钥不对时返回 null（这把密钥不在 sessions 里，发不了模型请求） */
  subagentOptions?: (token: string, request: unknown) => Promise<unknown | null>
  /**
   * 上游回的模型和这次发出去的不一样（docs/ui/feature-gaps-batch3.md §3）：source 是自定义接口名，平台为 USAGE_ACCOUNT_PIXELSKY。
   * 别名、日期后缀算同一个（model-swap.ts sameModel）
   */
  modelSwap?: (record: SessionRecord, swap: { requested: string; actual: string; source: string }) => void
}): Server {
  /** 没有计数接口的自定义接口地址 → 发现的时间；过一小时再试一次（接口可能补上了） */
  const noCountTokens = new Map<string, number>()
  /** 平台账号 → 最近一次引擎断开平台请求的时间（那个请求的在途预留可能还没释放） */
  const recentAborts = new Map<string, number>()
  const reservationRetry = options.reservationRetry ?? {
    windowMs: RESERVATION_WINDOW_MS,
    delayMs: RESERVATION_RETRY_MS,
  }
  /** 上游的缓存用量口径（GitHub #34）：按线路 / 接口 + 模型记住，含缓存的改回标准口径 */
  const usageFix = new CacheUsageFix()
  return createServer(async (req, res) => {
    const abort = new AbortController()
    res.on('close', () => abort.abort())
    const path = req.url?.split('?')[0] ?? ''
    // 日志（docs/ui/logging.md §4.5）：断在哪一段、什么时候、转发了多少
    const started = Date.now()
    let headersAt: number | null = null
    let status: number | null = null
    let bytes = 0
    let requestId: string | null = null
    let sessionId: string | null = null
    let callContext: CallContext | undefined
    /** 已知的、不用每次记警告的失败（自定义接口没有计数接口） */
    let quiet = false
    /** 已经发往平台的请求属于哪个平台账号：引擎中途断开时记下（Sub2api 那边可能还占着它的在途预留） */
    let sentAccount: string | null = null
    const noteAbort = (): void => {
      if (sentAccount) recentAborts.set(sentAccount, Date.now())
    }
    /** 是压缩请求时读出进度报给会话 */
    let tap: CompactionTap | null = null
    /** 要比对模型的请求（§3）：哪个会话、发出去的 model、来源；计数接口、Gemini 不比 */
    let watch: { record: SessionRecord; sent: string; source: string } | null = null
    const watchModel = (record: SessionRecord, body: string, source: string): void => {
      const sent = (JSON.parse(body) as { model?: unknown }).model
      watch = options.modelSwap && !countTokens && typeof sent === 'string' && sent ? { record, sent, source } : null
    }
    const startTap = (record: SessionRecord, body: string, requested: unknown): CompactionTap | null => {
      const report = options.compaction
      return report && !responses && !chat && !countTokens
        ? compactionTap(r => report(record, r), body, requested)
        : null
    }
    /** 请求体多大：超时、断开多半是太大传不完 */
    let requestBytes = 0
    /** 请求里内嵌图片合计多少字节（Codex 的请求才算） */
    let imageBytes = 0
    /**
     * 大请求（Codex、自定义接口经 Responses）失败时补一句大小（docs/ui/pixel-request-size.md §8.2）：
     * 上游只回「Upstream request failed」或一直不回，用户看不出是图片太大、「继续」会重发同样内容
     */
    const sizeNote = (): string | null => {
      if (!responses || pixel || requestBytes < BIG_REQUEST_BYTES) return null
      const mb = (n: number) => (n / 1024 / 1024).toFixed(1)
      return `这次请求 ${mb(requestBytes)} MB${imageBytes >= 1024 * 1024 ? `，其中图片约 ${mb(imageBytes)} MB` : ''}`
    }
    /** 等响应头超时的报错：大请求时说清楚 */
    const failedText = (error: unknown, message: string): string => {
      const note = sizeNote()
      const timeout = (error as { cause?: { code?: unknown } })?.cause?.code === 'UND_ERR_HEADERS_TIMEOUT'
      return note && timeout
        ? `上游 5 分钟没有回应：${note}，可能太大。可以删掉部分图片、压缩上下文或新开会话（${message}）`
        : message
    }
    const trace = (error?: unknown) => ({
      path,
      ...(sessionId ? { sessionId } : {}),
      ...(requestId ? { requestId } : {}),
      status,
      elapsedMs: Date.now() - started,
      streamMs: headersAt === null ? null : Date.now() - headersAt,
      bytes,
      ...(requestBytes ? { requestBytes } : {}),
      ...(error === undefined ? {} : { error: describeError(error) }),
    })
    const responses = path === '/v1/responses'
    const chat = path === '/v1/chat/completions'
    const countTokens = path === '/v1/messages/count_tokens'
    const gemini = GEMINI_PATH.exec(path)
    const fail = (status: number, message: string): void => {
      if (gemini) {
        res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(
          JSON.stringify({
            error: { code: status, message, status: status === 401 ? 'UNAUTHENTICATED' : 'FAILED_PRECONDITION' },
          }),
        )
        return
      }
      const type = gatewayErrorType(status, responses || chat)
      res
        .writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
        .end(
          JSON.stringify(
            responses || chat
              ? { error: { type, ...(status === 402 ? { code: type } : {}), message } }
              : { type: 'error', error: { type, message } },
          ),
        )
    }
    /**
     * Codex 的请求太大（网关 64 MB 或上游 413）：回它认得的上下文超限（response.failed + context_length_exceeded），
     * 下一轮先压缩，压缩请求也超限时它会丢掉最旧的历史再试；回 413 它只当普通错误重试，之后每轮都 413（ui/pixel-request-size.md §5）
     */
    const codexTooLarge = (message: string): void => {
      status = 200
      res
        .writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' })
        .end(responsesFailed('context_length_exceeded', message))
    }
    /** 像素星空的会话（Pi 会按错误原文重试；余额错误、中途断开要按它的规则回） */
    let pixel = false
    /** 上游报余额不足时说是谁（平台 / 自定义接口「名字」），detail 里的 Key 去掉 */
    let balanceWhere = '平台'
    let redactDetail = (text: string): string => text
    /** usageKey：Messages 请求的「线路或接口 + 模型」，转发时按它校正缓存用量的口径；计数接口、Responses 不传 */
    const pipe = async (upstream: Response, usageKey: string | null = null): Promise<void> => {
      // 像素星空：余额不足 / 额度用完常以 403 / 429 回来（Sub2api），改成 402 加说明：界面按余额提示，Pi 不按 429 重试
      if (pixel && BALANCE_STATUSES.has(upstream.status)) {
        const text = await upstream.text()
        const kind = balanceProblem(text)
        if (kind) {
          status = 402
          headersAt = Date.now()
          bytes += Buffer.byteLength(text)
          log.warn('上游报余额不足或额度用完', { ...trace(), upstreamStatus: upstream.status })
          const message = balanceText(kind, balanceWhere, redactDetail(upstreamMessage(text)))
          tap?.fail(message)
          fail(402, message)
          return
        }
        upstream = new Response(text, { status: upstream.status, headers: upstream.headers })
      }
      // Responses 线路只有 Codex 和像素星空；像素星空（Pi）认 413，自己压缩重试
      if (responses && !pixel && upstream.status === 413) {
        const text = await upstream.text()
        log.warn('上游说请求太大', { ...trace(), upstreamStatus: 413, detail: redactDetail(upstreamMessage(text)) })
        codexTooLarge('Upstream rejected the request as too large: compact the conversation')
        return
      }
      // 大请求上游失败（Sub2api 转发失败只回一句「Upstream request failed」、网关超时）：原文前加上大小，Codex 会显示这段。
      // 503 / 529 是上游忙，和大小无关，不改
      const gatewayFailure = upstream.status === 502 || upstream.status === 504
      const note = upstream.status === 400 || gatewayFailure ? sizeNote() : null
      if (note) {
        const text = await upstream.text()
        const original = redactDetail(upstreamMessage(text)) || String(upstream.status)
        if (gatewayFailure || /upstream request failed/i.test(original)) {
          log.warn('大请求上游处理失败', { ...trace(), upstreamStatus: upstream.status, imageBytes })
          const message = `上游处理失败：${note}，多半是太大。直接发「继续」会重发同样的内容，可以删掉部分图片、压缩上下文或新开会话（${original}）`
          upstream = new Response(JSON.stringify({ error: { message, type: 'upstream_error' } }), {
            status: upstream.status,
            headers: { 'Content-Type': 'application/json' },
          })
        } else upstream = new Response(text, { status: upstream.status, headers: upstream.headers })
      }
      const output: Record<string, string> = {
        'Content-Type': upstream.headers.get('Content-Type') ?? 'application/json',
        'Cache-Control': 'no-store',
      }
      for (const name of ['retry-after', 'x-request-id', 'request-id']) {
        const value = upstream.headers.get(name)
        if (value) output[name] = value
      }
      status = upstream.status
      headersAt = Date.now()
      tap?.response(upstream.status)
      res.writeHead(upstream.status, output)
      // SSE 只按完整事件转发：上游中途断开时能接一个错误事件收尾，而不是掐断连接。Messages 一直这样；
      // Responses / Chat 只对像素星空（掐断的话 Pi 报 terminated、按它的规则重试三次）。Codex 遇到 response.failed 怎么处理没验证过，照旧
      // Gemini 原样转发（agy 自己处理断流），不按 Messages 的事件规则补错误事件
      const sse = !gemini && output['Content-Type'].includes('text/event-stream') && (pixel || (!responses && !chat))
      // Gemini 流只按完整事件转发、整理成标准格式（normalizeGeminiSse），其余原样
      const geminiSse = !!gemini && upstream.ok && output['Content-Type'].includes('text/event-stream')
      const protocol = responses ? 'responses' : chat ? 'chat' : 'messages'
      const failEvent = (): string => (responses ? responsesFailed() : chat ? chatFailed : midStreamError)
      // 像素星空：上游正常结束却没有收尾事件（云端的 Responses 中途断开就是这样）时也补一个错误事件，
      // 不然 Pi 报「stream ended before …」又去重试
      let terminal = !(pixel && sse && upstream.ok)
      // 非流式的成功响应（Claude Code 流式失败后会改用非流式再试）整个收齐再校正用量，响应体不大
      const rewriter = usageKey === null ? null : usageFix.request(usageKey)
      const whole = rewriter !== null && !sse && upstream.ok && output['Content-Type'].includes('json')
      const held: Buffer[] = []
      // 读响应开头的 model 和发出去的比（§3）：只看成功的流式响应，看到第一个事件或超过 WATCH_LIMIT 就不再看
      const swap = watch && upstream.ok && output['Content-Type'].includes('text/event-stream') ? watch : null
      let swapText = swap ? '' : null
      // Chat Completions：留下末尾一段，收尾时读最后一个 usage chunk 记进日志
      let chatTail = ''
      let tail: Buffer = Buffer.alloc(0)
      try {
        if (upstream.body)
          for await (const chunk of upstream.body) {
            if (abort.signal.aborted) break
            bytes += chunk.length
            tap?.touch()
            let out = Buffer.from(chunk)
            if (chat) chatTail = (chatTail + out.toString('utf8')).slice(-256 * 1024)
            if (swap && swapText !== null) {
              swapText += out.toString('utf8')
              const actual = responseModel(swapText)
              if (actual !== undefined || swapText.length > WATCH_LIMIT) {
                swapText = null
                if (actual && callContext) callContext.actualModel = actual.slice(0, 200)
                if (actual && !sameModel(swap.sent, actual)) {
                  log.info('上游回的模型和请求的不一样', { ...trace(), requested: swap.sent, actual })
                  options.modelSwap?.(swap.record, { requested: swap.sent, actual, source: swap.source })
                }
              }
            }
            if (whole) {
              held.push(out)
              continue
            }
            if (sse) {
              const all = tail.length ? Buffer.concat([tail, out]) : out
              const end = eventEnd(all)
              out = all.subarray(0, end)
              tail = all.subarray(end)
              if ((rewriter || tap || !terminal) && out.length) {
                const text = out.toString('utf8')
                if (!terminal && TERMINAL[protocol].test(text)) terminal = true
                tap?.sse(text)
                const fixed = rewriter ? rewriter.sse(text) : text
                if (fixed !== text) out = Buffer.from(fixed, 'utf8')
              }
            } else if (geminiSse) {
              const all = tail.length ? Buffer.concat([tail, out]) : out
              const end = eventEnd(all)
              tail = all.subarray(end)
              out = Buffer.from(normalizeGeminiSse(all.subarray(0, end).toString('utf8')), 'utf8')
            } else if (tap && !upstream.ok) tap.body(out.toString('utf8'))
            if (out.length && !res.write(out)) await once(res, 'drain', { signal: abort.signal })
          }
      } catch (error) {
        if (!sse || abort.signal.aborted) throw error
        // 掐断连接的话 Claude Code 当成网络抖动，最多重试十几次，每次都重发整段上下文、重新计费（压缩时尤其贵）；
        // 回 error 事件：普通请求它只改用非流式再试一次，压缩直接失败
        log.warn('上游连接中途断开', trace(error))
        tap?.fail('上游连接中途断开')
        res.end(failEvent())
        return
      }
      if (whole && held.length) res.write(rewriter!.json(Buffer.concat(held).toString('utf8')))
      // 最后一个事件后面没有空行：照样转发（收尾事件可能就在这里）
      if (!terminal && tail.length && TERMINAL[protocol].test(tail.toString('utf8'))) terminal = true
      if (!terminal && !abort.signal.aborted) {
        // 没收尾就结束了：半截事件丢掉，补一个错误事件
        log.warn('上游没发收尾事件就结束了', trace())
        tap?.fail('上游连接中途断开')
        res.end(failEvent())
        return
      }
      if (tail.length) res.write(geminiSse ? normalizeGeminiSse(tail.toString('utf8')) : tail)
      res.end()
      tap?.end()
      if (abort.signal.aborted) {
        noteAbort()
        // 收到收尾事件后引擎先关连接（Codex 常这样）是正常结束，不进日志
        if (terminal) log.debug('引擎先断开了连接', trace())
        else log.info('引擎先断开了连接', trace())
      } else if (upstream.status >= 400 && !quiet) log.warn('上游返回错误', trace())
      else {
        const usage = chat && upstream.ok ? chatUsage(chatTail) : null
        log.debug('请求完成', { ...trace(), ...(usage ? { usage } : {}) })
      }
    }
    const passthrough = (): Record<string, string> => {
      const out: Record<string, string> = {}
      // 引擎自己的 User-Agent 都带上（Codex 的 codex_cli_rs/…、像素星空引擎的）：不带的话上游看到的是网关的默认 UA，
      // 中转按 UA 认客户端、排查日志都对不上
      for (const name of chat
        ? ['user-agent']
        : responses
          ? ['session_id', 'conversation_id', 'originator', 'openai-beta', 'user-agent']
          : // Claude Code 的身份头：Sub2api「仅限 Claude Code」的分组靠 User-Agent / X-App / anthropic-beta 认终端
            [
              'anthropic-version',
              'anthropic-beta',
              'user-agent',
              'x-app',
              'anthropic-dangerous-direct-browser-access',
            ]) {
        const value = req.headers[name]
        if (typeof value === 'string') out[name] = value
      }
      return out
    }

    /**
     * 自定义 API：换上真实 Key 发往配置里的地址，不跟随跳转。请求的模型不在接口的模型列表里时（开关默认开），
     * Haiku 这类后台小任务换成后台小模型，其他换成会话当前的模型。
     */
    /** 这次请求是 Codex 自动审核、用的是设置的审核模型（不是对话模型）：调不通时换回的对话模型；不是这种请求为 null */
    const reviewRetryModel = (record: SessionRecord, requested: unknown): string | null => {
      if (!responses || record.engine !== 'codex' || !record.model || typeof requested !== 'string') return null
      if (requested === record.model) return null
      return requested === options.reviewModel?.() ? record.model : null
    }
    /** 自定义接口不经平台结算。关联状态失败也不能影响原请求。 */
    const customRequest = async (record: SessionRecord, model: string, send: () => Promise<Response>) => {
      const track = countTokens || gemini?.[2] === 'countTokens' ? undefined : options.requestContext?.(record)
      if (!track) return send()
      const id = randomUUID()
      try {
        await track(id, model)
      } catch (error) {
        log.warn('记不上自定义请求', trace(error))
        return send()
      }
      const response = await send()
      await reportResponse(track, id, model, response)
      return response
    }
    const forwardCustom = async (
      p: ResolvedProvider,
      record: SessionRecord,
      parsed: { model?: unknown },
      raw: string,
    ) => {
      // Chat Completions：流式请求补 include_usage，没有最后那个 usage chunk 就记不上用量
      if (chat) parsed = withUsageOption(parsed as { model?: unknown; stream?: unknown; stream_options?: unknown })
      let body = chat ? JSON.stringify(parsed) : raw
      const ids = p.models.map(m => m.id)
      const requested = typeof parsed.model === 'string' ? parsed.model : null
      if (p.modelFallback && ids.length && (!requested || !ids.includes(requested))) {
        // 后台小模型只用还在列表里的，保证兜底换成的一定是列表里有的模型
        const small = requested && /haiku/i.test(requested) ? smallModelOf(p) : null
        const current = record.model && ids.includes(record.model) ? record.model : ids[0]
        body = JSON.stringify({ ...parsed, model: small ?? current })
      }
      if (!responses && !chat && !countTokens && options.rewrite) body = await options.rewrite(body, async () => ids)
      if (pixel) body = withoutLongContextSuffix(body)
      tap = startTap(record, body, requested)
      const headers = providerHeaders(p, {
        'content-type': 'application/json',
        accept: countTokens ? 'application/json' : 'text/event-stream',
        ...passthrough(),
      })
      const url = upstreamUrl(p, path)
      // 很多第三方接口没有计数接口：Claude Code 一次连发好几个，每次都 404。记住这个地址，之后在本机直接回 404
      // （它照样改用估算），不再发出去，也不再每次记警告（docs/ui/custom-api.md §8）
      if (countTokens) {
        const since = noCountTokens.get(url)
        if (since !== undefined && Date.now() - since < COUNT_TOKENS_RECHECK_MS) {
          status = 404
          res
            .writeHead(404, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
            .end(JSON.stringify({ type: 'error', error: { type: 'not_found_error', message: 'Not Found' } }))
          log.debug('计数接口不可用，本机直接回复', trace())
          return
        }
      }
      const post = (model: unknown): Promise<Response> =>
        customRequest(record, String(model ?? record.model ?? ''), () =>
          (options.upstream ?? fetch)(url, { method: 'POST', headers, body, redirect: 'error', signal: abort.signal }),
        )
      let upstream: Response
      try {
        const sentModel = (JSON.parse(body) as { model?: unknown }).model
        upstream = await post(sentModel)
        // Codex 自动审核用了设置的审核模型、接口不认：换成对话模型重发一次（docs/ui/codex-auto-review-model.md）。
        // 上面已经按接口的模型列表换成了别的模型：这次发的就不是审核模型，失败了不再重发
        const retryWith = sentModel === requested ? reviewRetryModel(record, requested) : null
        if (retryWith && !upstream.ok) {
          const detail = (await upstream.text().catch(() => '')).slice(0, 200)
          log.warn('自动审核模型调不通，改用对话模型重发', {
            ...trace(),
            status: upstream.status,
            model: requested,
            detail,
          })
          body = JSON.stringify({ ...(JSON.parse(body) as object), model: retryWith })
          upstream = await post(retryWith)
        }
      } catch (error) {
        if (abort.signal.aborted) throw error
        log.warn('连不上自定义接口', trace(error))
        const message = failedText(error, classifyError(error, url).message)
        tap?.fail(message)
        fail(502, message)
        return
      }
      if (countTokens && COUNT_TOKENS_MISSING.has(upstream.status)) {
        quiet = true
        if (!noCountTokens.has(url) || Date.now() - noCountTokens.get(url)! >= COUNT_TOKENS_RECHECK_MS)
          log.info('自定义接口没有计数接口，之后在本机直接回复', {
            ...trace(),
            status: upstream.status,
            provider: p.name,
          })
        noCountTokens.set(url, Date.now())
      }
      const model = (JSON.parse(body) as { model?: unknown }).model
      watchModel(record, body, p.name)
      await pipe(
        upstream,
        responses || chat || countTokens ? null : `custom:${p.id}|${String(model ?? record.model ?? '')}`,
      )
    }

    /**
     * 自定义 Gemini 接口（Antigravity）：模型在路径里。agy 会请求接口没列的模型（改名成 -preview、后台用 flash-lite，
     * 菜单选了 agy 不认的名字时它用自己的默认模型），开着兜底时换成会话当前的模型。响应原样回传（agy 自己处理断流）
     */
    const forwardGemini = async (
      p: ResolvedProvider,
      record: SessionRecord,
      requested: string,
      method: string,
      stream: boolean,
      body: Buffer,
    ) => {
      balanceWhere = `自定义接口「${p.name}」`
      redactDetail = text => redact(text, p)
      // 用会话在菜单里选的模型（docs/ui/custom-api.md §15.6）：agy 只认自己目录里的名字，菜单选的不在里面时它不换，
      // 请求里带的还是它原来的模型；接口列表里有会话模型就一律用它（后台小模型请求也跟着走）
      const ids = p.models.map(m => m.id)
      const chosen = record.model && (!ids.length || ids.includes(record.model)) ? record.model : null
      let model = chosen ?? requested
      // 会话没选、或选的接口里没有：agy 请求的名字接口也没有时，按「模型兜底」换成列表第一个
      if (!chosen && p.modelFallback && ids.length && !ids.includes(requested)) model = ids[0]!
      const url = upstreamUrl(p, geminiPath(model, method)) + (stream ? '?alt=sse' : '')
      let upstream: Response
      try {
        upstream = await customRequest(record, model, () =>
          (options.upstream ?? fetch)(url, {
            method: 'POST',
            headers: providerHeaders(p, {
              'content-type': 'application/json',
              accept: stream ? 'text/event-stream' : 'application/json',
              ...(typeof req.headers['user-agent'] === 'string' ? { 'user-agent': req.headers['user-agent'] } : {}),
            }),
            body,
            redirect: 'error',
            signal: abort.signal,
          }),
        )
      } catch (error) {
        if (abort.signal.aborted) throw error
        log.warn('连不上自定义接口', trace(error))
        fail(502, classifyError(error, url).message)
        return
      }
      await pipe(upstream)
    }

    try {
      if (req.method === 'POST' && path === SUBAGENT_OPTIONS_PATH && options.subagentOptions) {
        const chunks: Buffer[] = []
        let size = 0
        for await (const chunk of req) {
          size += chunk.length
          if (size <= OPTIONS_BODY_LIMIT) chunks.push(Buffer.from(chunk))
        }
        if (size > OPTIONS_BODY_LIMIT) return fail(413, 'Request exceeds size limit')
        let request: unknown = null
        try {
          request = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        } catch {
          return fail(400, 'Invalid JSON request')
        }
        const token = req.headers.authorization?.replace(/^Bearer /i, '') ?? ''
        const reply = await options.subagentOptions(token, request)
        if (!reply) return fail(401, 'Invalid token')
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
        res.end(JSON.stringify(reply))
        return
      }
      if (req.method === 'POST' && gemini) {
        // agy 带的是 x-goog-api-key（也认 ?key=）：值是这条会话的网关密钥
        const key = req.headers['x-goog-api-key'] ?? new URLSearchParams(req.url?.split('?')[1] ?? '').get('key')
        const session = [...options.sessions.values()].find(entry => entry.secret === key)
        const record = session ? await options.record(session.recordId) : null
        sessionId = record?.id ?? null
        // 自定义 Gemini 接口（docs/ui/custom-api.md §15）：换上真实 Key 发往接口地址
        let provider: ResolvedProvider | null = null
        if (record?.provider && !record.platform) {
          provider = options.provider?.(record.provider.id) ?? null
          if (!provider) {
            fail(401, '这个会话用的自定义接口已删除，请换一个接口')
            return
          }
          if (provider.protocol !== 'gemini') {
            fail(403, '接口协议与当前引擎不兼容')
            return
          }
          if (!provider.apiKey) {
            fail(401, `自定义接口「${provider.name}」还没有 Key，请在设置里填写`)
            return
          }
        } else if (!record?.platform || options.account() !== record.platform.account) {
          fail(401, '平台账号已退出或切换，请重新登录原账号')
          return
        }
        if (record.engine !== 'antigravity') {
          fail(403, '线路协议与当前引擎不兼容')
          return
        }
        const chunks: Buffer[] = []
        let size = 0
        for await (const chunk of req) {
          size += chunk.length
          if (size <= BODY_LIMIT) chunks.push(Buffer.from(chunk))
        }
        if (size > BODY_LIMIT) {
          fail(413, 'Request exceeds size limit')
          return
        }
        const [, requested, method] = gemini
        const stream = new URLSearchParams(req.url?.split('?')[1] ?? '').get('alt') === 'sse'
        if (provider) {
          await forwardGemini(provider, record, requested, method, stream, Buffer.concat(chunks))
          return
        }
        const platform = record.platform!
        // agy 只认自己目录里的模型名：菜单选的它不认（如 gemini-4-neon）就不换，请求里还是它原来的（默认 3.1-pro，或上次换成功的）；
        // 分组里有会话选的模型就一律用它，后台小模型请求也跟着走（和自定义接口同一条，docs/ui/custom-api.md §15.6）
        let model = requested
        if (record.model && record.model !== requested && options.routeModels) {
          const ids = await options.routeModels(platform.groupId).catch(() => [] as string[])
          if (ids.includes(record.model)) model = record.model
        }
        requestId = `pixelsky-${randomUUID()}`
        const trackRequest = options.requestContext?.(record)
        // 先记下再发：记不上（SSH 断了）就不发，免得扣了费却对不上这一轮
        await trackRequest?.(requestId, model)
        sentAccount = platform.account
        const upstream = await options.fetch(
          `/v1/platform/gemini/models/${model}:${method}${stream ? '?alt=sse' : ''}`,
          {
            method: 'POST',
            headers: new Headers({
              'Content-Type': 'application/json',
              Accept: stream ? 'text/event-stream' : 'application/json',
              'X-PixelSky-Group': platform.groupId,
              'X-Client-Request-ID': requestId,
              ...(typeof req.headers['user-agent'] === 'string' ? { 'User-Agent': req.headers['user-agent'] } : {}),
            }),
            body: Buffer.concat(chunks),
            signal: abort.signal,
          },
        )
        const chargeId = await reportResponse(trackRequest, requestId, model, upstream)
        options.rememberCall?.(platform.account, requestId, chargeId, {
          engine: record.engine,
          protocol: 'Gemini',
          requestedModel: requested.slice(0, 200),
          fast: record.fast,
        })
        await pipe(upstream)
        return
      }
      if (req.method !== 'POST' || (!responses && !chat && !countTokens && path !== '/v1/messages')) {
        fail(404, 'Unsupported gateway endpoint')
        return
      }
      const token = req.headers.authorization?.replace(/^Bearer /i, '') ?? req.headers['x-api-key']
      const session = [...options.sessions.values()].find(entry => entry.secret === token)
      const current = session ? await options.record(session.recordId) : null
      const record = current && session?.target ? subagentRecord(current, session.target) : current
      sessionId = record?.id ?? null
      let provider: ResolvedProvider | null = null
      if (record?.provider && !record.platform) {
        provider = options.provider?.(record.provider.id) ?? null
        if (!provider) {
          fail(401, '这个会话用的自定义接口已删除，请换一个接口')
          return
        }
        if (provider.protocol !== (responses ? 'responses' : chat ? 'chat' : 'anthropic')) {
          fail(403, '接口协议与当前引擎不兼容')
          return
        }
        if (!provider.apiKey) {
          fail(401, `自定义接口「${provider.name}」还没有 Key，请在设置里填写`)
          return
        }
      } else if (!record?.platform || options.account() !== record.platform.account) {
        fail(401, '平台账号已退出或切换，请重新登录原账号')
        return
      } else if (countTokens || chat) {
        // 平台线路没有 Chat Completions 入口（云端目录里没有这个协议）
        fail(404, 'Unsupported gateway endpoint')
        return
      }
      // 像素星空三种协议都能走：Messages（与 Claude Code 共用）、Responses（与 Codex 共用）、Chat Completions（只有它）
      const engineOk = chat
        ? speaksPi(record.engine)
        : responses
          ? record.engine === 'codex' || speaksPi(record.engine)
          : record.engine === 'claude' || speaksPi(record.engine)
      if (!engineOk) {
        fail(403, '线路协议与当前引擎不兼容')
        return
      }
      pixel = speaksPi(record.engine)
      if (provider) {
        const p = provider
        balanceWhere = `自定义接口「${p.name}」`
        redactDetail = text => redact(text, p)
      }
      const chunks: Buffer[] = []
      let size = 0
      // 超限也读完再回：中途跳出循环会销毁请求，回复可能发不全
      // Codex 的请求超限时要整段读进来删旧图，最多读到 TRIM_LIMIT
      const keep = responses && record.engine === 'codex' ? TRIM_LIMIT : BODY_LIMIT
      for await (const chunk of req) {
        size += chunk.length
        if (size <= keep) chunks.push(Buffer.from(chunk))
      }
      requestBytes = size
      let body = size <= keep ? Buffer.concat(chunks).toString('utf8') : ''
      if (size > BODY_LIMIT) {
        // Codex：历史里的截图每轮原样重发，删掉最早的图片直到放得下（docs/ui/pixel-request-size.md P2）
        let dropped: number | null = null
        if (body)
          try {
            const json = JSON.parse(body) as { input?: unknown }
            dropped = trimOldImages(json, size, BODY_LIMIT)
            if (dropped !== null) body = JSON.stringify(json)
          } catch {
            dropped = null
          }
        log.warn('请求超过本机网关的大小上限', {
          ...trace(),
          size,
          engine: record.engine,
          model: record.model,
          droppedImages: dropped,
        })
        if (dropped === null) {
          if (responses && record.engine === 'codex') codexTooLarge(TOO_LARGE_TEXT)
          else fail(413, 'Request exceeds size limit')
          return
        }
      }
      // Codex 历史里的截图每轮原样重发、PNG 不压字节：大图缩小转 JPEG 再发（docs/ui/pixel-request-size.md §8.2）
      if (responses && record.engine === 'codex' && body && size > SHRINK_IMAGE_FROM)
        try {
          const json = JSON.parse(body) as { input?: unknown }
          const shrunk = shrinkImages(json, options.shrinkImage ?? (() => null), SHRINK_IMAGE_FROM)
          imageBytes = shrunk.after
          if (shrunk.changed) {
            body = JSON.stringify(json)
            const sent = Buffer.byteLength(body)
            log.info('缩小了请求里的图片', {
              ...trace(),
              images: shrunk.changed,
              imageBytesBefore: shrunk.before,
              imageBytesAfter: shrunk.after,
              sentBytes: sent,
            })
            requestBytes = sent
          }
        } catch {
          // 解析失败交给下面照常回 400
        }
      let parsed: { model?: unknown }
      try {
        parsed = JSON.parse(body)
      } catch {
        fail(400, 'Invalid JSON request')
        return
      }
      if (provider) {
        await forwardCustom(provider, record, parsed, body)
        return
      }

      const platform = record.platform!
      const api = responses ? 'responses' : 'messages'
      const recordApi = platformModelApi(record.model)
      if (recordApi && recordApi !== api) {
        fail(403, '线路协议与当前引擎不兼容')
        return
      }
      const trackRequest = options.requestContext?.(record)
      // Codex 自动审核可以用设置的审核模型（docs/ui/codex-auto-review-model.md）：分组里有就放行、调不通时换回对话模型重发；
      // 分组里没有直接换成对话模型。别的模型照旧拒绝
      let reviewFallback: string | null = null
      if (responses && (!parsed.model || (record.model && parsed.model !== record.model))) {
        const groupModels = () =>
          (options.routeModels?.(platform.groupId) ?? Promise.resolve([])).catch(() => [] as string[])
        // Codex 子智能体用设置里指定的模型、Agnes 候选、这个会话自己选的：分组里有就照发（docs/ui/codex-subagent-model.md §10）
        const subagent =
          record.engine === 'codex' &&
          typeof parsed.model === 'string' &&
          ((options.subagentModels?.() ?? []).includes(parsed.model) || record.subagent?.model === parsed.model) &&
          (await groupModels()).includes(parsed.model)
        const back = subagent ? null : reviewRetryModel(record, parsed.model)
        if (!subagent && !back) {
          fail(403, '请求模型与当前平台会话不一致')
          return
        }
        if (back) {
          if ((await groupModels()).includes(String(parsed.model))) reviewFallback = back
          else {
            log.info('自动审核模型不在这个分组里，改用对话模型', { ...trace(), model: parsed.model })
            body = JSON.stringify({ ...parsed, model: back })
          }
        }
      }
      const headers = new Headers({
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        'X-PixelSky-Group': platform.groupId,
      })
      for (const [name, value] of Object.entries(passthrough())) headers.set(name, value)
      if (!responses && options.rewrite)
        body = await options.rewrite(body, () => options.routeModels?.(platform.groupId) ?? Promise.resolve([]))
      if (pixel) body = withoutLongContextSuffix(body)
      // DeepSeek 这类线路没有 Claude 模型：Claude Code 请求的 claude-* 换成线路里的模型（haiku 后台请求换小模型）
      if (!responses && options.routeModels) {
        const sent = JSON.parse(body) as { model?: unknown }
        const fallback = vendorFallbackModel(
          await options.routeModels(platform.groupId),
          typeof sent.model === 'string' ? sent.model : null,
          record.model,
        )
        if (fallback) body = JSON.stringify({ ...sent, model: fallback })
      }
      requestId = `pixelsky-${randomUUID()}`
      let model = String((JSON.parse(body) as { model?: string }).model ?? record.model ?? 'unknown')
      const modelApi = platformModelApi(model)
      if (modelApi && modelApi !== api) {
        fail(403, '线路协议与当前引擎不兼容')
        return
      }
      headers.set('X-Client-Request-ID', requestId)
      tap = startTap(record, body, parsed.model)
      // 先记下再发：记不上（SSH 断了）就不发，免得扣了费却对不上这一轮
      await trackRequest?.(requestId, model)
      const send = (): Promise<Response> =>
        options.fetch(responses ? '/v1/platform/responses' : '/v1/platform/messages', {
          method: 'POST',
          headers,
          body,
          signal: abort.signal,
        })
      sentAccount = platform.account
      let upstream = await send()
      // 刚断开过一个请求（插队、停了马上再发）就被在途预留拒了：旧请求的预留几秒后才释放，等一下原样重发一次，
      // 引擎看不到这次拒绝（docs/ui/queue-jump-balance-403.md）。还被拒就照常转给引擎
      const aborted = recentAborts.get(platform.account)
      if (upstream.status === 403 && aborted !== undefined && Date.now() - aborted <= reservationRetry.windowMs) {
        const text = await upstream.text()
        if (reservationConflict(upstream.status, text)) {
          log.info('平台的在途预留还没释放，稍后重发一次', { ...trace(), abortedMsAgo: Date.now() - aborted })
          await sleep(reservationRetry.delayMs, abort.signal)
          upstream = await send()
        } else upstream = new Response(text, { status: upstream.status, headers: upstream.headers })
      }
      // 自动审核模型被上游拒绝（渠道没配价格、限流、账号不支持）：换成对话模型、换个请求 ID 重发一次
      if (reviewFallback && !upstream.ok) {
        await reportResponse(trackRequest, requestId, model, upstream)
        const detail = (await upstream.text().catch(() => '')).slice(0, 200)
        log.warn('自动审核模型调不通，改用对话模型重发', {
          ...trace(),
          status: upstream.status,
          model: parsed.model,
          detail,
        })
        body = JSON.stringify({ ...(JSON.parse(body) as object), model: reviewFallback })
        model = reviewFallback
        requestId = `pixelsky-${randomUUID()}`
        headers.set('X-Client-Request-ID', requestId)
        await trackRequest?.(requestId, reviewFallback)
        upstream = await send()
      }
      // Sub2api 不认我们的 ID，调用记录按它自己生成、回在响应头里的 ID 记（docs/cloud-service.md §4.9）
      const chargeId = await reportResponse(trackRequest, requestId, model, upstream)
      if (!countTokens && options.rememberCall) {
        callContext = {
          engine: record.engine,
          protocol: responses ? 'Responses' : 'Messages',
          fast: record.fast,
          requestedModel: ((typeof parsed.model === 'string' && parsed.model) || model).slice(0, 200),
        }
        options.rememberCall(platform.account, requestId, chargeId, callContext)
      }
      watchModel(record, body, USAGE_ACCOUNT_PIXELSKY)
      await pipe(upstream, responses ? null : `platform:${platform.groupId}|${model}`)
    } catch (error) {
      if (abort.signal.aborted) tap?.end()
      else tap?.fail((error as Error).message || '上游请求失败')
      if (abort.signal.aborted) noteAbort()
      if (abort.signal.aborted) log.info('引擎先断开了连接', trace(error))
      else if (res.headersSent) log.warn('上游连接中途断开', trace(error))
      else if ((error as { code?: unknown }).code !== 'AUTH_EXPIRED') log.warn('上游请求失败', trace(error))
      // 平台账号的登录失效（过期或被吊销）：401 加上原因，引擎不会当成暂时故障反复重试
      if (!res.headersSent)
        fail(
          (error as { code?: unknown }).code === 'AUTH_EXPIRED' ? 401 : 502,
          failedText(error, (error as Error).message),
        )
      else res.destroy()
    }
  })
}
