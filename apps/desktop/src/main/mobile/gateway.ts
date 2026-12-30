// 手机网关（docs/mobile-remote.md §4、§5）：处理中转转来的帧。不依赖 electron，测试见 gateway.test.ts。
// - 配对：核对二维码密钥算的校验码 → 等用户在电脑上确认 → 记下手机公钥；
// - 握手：只和已配对的手机做 Noise KK，之后一部手机一条加密通道 + 一个 RpcCore；
// - 调用：只放行契约里标了 mobile 的通道，「只看」的手机不能调 act 的；参数先清洗（不能放宽权限、改线路）；
// - 事件：和窗口看到的同一份；会话事件只推给打开着这个会话的手机，会话列表合并节流。
// - 网关自己的几个调用（不在契约里）：hello、unwatch、defaults、account、search、image（docs/mobile-remote.md §17）、fileImage（回复里的本地图片，image-path.ts，docs/mobile-app.md §15.17）；
//   工具（Git / 文件 / 产物 / 任务）和加项目也由网关放行（PHONE_TOOLS、directories、addProject，§18.4）；
//   反馈（feedback:*，FEEDBACK_ACCESS，docs/mobile-app.md §8.5）转给电脑的设置 › 反馈，令牌不离开电脑；
//   PR（prs、prFix、prMerge…，PR_ACCESS，docs/mobile-app.md §15.4）转给电脑的 session-status，让 AI 修的文字由电脑拼；
//   频道（channels、channelMessages、channelImage，CHANNEL_METHODS，§15.6）：正文截短、图片按需取；本机频道能发言、
//   操作提案和流程卡、停止 / 重试任务（channelPost、channelFlow、channelTask，要「可以操作」，docs/ui/im-channel-ease.md §2 C）；
//   AI 审查结果（reviews、reviewItem、reviewFix，REVIEW_ACCESS，§15.5）：存在电脑主进程，修的文字由电脑拼；
//   充值（store、checkout*，CHECKOUT_ACCESS，§15.13）：借电脑的账号下单，令牌不离开电脑，支付链接不写日志。
import { randomUUID } from 'node:crypto'
import {
  EFFORTS,
  isSessionOnlyEffort,
  ENGINES,
  IPC_CONTRACT,
  SESSION_TITLE_LIMIT,
  sideHistory,
  type Effort,
  type EngineCaps,
  type EngineCatalog,
  type EngineId,
  type EngineQuotaProvider,
  type HostEvent,
  type ImageAttachment,
  type QueuedMessage,
  type AccountQuota,
  type ApprovalRequest,
  type ArtifactResponse,
  type IpcChannelSpec,
  type Item,
  type ProjectRecord,
  type RewindResult,
  type SearchResponse,
  type SearchResult,
  type SessionSummary,
} from '@pixelsky/protocol'
import {
  FrameType,
  LINK_VERSION,
  PROLOGUE,
  Responder,
  RpcCore,
  SecureChannel,
  decodeFrame,
  decodeJson,
  encodeFrame,
  encodeJson,
  encodeOffer,
  fingerprint,
  fromBase64Url,
  newPairingSecret,
  toBase64Url,
  verifyPairRequest,
  type Codec,
  type PairStatus,
} from '@pixelsky/link'
import type { EngineCall } from '../app/context'
import type { DirectoryChoices } from '../core/directories'
import { slimForPhone } from '../core/engine/tail'
import { machineOf } from '../machines/identity'
import type { AccountInfo } from '../../shared/types/account'
import type { PhoneFeedback } from '../../shared/types/feedback'
import type { LanConnection } from './lan'
import type { MobilePairing } from '../../shared/types/mobile'
import type { CheckoutOrder, StoreCatalog } from '../../shared/types/account'
import { reviewFixRequest, type ReviewStatus, type SessionReviews } from '../../shared/types/ai'
import type {
  Channel,
  ChannelAttachments,
  ChannelMember,
  ChannelMessage,
  ChannelNeed,
  ChannelTaskAction,
  FlowAction,
  PostInput,
  TeamInboxItem,
  TeamInboxPatch,
} from '../../shared/types/channels'
import {
  prChecksRequest,
  prConflictRequest,
  type PhonePrs,
  type SessionPr,
  type SessionStatusState,
} from '../../shared/types/session-status'
import type { GitDiff, GitDiffImageSide } from '../../shared/types/project-tools'
import type { WorkspaceChoice } from '../../shared/types/machines'
import type { ToolsHost } from '../core/project-tools/common'
import type { FileDocument, WorkspaceTarget } from '../../shared/types/workspace'
import { phoneImagePath } from './image-path'
import { phoneDiff, PHONE_DIFF_LIMIT, type PhoneDiff } from './diff'
import { PushScheduler, pushChanges, waitingCount, type PushPayload } from './push'
import type { MobileStore } from './store'

const contract: Readonly<Record<string, IpcChannelSpec>> = IPC_CONTRACT
type MobileAccess = NonNullable<IpcChannelSpec['mobile']>

/** 二维码有效期 */
export const PAIRING_TTL = 5 * 60_000
/** 每部手机最多同时盯几个会话的实时事件 */
const MAX_WATCHED = 4
/** 会话列表推送的节流间隔 */
const SESSIONS_THROTTLE = 500
/**
 * 流式增量攒这么久打包成一帧发（云端每条连接限 500 帧/秒，docs/mobile-remote.md §17.4）；
 * 只对 hello 时说了能拆包的手机这样做
 */
export const DELTA_BATCH = 100
/** 攒着的增量超过这么多字符就立刻发，一帧不会太大（单帧 1 MB，中文转义后会变长） */
const DELTA_BATCH_CHARS = 64_000
/**
 * 这么久没收到手机的任何消息：当它不在前台（突然断网时中转要等心跳超时才发现），照样推送提醒。
 * 新版手机在前台时每 20 秒说一次 away(false)
 */
const SILENT_AFTER = 45_000
/** 推给手机的会话列表最多几条（去掉归档，按更新时间） */
const MAX_SESSIONS = 200
/** 搜索对话内容最多回几条 */
const MAX_SEARCH = 30
/** 单张图片的 base64 不超过这么长才整张发（单帧 1 MB，压缩加密后留余量）；更大的先缩小 */
export const IMAGE_INLINE = 700_000
/** 缩小图片时依次试的长边 */
const SHRINK_EDGES = [2048, 1600, 1200, 800]
/** 手机打开的文本文件最多发这么多字符（按行截断） */
export const PHONE_TEXT_LIMIT = 500_000
/** 产物最多回几轮、几个交付 */
const MAX_ARTIFACTS = 100

export interface GatewayDeps {
  lanEndpoint?(): string | null
  allowLan?(id: string): boolean
  store: Pick<MobileStore, 'desktopId' | 'device' | 'devices' | 'addDevice' | 'touch' | 'keypair'>
  desktopName(): string
  relay(): string
  /** 手机网页版的地址：二维码做成这个地址的链接，手机相机扫了直接打开；null 时二维码是 pixelsky:// */
  web?(): string | null
  call: EngineCall
  /** 按项目所在机器查已登记的工作树，手机只能指定资源编号。 */
  workspaces?: {
    resolve: ToolsHost['resolve']
    choices(projectId: string): Promise<WorkspaceChoice[]>
    machine(projectId: string): string | null
  }
  /** 经中转发一帧给手机 */
  send(phone: string, frame: Uint8Array): void
  codec: Codec
  /**
   * 云端的设备管理（M2，services/cloud 的 /v1/bridge/*）：配对码、确认、移除。
   * 为 null 时（单元测试、本机测试中转）不经过云端，二维码里没有配对码。
   */
  cloud: CloudDevices | null
  /** 配对状态、在线状态变了（设置页刷新） */
  changed(): void
  now?(): number
  /** 推送提醒攒多久合成一条、两条至少隔多久（测试改短），默认 PUSH_DELAY / PUSH_GAP */
  pushTiming?: { delay: number; gap: number }
  /**
   * 本机引擎宿主上的只读查询（手机的「默认引擎」「搜索对话内容」）。契约里的 engine:defaults、engine:search
   * 跟着电脑界面当前选中的机器走，手机没法指定，所以只查本机；没有时手机退回自己的做法。
   */
  local?: LocalQueries | null
  /** 把一张图缩小成 JPEG（Electron 的 nativeImage）；解不开时返回 null。没有时取不到超过单帧的图 */
  shrinkImage?(image: ImageAttachment, maxEdge: number): ImageAttachment | null
}

export interface LocalQueries {
  defaultEngine(): EngineId
  /** 电脑上开了「允许手机开完全放行」（设置 › 手机，默认关）：开着时手机能切 full / auto */
  allowFull?(): boolean
  /** 核对本机已载入会话的发送编号，不读取对话正文。 */
  sendStatus?(sessionId: string, queueId: string): { queueId: string; status: string } | null
  search(text: string, projectId: string | null, signal: AbortSignal): Promise<SearchResponse>
  /** 加项目时列这台电脑上的目录（不传时从主目录开始） */
  directories?(path: string | null): Promise<DirectoryChoices>
  /** 把这台电脑上的一个目录加成项目 */
  addProject?(path: string): ProjectRecord | Promise<ProjectRecord>
  /** 电脑登录的平台账号（抽屉底部的头像、余额）；没登录为 null */
  account?(): Promise<PhoneAccount | null> | PhoneAccount | null
  /** 订阅账号的额度（Claude / ChatGPT / Google，docs/mobile-app.md §17）：一分钟内取过就用缓存 */
  quota?(provider: EngineQuotaProvider): Promise<AccountQuota | null>
  /** 这个引擎在电脑上配好的额度来源（平台线路、自定义接口）；没有时手机不能换来源 */
  sources?(engine: EngineId): Promise<DesktopSources>
  /** 电脑的反馈（设置 › 反馈）；反馈模块还没起来时为 null */
  feedback?(): PhoneFeedback | null
  /** 对话的 PR（session-status）；还没起来时为 null */
  prs?(): PhonePrs | null
  /** 协作频道（channels/ipc.ts 的 initChannels）；还没起来时为 null */
  channels?(): PhoneChannels | null
  /** AI 审查结果（reviews/ipc.ts 的 initReviews）；还没读完文件时为 null */
  reviews?(): PhoneReviews | null
  /** 充值（account/checkout.ts、store.ts）；没有时手机上没有充值 */
  checkout?: PhoneCheckout
  /** 云端生图（image/ipc.ts，docs/mobile-app.md §24.7）；没有时手机上没有「生成图片」 */
  images?: PhoneImages
}

/** 能生图的平台线路：倍率和每张单价（美元，没乘倍率；没配为 null）给手机算价格 */
export interface PhoneImageRoutes {
  routes: { id: string; name: string; rate: number; prices: Record<'1k' | '2k' | '4k', number> | null }[] | null
  error: string | null
}

export interface PhoneImages {
  routes(): Promise<PhoneImageRoutes>
  /** 参数由电脑的 cloudImageArgs 再校验一遍；返回对话里那张卡的条目 id */
  generate(input: Record<string, unknown>): { itemId: string }
}

/** 网关转给电脑账号模块的充值操作（docs/mobile-app.md §15.13） */
export interface PhoneCheckout {
  store(): Promise<StoreCatalog>
  create(input: unknown): Promise<CheckoutOrder>
  get(orderId: unknown): Promise<CheckoutOrder>
  verify(orderId: unknown): Promise<CheckoutOrder>
  cancel(orderId: unknown): Promise<CheckoutOrder>
  pending(): Promise<CheckoutOrder[]>
  /** 电脑上打开浏览器确认账号（PANEL_REAUTH_REQUIRED 时） */
  panelVerify(): Promise<void>
}

/** 网关用到的审查结果存储那几个操作（reviews/store.ts 的 ReviewStore） */
export interface PhoneReviews {
  session(sessionId: string): SessionReviews
  setStatus(sessionId: string, turnKey: string, itemId: string, status: ReviewStatus): boolean
  markSent(sessionId: string, turnKey: string, ids: readonly string[], text: string): void
}

/** 网关用到的频道服务那几样（core/channels/service.ts 的 Channels）：读频道，团队的收件箱和同意派活（§16.2） */
export interface PhoneChannels {
  state(): {
    self: { id: string }
    channels: Channel[]
    members: ChannelMember[]
    teams?: { id: string; name: string }[]
    inbox?: TeamInboxItem[]
    inboxSupported?: boolean
    needs?: ChannelNeed[]
  }
  /** 本机频道里发言、操作流程卡、任务卡（docs/ui/im-channel-ease.md §2 C）：和电脑上同一套 Channels 方法 */
  post?(channelId: string, input: PostInput): Promise<unknown>
  flowAction?(channelId: string, action: FlowAction): Promise<unknown>
  taskAction?(taskId: string, action: ChannelTaskAction): Promise<void>
  /** 任务卡在哪个频道（没有这张卡时 null） */
  taskChannel?(taskId: string): string | null
  patchInbox?(teamId: string, key: string, patch: TeamInboxPatch): Promise<void>
  approveTask?(taskId: string, approve: boolean): Promise<void>
  page(
    channelId: string,
    before?: number | null,
    beforeId?: string | null,
  ): { messages: ChannelMessage[]; more: boolean } | Promise<{ messages: ChannelMessage[]; more: boolean }>
  attachments(channelId: string, messageId: string): ChannelAttachments | Promise<ChannelAttachments>
}

/** 手机能看到的账号信息：名字、余额、套餐名、平台额度窗口（§17），不带邮箱、分组 */
export type PhoneAccount = {
  name: string
  balance: number | null
  currency: string
  plan: string | null
  updatedAt: number
  /** 平台额度：每个窗口（「5h」「1d」「7d」）已用金额和上限；上限 0 是不限 */
  rateLimits: { window: string; used: number; limit: number }[]
}

/** 给手机的账号信息：挑名字、余额、套餐名和额度窗口，邮箱、分组都不带 */
export function phoneAccount(info: AccountInfo | null): PhoneAccount | null {
  if (!info) return null
  const { name, balance, currency, plan, updatedAt } = info
  const rateLimits = (info.rateLimits ?? []).slice(0, 10).map(r => ({ window: r.window, used: r.used, limit: r.limit }))
  return { name, balance, currency, plan: plan?.name ?? null, updatedAt, rateLimits }
}

/** 给手机的订阅额度（§17）：窗口、分模型额度、整体被拒；不带账号邮箱、点数和重置卡明细 */
export function phoneQuota(q: AccountQuota | null): Record<string, unknown> | null {
  if (!q) return null
  const win = (w: {
    durationMins: number | null
    usedPercent: number
    resetsAt: number | null
    rejected?: boolean
  }) => ({
    durationMins: w.durationMins,
    usedPercent: w.usedPercent,
    resetsAt: w.resetsAt,
    rejected: w.rejected === true,
  })
  return {
    provider: q.provider,
    status: q.status,
    plan: q.plan,
    windows: q.windows.map(w => ({ id: w.id, ...win(w) })),
    models: (q.extras.models ?? []).slice(0, 10).map(m => ({ name: cut(m.name, 40), ...win(m) })),
    blocked: q.blocked ? { resetsAt: q.blocked.resetsAt } : null,
    observedAt: q.observedAt,
  }
}

/** 手机搜索对话内容的结果 */
export interface PhoneSearch {
  results: SearchResult[]
  truncated: boolean
  partial?: boolean
}

export interface CloudDevices {
  pairing(): Promise<{ code: string; expiresAt: number }>
  confirm(phone: string): Promise<void>
  remove(phone: string): Promise<void>
  /** 网页推送（§22.2）：请云端推给这部手机；手机没登记推送时云端什么都不做 */
  push?(phone: string, payload: PushPayload): Promise<void>
}

interface Peer {
  lan?: LanConnection
  phone: string
  channel: SecureChannel
  rpc: RpcCore
  watching: string[]
  /** 进行中的搜索：新的搜索来了就取消它 */
  search?: AbortController
  /** 电脑上已经吊销：回完这一次就断开 */
  revoked?: boolean
  /** 手机页面切到后台了（它自己说的）：照样推送提醒 */
  away?: boolean
  /** 最后一次收到这部手机的消息 */
  heardAt?: number
  /** 手机能拆开打包成一帧的多个事件（hello 时说的）；旧版手机不能，事件照旧一条一帧 */
  batch?: boolean
  /** 攒着还没发的会话事件 */
  pending?: SessionEvent[]
  /** 每个会话最后发给这部手机的 PR 列表（JSON）：没变的不再发 */
  prSent?: Map<string, string>
  /** 手机开着的频道（channelMessages 时记下，channelUnwatch 清掉）：新消息只推这个 */
  openChannel?: string | null
  pendingChars?: number
  flushTimer?: ReturnType<typeof setTimeout>
}

type SessionEvent = Extract<HostEvent, { kind: 'session' }>

interface Pairing {
  lan?: boolean
  socket?: LanConnection
  secret: string
  offer: string
  expires: number
  status: MobilePairing['status']
  request: { phone: string; publicKey: Uint8Array; name: string } | null
}

/** 手机看到的会话列表：不含归档，最近更新的在前，最多 200 条；去掉审批内容（手机不读，大了会超过单帧上限） */
export function phoneSessions(list: readonly SessionSummary[]): SessionSummary[] {
  return list
    .filter(s => !s.record.archivedAt)
    .sort((a, b) => b.record.updatedAt - a.record.updatedAt)
    .slice(0, MAX_SESSIONS)
    .map(({ pending: _pending, ...s }) => s)
}

const asString = (v: unknown, max = 200): string => {
  if (typeof v !== 'string' || !v || v.length > max) throw new Error('MOBILE_BAD_ARGUMENT')
  return v
}

// ---------------------------------------------------------------------------
// 工具（docs/mobile-remote.md §18.4）
// ---------------------------------------------------------------------------

/** 项目或会话（第一个参数）：只认 { projectId } / { sessionId }，跟着它所在的机器走 */
function workspaceArg(v: unknown): { projectId: string } | { sessionId: string } {
  const o = (v ?? {}) as Record<string, unknown>
  if (o.copyId !== undefined || (o.sessionId !== undefined && o.projectId !== undefined))
    throw new Error('MOBILE_BAD_ARGUMENT')
  return typeof o.sessionId === 'string' ? { sessionId: asString(o.sessionId) } : { projectId: asString(o.projectId) }
}

/** 写操作只接受项目。即使同时给了项目编号也不把副本上的操作改投项目。 */
function gitWriteArg(v: unknown): { projectId: string } {
  const o = (v ?? {}) as Record<string, unknown>
  if (o.sessionId !== undefined || o.copyId !== undefined || o.folder !== undefined) throw new Error('MOBILE_FORBIDDEN')
  return { projectId: asString(o.projectId) }
}

/**
 * 项目里的相对路径，根目录是空字符串（越界由文件 / Git 那一层按项目目录校验）。
 * 「::0/完整路径」是电脑上给项目外文件用的（core/workspace-files.ts locateFolder），手机不能用，否则能读整台电脑
 */
function relativePath(v: unknown): string {
  if (v === undefined || v === null) return ''
  if (typeof v !== 'string' || v.length > 4096 || /^::0(?:[\\/]|$)/.test(v)) throw new Error('MOBILE_BAD_ARGUMENT')
  return v
}

function pathsArg(v: unknown): string[] | 'all' {
  if (v === 'all') return 'all'
  if (!Array.isArray(v) || !v.length || v.length > 1000) throw new Error('MOBILE_BAD_ARGUMENT')
  return v.map(p => asString(p, 4096))
}

const field = (o: Record<string, unknown>, key: string, max: number): Record<string, string> =>
  typeof o[key] === 'string' && (o[key] as string).length <= max ? { [key]: o[key] as string } : {}

/** 任务的字段：标题、说明、状态、优先级、截止日期（其余的不让手机改） */
function taskArg(v: unknown): Record<string, string> {
  const o = (v ?? {}) as Record<string, unknown>
  return {
    ...field(o, 'title', 200),
    ...field(o, 'note', 4000),
    ...field(o, 'status', 20),
    ...field(o, 'priority', 20),
    ...field(o, 'due', 10),
  }
}

interface PhoneTool {
  access: MobileAccess
  /** 按手机能给的重新拼参数 */
  args(args: unknown[]): unknown[]
}

/**
 * 手机能用的工具。契约里这些通道跟着电脑界面选中的机器走，不能标 mobile，所以由网关放行：
 * 参数按这里重新拼，第一个参数是项目 / 会话（和窗口同一层路由，只查它所在的机器）。
 * 写操作只有暂存、取消暂存、提交、推送（不强推）、新建 / 改任务；放弃改动、删分支、改写历史都不放行（§18.7）。
 */
export const PHONE_TOOLS: Readonly<Record<string, PhoneTool>> = {
  // 第三个参数 false：目录不存在照常报错；第四个 true：文件带大小（旧电脑不认，手机就不显示）
  'files:list': { access: 'view', args: a => [workspaceArg(a[0]), relativePath(a[1]), false, true] },
  'files:read': { access: 'view', args: a => [workspaceArg(a[0]), relativePath(a[1])] },
  // stats：每个文件带增删行数（旧电脑不认，手机就不显示）
  'projectTools:gitStatus': { access: 'view', args: a => [workspaceArg(a[0]), { stats: true }] },
  'projectTools:gitDiff': {
    access: 'view',
    args: a => {
      const o = (a[1] ?? {}) as Record<string, unknown>
      if (!['staged', 'unstaged', 'untracked', 'conflicted'].includes(o.area as string))
        throw new Error('MOBILE_BAD_ARGUMENT')
      const origPath = typeof o.origPath === 'string' ? { origPath: asString(o.origPath, 4096) } : {}
      // 图片对比（§15.17）：主进程读两端的图，网关缩小到一帧放得下
      return [workspaceArg(a[0]), { path: asString(o.path, 4096), area: o.area, ...origPath }]
    },
  },
  'projectTools:tasks': { access: 'view', args: a => [asString(a[0])] },
  'engine:artifacts': {
    access: 'view',
    args: a => {
      const o = (a[0] ?? {}) as Record<string, unknown>
      const days = typeof o.days === 'number' && Number.isInteger(o.days) ? Math.min(30, Math.max(1, o.days)) : 7
      return [{ ...workspaceArg(o), days }]
    },
  },
  'engine:artifactChange': {
    access: 'view',
    args: a => {
      const o = (a[0] ?? {}) as Record<string, unknown>
      return [{ sessionId: asString(o.sessionId), itemId: asString(o.itemId) }]
    },
  },
  'projectTools:gitStage': { access: 'act', args: a => [gitWriteArg(a[0]), pathsArg(a[1])] },
  'projectTools:gitUnstage': { access: 'act', args: a => [gitWriteArg(a[0]), pathsArg(a[1])] },
  'projectTools:gitCommit': {
    access: 'act',
    args: a => {
      const o = (a[1] ?? {}) as Record<string, unknown>
      return [gitWriteArg(a[0]), { message: asString(o.message, 20_000), all: o.all === true, push: o.push === true }]
    },
  },
  'projectTools:gitPush': {
    access: 'act',
    args: a => [gitWriteArg(a[0]), { publish: (a[1] as { publish?: unknown } | null)?.publish === true }],
  },
  'projectTools:createTask': { access: 'act', args: a => [asString(a[0]), taskArg(a[1])] },
  'projectTools:updateTask': { access: 'act', args: a => [asString(a[0]), taskArg(a[1])] },
}

/**
 * 手机能用的反馈调用和要的权限：看列表、回复、附件、预览、标已读只要「只看」；
 * 提交、补充、关闭以电脑账号的名义发出，要「可操作」（docs/mobile-app.md §8.5 第 3 问）
 */
export const FEEDBACK_ACCESS: Readonly<Record<string, MobileAccess>> = {
  'feedback:state': 'view',
  'feedback:list': 'view',
  'feedback:get': 'view',
  'feedback:attachment': 'view',
  'feedback:preview': 'view',
  'feedback:markAllRead': 'view',
  'feedback:create': 'act',
  'feedback:reply': 'act',
  'feedback:close': 'act',
}

/**
 * 手机的 PR 调用和要的权限（docs/mobile-app.md §15.4）：看、重查、合并方式只要「只看」；
 * 让 AI 修（往对话里发消息）、合并要「可操作」
 */
export const PR_ACCESS: Readonly<Record<string, MobileAccess>> = {
  prs: 'view',
  prRefresh: 'view',
  prMergeOptions: 'view',
  prFix: 'act',
  prMerge: 'act',
}
/** 手机点「重查」最快多久一次（同一个会话） */
export const PR_REFRESH_GAP = 10_000
/** PR 变了推给手机：合并节流 */
const PR_EVENT_THROTTLE = 500

/** 手机看的 PR：检查最多 20 项，名字截短；不给提交号（自动修检查用的，手机协议不变） */
export function phonePrs(list: readonly SessionPr[] | undefined): SessionPr[] {
  return (list ?? []).map(({ headOid: _oid, ...pr }) =>
    pr.checks
      ? { ...pr, checks: pr.checks.slice(0, 20).map(c => ({ name: c.name.slice(0, 200), state: c.state, url: c.url })) }
      : pr,
  )
}

/**
 * 手机的充值调用和要的权限（docs/mobile-app.md §15.13）：看商品、查单只要「只看」；
 * 下单、取消、请电脑打开确认页要「可操作」
 */
export const CHECKOUT_ACCESS: Readonly<Record<string, MobileAccess>> = {
  store: 'view',
  checkoutGet: 'view',
  checkoutVerify: 'view',
  checkoutPending: 'view',
  checkoutCreate: 'act',
  checkoutCancel: 'act',
  panelVerify: 'act',
}

/** 手机看的商品：不给面板页地址（手机打开不了电脑浏览器里的登录状态） */
export function phoneStore(c: StoreCatalog): Omit<StoreCatalog, 'purchaseUrl' | 'redeemUrl'> {
  const { purchaseUrl: _p, redeemUrl: _r, ...rest } = c
  return rest
}

/** 手机看的订单：不带手续费明细之外的内部字段；支付链接和码内容只在待付时有（parseOrder 已经这样了） */
export function phoneOrder(o: CheckoutOrder): Record<string, unknown> {
  return {
    orderId: o.orderId,
    kind: o.kind,
    status: o.status,
    method: o.method,
    methodLabel: o.methodLabel,
    payAmount: o.payAmount,
    payCurrency: o.payCurrency,
    credited: o.credited,
    bonus: o.bonus,
    plan: o.plan,
    payUrl: o.payUrl,
    qrContent: o.qrContent,
    expiresAt: o.expiresAt,
    serverTime: o.serverTime,
    reused: o.reused,
  }
}

/** 电脑账号模块抛的带码错误（codedError 的 checkout.X）换成手机认得的 MOBILE_CHECKOUT_X；金额范围带上 min:max */
export function checkoutErrorCode(e: unknown): Error {
  const message = e instanceof Error ? e.message : String(e)
  const at = message.indexOf('{')
  if (at >= 0)
    try {
      const v = JSON.parse(message.slice(at)) as { code?: unknown; params?: Record<string, unknown> }
      if (typeof v.code === 'string' && v.code.startsWith('checkout.')) {
        const code = 'MOBILE_CHECKOUT_' + v.code.slice('checkout.'.length)
        const p = v.params ?? {}
        return new Error(typeof p.min === 'number' && typeof p.max === 'number' ? `${code}:${p.min}:${p.max}` : code)
      }
    } catch {
      /* 不是带码的，原样 */
    }
  return e instanceof Error ? e : new Error(message)
}

/** 手机的审查调用和要的权限（docs/mobile-app.md §15.5）：看只要「只看」；标忽略、发去修要「可操作」 */
export const REVIEW_ACCESS: Readonly<Record<string, MobileAccess>> = {
  reviews: 'view',
  reviewItem: 'act',
  reviewFix: 'act',
}

/** 手机看的审查结果：没按格式回的原文截短 */
export function phoneReviews(turns: SessionReviews): SessionReviews {
  const out: SessionReviews = {}
  for (const [turnKey, r] of Object.entries(turns))
    out[turnKey] = r.raw && r.raw.length > PHONE_TEXT_LIMIT ? { ...r, raw: r.raw.slice(0, PHONE_TEXT_LIMIT) } : r
  return out
}

/** 手机看频道的调用（docs/mobile-app.md §15.6）：看的「只看」的手机也能用；CHANNEL_ACT 里的要「可以操作」 */
export const CHANNEL_METHODS = new Set([
  'channels',
  'channelMessages',
  'channelImage',
  'channelUnwatch',
  'channelNeeds',
  'channelPost',
  'channelFlow',
  'channelTask',
  'teamInbox',
  'teamInboxPatch',
  'teamApprove',
])
/** 本机频道里的写操作（docs/ui/im-channel-ease.md §2 C） */
const CHANNEL_ACT = new Set(['channelPost', 'channelFlow', 'channelTask'])
/** 手机上能对任务卡做的：停、取消排队、重试、放行被拦下的接力 */
const PHONE_TASK_ACTIONS: ReadonlySet<string> = new Set<ChannelTaskAction>(['stop', 'cancel', 'retry', 'continue'])
/** 频道消息正文最多给手机多少字 */
export const CHANNEL_TEXT_LIMIT = 4000
/** 手机在频道里发一条最多多少字（同电脑输入框的上限） */
const CHANNEL_POST_LIMIT = 20_000
/** 回答、打回说明最多多少字 */
const CHANNEL_ANSWER_LIMIT = 4000

/** 手机发来的流程卡操作：开工 / 放弃 / 停止 / 暂停 / 继续、人工关卡、回答问题、合并回主目录、草稿里换执行人和审核人；改标题、加删步骤、换人拟计划到电脑上 */
export function phoneFlowAction(raw: unknown): FlowAction {
  const a = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const messageId = asString(a.messageId)
  switch (a.type) {
    case 'start':
    case 'discard':
    case 'stop':
    case 'pause':
    case 'resume':
      return { type: a.type, messageId }
    case 'gate': {
      if (a.decision !== 'approve' && a.decision !== 'reject') throw new Error('MOBILE_BAD_ARGUMENT')
      const note = typeof a.note === 'string' ? a.note.trim().slice(0, CHANNEL_ANSWER_LIMIT) : ''
      if (a.decision === 'reject' && !note) throw new Error('MOBILE_BAD_ARGUMENT')
      return { type: 'gate', messageId, stepId: asString(a.stepId), decision: a.decision, ...(note ? { note } : {}) }
    }
    case 'answer':
      return { type: 'answer', messageId, stepId: asString(a.stepId), text: asString(a.text, CHANNEL_ANSWER_LIMIT) }
    case 'decide': {
      const index = typeof a.index === 'number' && Number.isInteger(a.index) && a.index >= 0 ? a.index : -1
      if (index < 0) throw new Error('MOBILE_BAD_ARGUMENT')
      return { type: 'decide', messageId, stepId: asString(a.stepId), index, choice: asString(a.choice, 300) }
    }
    case 'answers': {
      if (!Array.isArray(a.answers) || !a.answers.length || a.answers.length > 20)
        throw new Error('MOBILE_BAD_ARGUMENT')
      return { type: 'answers', messageId, answers: a.answers.map(x => asString(x, CHANNEL_ANSWER_LIMIT)) }
    }
    case 'land':
      return { type: 'land', messageId }
    case 'setMember':
      return { type: 'setMember', messageId, stepId: asString(a.stepId), memberId: asString(a.memberId) }
    case 'setReviewers': {
      if (!Array.isArray(a.memberIds) || a.memberIds.length > 8) throw new Error('MOBILE_BAD_ARGUMENT')
      return {
        type: 'setReviewers',
        messageId,
        stepId: asString(a.stepId),
        memberIds: a.memberIds.map(x => asString(x)),
      }
    }
    default:
      throw new Error('MOBILE_BAD_ARGUMENT')
  }
}

/** 手机发来的一条频道消息：正文、回复哪条、防重复的 id；图片和文件第一版不带 */
export function phonePost(raw: unknown): PostInput {
  const p = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const text = asString(p.text, CHANNEL_POST_LIMIT)
  if (!text.trim()) throw new Error('MOBILE_BAD_ARGUMENT')
  const replyToId = p.replyToId == null ? null : asString(p.replyToId)
  return { text, replyToId, clientId: `mobile:${asString(p.clientId, 100)}` }
}

/** 「需要你」一条（通知用）：种类、停下原因、在哪、一句话 */
export function phoneNeed(n: ChannelNeed): Record<string, unknown> {
  return {
    key: n.key,
    // 合成一件的 sig 每多停一项就变，手机按它判断要不要再提醒：给固定值
    sig: n.count ? 'hour' : n.sig,
    kind: n.kind,
    pause: n.pause ?? null,
    channelId: n.channelId,
    messageId: n.messageId ?? null,
    taskId: n.taskId ?? null,
    memberId: n.memberId,
    text: cut(n.text, 200),
    at: n.at,
  }
}

/** 电脑文件接口的报错是不是「文件 / 目录 / 会话不存在」（其余当读不到：机器离线、SSH 断了） */
export function fileMissing(e: unknown): boolean {
  const message = e instanceof Error ? e.message : String(e)
  return /files\.notFound|ENOENT|不存在|not found/i.test(message)
}

const cut = (text: string | null | undefined, limit: number): string | null =>
  text == null ? null : text.length > limit ? text.slice(0, limit) + '…' : text

/** 手机看的成员：名字、是不是 AI、引擎、头像颜色和字、状态 */
export function phoneMember(m: ChannelMember): Record<string, unknown> {
  if (m.kind === 'human') return { id: m.id, kind: 'human', name: m.name, you: m.you === true }
  return {
    id: m.id,
    kind: 'agent',
    name: m.name,
    engine: m.engine,
    status: m.status,
    color: m.avatar?.color ?? null,
    text: m.avatar?.text ?? m.avatar?.emoji ?? null,
  }
}

/** 手机看的一条频道消息：只留时间线要画的；讨论串里的、流程卡不给（手机第一版不画） */
export function phoneChannelMessage(m: ChannelMessage, selfId: string | null = null): Record<string, unknown> | null {
  const base = { id: m.id, at: m.at }
  if (m.kind === 'event')
    return {
      ...base,
      kind: 'event',
      event: m.event,
      actorId: m.actorId,
      targetId: m.targetId ?? null,
      value: cut(m.value, 200),
    }
  if (m.kind === 'task')
    return {
      ...base,
      kind: 'task',
      authorId: m.authorId,
      assigneeId: m.assigneeId,
      title: cut(m.title, 300),
      status: m.status,
      sessionId: m.sessionId ?? null,
      summary: cut(m.summary, 500),
      diff: m.diff ?? null,
      error: cut(m.error, 300),
      decision: cut(m.decision, 300),
      // 团队卡（§16.2）：失败原因代码（手机换成文字）、跑过几次、等同意时我能不能点（同电脑 teamModel.canApprove）
      reason: m.reason ?? null,
      runs: m.runs?.length ?? 0,
      canApprove: m.status === 'approval' && !!selfId && m.ownerId === selfId,
      // 本机卡（docs/ui/im-channel-ease.md §2 C）：等你确认的那一项（手机照会话里的审批答）、接力被拦下
      request: m.status === 'waiting' && m.request ? phoneTaskRequest(m.request) : null,
      waitingCount: m.status === 'waiting' ? (m.waitingCount ?? 1) : 0,
      held: m.status === 'queued' && !!m.relay?.held,
      flowStep: !!m.flow,
    }
  if (m.threadId) return null
  if (m.flow) {
    const f = m.flow
    return {
      ...base,
      kind: 'flow',
      authorId: m.authorId,
      // 旧版 App 不认 flow，当消息显示这一句
      text: cut(f.title, 300),
      title: cut(f.title, 300),
      status: f.status,
      paused: f.paused ? { reason: f.paused.reason, stepId: f.paused.stepId, limit: f.paused.limit ?? null } : null,
      plannerId: f.planner?.memberId ?? null,
      planFailed: f.planFailed ? (cut(f.planFailed.error, 300) ?? '') : null,
      // 汇合在副本里做的：做完后手机上也能合并回主目录
      land: f.land
        ? {
            status: f.land.status,
            branch: cut(f.land.branch, 200),
            files: (f.land.files ?? []).slice(0, 5).map(x => cut(x, 300)),
            error: cut(f.land.error, 300),
          }
        : null,
      steps: f.steps.slice(0, 30).map(s => ({
        id: s.id,
        title: cut(s.title, 300),
        memberId: s.memberId,
        // 审查步审哪一步：手机草稿里按它把审核人挂在被审的那步下面
        kind: s.kind,
        target: s.target ?? null,
        status: s.status,
        gate: s.gate === true,
        question: cut(s.question?.text, CHANNEL_ANSWER_LIMIT),
        summary: s.status === 'gated' ? cut(s.result?.summary, 500) : null,
      })),
      questions: (f.questions ?? []).slice(0, 10).map(q => ({
        q: cut(q.q, 1000),
        options: q.options.slice(0, 8).map(o => cut(o, 200)),
        answer: cut(q.answer, 1000),
      })),
    }
  }
  return {
    ...base,
    kind: 'message',
    authorId: m.authorId,
    text: cut(m.text, CHANNEL_TEXT_LIMIT),
    format: m.format,
    taskId: m.taskId ?? null,
    images: (m.attached?.images ?? []).length,
    files: (m.attached?.files ?? []).map(f => f.name),
  }
}

/** 任务卡等你确认的那一项：手机卡片上写做什么；命令、问答、计划的细节到会话里看 */
function phoneTaskRequest(r: ApprovalRequest): Record<string, unknown> {
  return {
    requestId: r.requestId,
    kind: r.kind,
    title: cut(r.title, 200),
    command: cut(r.command, 300),
    files: (r.changes ?? []).slice(0, 5).map(c => c.path),
  }
}

/** 收件箱一行（§16.2）：原文截短，时间、状态照给 */
export function phoneInboxItem(i: TeamInboxItem): Record<string, unknown> {
  return {
    teamId: i.teamId,
    key: i.key,
    channelId: i.channelId,
    kind: i.kind,
    actor: i.actor,
    text: cut(i.text, 300),
    count: i.count,
    at: i.at,
    read: i.read,
    snoozeUntil: i.snoozeUntil,
    muted: i.muted,
  }
}

/** 手机改收件箱一行：只认这四个字段（同 channels/ipc.ts 的 channels:inbox） */
export function inboxPatch(raw: unknown): TeamInboxPatch {
  const p = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const patch: TeamInboxPatch = {}
  for (const k of ['read', 'archived', 'muted'] as const) {
    if (p[k] === undefined) continue
    if (typeof p[k] !== 'boolean') throw new Error('MOBILE_BAD_ARGUMENT')
    patch[k] = p[k]
  }
  const snooze = p.snoozeUntil
  if (snooze !== undefined) {
    if (snooze !== null && (typeof snooze !== 'number' || !Number.isFinite(snooze)))
      throw new Error('MOBILE_BAD_ARGUMENT')
    patch.snoozeUntil = snooze
  }
  if (!Object.keys(patch).length) throw new Error('MOBILE_BAD_ARGUMENT')
  return patch
}

/** 列表上的一行：最后一条的预览；事件、讨论串、流程卡不算 */
function lastPreview(m: ChannelMessage): string | null {
  if (m.kind === 'task') return m.title
  if (m.kind === 'event' || m.threadId || m.flow) return null
  return cut(m.text.replace(/\s+/g, ' ').trim(), 120)
}

/** 手机看的 Git 改动：电脑上比好，只发改动和前后几行 */
export type PhoneGitDiff = Pick<GitDiff, 'path' | 'binary' | 'tooLarge'> & PhoneDiff

/** 文本按行截断到 limit 以内 */
function cutText(text: string, limit: number): string {
  if (text.length <= limit) return text
  const end = text.lastIndexOf('\n', limit)
  return text.slice(0, end > 0 ? end + 1 : limit)
}

/** 手机能选的权限模式：不含 full（完全放行只能在电脑上开，docs/mobile-remote.md §21.5） */
const PHONE_MODES = ['ask', 'edits', 'plan'] as const
/** 电脑上开了「允许手机开完全放行」才收的两档 */
const PHONE_WIDE_MODES = ['auto', 'full'] as const
type PhoneMode = (typeof PHONE_MODES)[number] | (typeof PHONE_WIDE_MODES)[number]

/** 手机能改的会话设置（新建和修改共用）；平台、接口、引擎、ultracode 不让手机动 */
/** 手机选的额度来源（docs/mobile-app.md §14.4）：只能是电脑上已经配好的，网关对着 LocalQueries.sources 核对 */
export type PhoneSource = { kind: 'self' } | { kind: 'platform'; groupId: string } | { kind: 'provider'; id: string }

/** 给手机的来源列表：自定义 API 只给名字和模型，不给地址、Key；平台线路带倍率（换到更贵的手机上要确认） */
export interface PhoneSources {
  /** 平台线路，按倍率从低到高；电脑没登录、余额不足、读不到时为 null，原因在 platformError */
  platform: { id: string; name: string; rate: number; models: string[] }[] | null
  platformError: string | null
  providers: { id: string; name: string; models: string[] }[]
}

/** 电脑上解析来源时多知道的：平台账号（换到平台时写进会话记录），不发给手机 */
export interface DesktopSources extends PhoneSources {
  account: string | null
}

export interface PhoneSettings {
  /** 换额度来源；网关核对后换成记录里的 platform / provider（resolvePhoneSource），不原样传给电脑 */
  source?: PhoneSource
  permissionMode?: PhoneMode
  /**
   * 计划批准后回到哪一档（「先出计划」开关，docs/mobile-app.md §15.2）：只能是手机能开的档；
   * 规划中只换这一项 = 换「批准后用哪档」。旧电脑不认，丢掉后照旧（批准后回每步问我）
   */
  planReturn?: 'ask' | 'edits'
  /** null：用引擎默认的模型 */
  model?: string | null
  /** null：用引擎默认的强度 */
  effort?: Effort | null
  thinkingSummaries?: boolean
  /** 快速模式（docs/mobile-remote.md §25）：引擎有 fast 能力才收 */
  fast?: boolean
}

/**
 * 从一份参数里挑出手机能改的设置，别的字段一律丢掉。字段给了但值不对（包括 full）整条拒绝，不静默丢弃；
 * 值是否被这个引擎支持（权限模式、强度、模型）见 checkSettings / MobileGateway.vet
 */
function phoneSource(v: unknown): PhoneSource {
  const o = (v ?? {}) as Record<string, unknown>
  if (o.kind === 'self') return { kind: 'self' }
  if (o.kind === 'platform') return { kind: 'platform', groupId: asString(o.groupId) }
  if (o.kind === 'provider') return { kind: 'provider', id: asString(o.id) }
  throw new Error('MOBILE_BAD_ARGUMENT')
}

export function phoneSettings(o: Record<string, unknown>, allowFull = false): PhoneSettings {
  const out: PhoneSettings = {}
  if (o.source !== undefined) out.source = phoneSource(o.source)
  if (o.permissionMode !== undefined) {
    const modes: readonly unknown[] = allowFull ? [...PHONE_MODES, ...PHONE_WIDE_MODES] : PHONE_MODES
    if (!modes.includes(o.permissionMode)) throw new Error('MOBILE_BAD_ARGUMENT')
    out.permissionMode = o.permissionMode as PhoneMode
  }
  if (o.planReturn !== undefined) {
    if (o.planReturn !== 'ask' && o.planReturn !== 'edits') throw new Error('MOBILE_BAD_ARGUMENT')
    out.planReturn = o.planReturn
  }
  if (o.model !== undefined) out.model = o.model === null ? null : asString(o.model)
  if (o.effort !== undefined) {
    if (o.effort !== null && !EFFORTS.includes(o.effort as Effort)) throw new Error('MOBILE_BAD_ARGUMENT')
    out.effort = o.effort as Effort | null
  }
  if (o.thinkingSummaries !== undefined) {
    if (typeof o.thinkingSummaries !== 'boolean') throw new Error('MOBILE_BAD_ARGUMENT')
    out.thinkingSummaries = o.thinkingSummaries
  }
  if (o.fast !== undefined) {
    if (typeof o.fast !== 'boolean') throw new Error('MOBILE_BAD_ARGUMENT')
    out.fast = o.fast
  }
  return out
}

type SourcePatch = {
  platform?: { groupId: string; account: string } | null
  provider?: { id: string } | null
  model?: string | null
}

/**
 * 手机换来源 / 在平台、自定义接口的会话里换模型：对着电脑上配好的来源核对，换成记录里的 platform / provider 和模型。
 * 不在列表里的来源、线路、接口、模型整条拒绝。只换来源没给模型：原来的模型新来源里有就留着，没有就用第一个
 * （自己的账号：引擎目录里有就留着，没有就用引擎默认）。selfModels 是引擎目录里的模型（只有目标是自己的账号时要）。
 * 返回要并进补丁的字段和给电脑那条记录的说法（只有换了来源才有）
 */
export function resolvePhoneSource(
  record: { platform?: { groupId: string } | null; provider?: { id: string } | null; model?: string | null },
  settings: PhoneSettings,
  sources: DesktopSources,
  selfModels: string[] | null,
): { patch: SourcePatch; label: string | null } {
  const changing = settings.source !== undefined
  const target: PhoneSource =
    settings.source ??
    (record.platform
      ? { kind: 'platform', groupId: record.platform.groupId }
      : record.provider
        ? { kind: 'provider', id: record.provider.id }
        : { kind: 'self' })
  let models: string[] | null, patch: SourcePatch, label: string
  if (target.kind === 'platform') {
    const line = sources.platform?.find(g => g.id === target.groupId)
    if (!line || !sources.account || line.models.length === 0) throw new Error('MOBILE_BAD_ARGUMENT')
    models = line.models
    patch = { platform: { groupId: line.id, account: sources.account }, provider: null }
    label = `平台 · ${line.name}`
  } else if (target.kind === 'provider') {
    const p = sources.providers.find(x => x.id === target.id)
    if (!p) throw new Error('MOBILE_BAD_ARGUMENT')
    // 接口没列模型：模型随便填，电脑照用
    models = p.models.length ? p.models : null
    patch = { platform: null, provider: { id: p.id } }
    label = `自定义接口 · ${p.name}`
  } else {
    models = selfModels
    patch = { platform: null, provider: null }
    label = '自己的账号'
  }
  const keep = record.model ?? null
  if (settings.model !== undefined) {
    // 「用引擎默认的模型」只有自己的账号有；平台、自定义接口要指定一个
    if (settings.model === null && target.kind !== 'self') throw new Error('MOBILE_BAD_ARGUMENT')
    if (settings.model !== null && (target.kind !== 'provider' || models) && !models?.includes(settings.model))
      throw new Error('MOBILE_BAD_ARGUMENT')
    patch.model = settings.model
  } else if (changing) {
    patch.model =
      keep && (models ? models.includes(keep) : target.kind === 'provider')
        ? keep
        : target.kind === 'self'
          ? null
          : models![0]
  }
  if (!changing) {
    delete patch.platform
    delete patch.provider
  }
  return { patch, label: changing ? label : null }
}

/**
 * 引擎能力表认不认这些设置：权限模式要在 caps.permissionModes 里、强度在 caps.efforts 里、思考摘要和快速模式要引擎有这个开关。
 * 只对本会话的强度（persistent）不在能力表里（能力表喂「默认强度」），要在 modelEfforts（会话要用的模型在目录里报的档位）里
 */
export function checkSettings(caps: EngineCaps, s: PhoneSettings, modelEfforts: readonly Effort[] = []): void {
  if (s.permissionMode !== undefined && !caps.permissionModes.includes(s.permissionMode))
    throw new Error('MOBILE_BAD_ARGUMENT')
  if (s.planReturn !== undefined && !caps.permissionModes.includes(s.planReturn)) throw new Error('MOBILE_BAD_ARGUMENT')
  if (s.effort && !(isSessionOnlyEffort(s.effort) ? modelEfforts : caps.efforts).includes(s.effort))
    throw new Error('MOBILE_BAD_ARGUMENT')
  if (s.thinkingSummaries !== undefined && !caps.thinkingSummaries) throw new Error('MOBILE_BAD_ARGUMENT')
  if (s.fast !== undefined && !caps.fast) throw new Error('MOBILE_BAD_ARGUMENT')
}

const asBoolean = (v: unknown): boolean => {
  if (typeof v !== 'boolean') throw new Error('MOBILE_BAD_ARGUMENT')
  return v
}

/** 已有会话的引擎（手机能打开电脑上用任何引擎的会话） */
const asAnyEngine = (v: unknown): EngineId => {
  if (typeof v !== 'string' || !Object.hasOwn(ENGINES, v)) throw new Error('MOBILE_BAD_ARGUMENT')
  return v as EngineId
}

/** 手机上能新建、读模型目录的引擎 */
// Dot 不是在项目里干活的引擎，手机不新建它的会话
const PHONE_ENGINES: readonly unknown[] = ['claude', 'codex', 'pixel', 'antigravity', 'omp'] satisfies EngineId[]

const asEngine = (v: unknown): EngineId => {
  if (!PHONE_ENGINES.includes(v)) throw new Error('MOBILE_BAD_ARGUMENT')
  return v as EngineId
}

/** 会话标题：去首尾空白、非空、不含控制字符、不超过桌面重命名的上限 */
function asTitle(v: unknown): string {
  if (typeof v !== 'string') throw new Error('MOBILE_BAD_ARGUMENT')
  const title = v.trim()
  // eslint-disable-next-line no-control-regex -- 故意匹配控制字符：和桌面一样不让标题带换行
  if (!title || /[\u0000-\u001f\u007f]/.test(title) || Array.from(title).length > SESSION_TITLE_LIMIT)
    throw new Error('MOBILE_BAD_ARGUMENT')
  return title
}

/** 手机发图的上限（同 App / 网页版：一条最多 5 张、总共 640 KB） */
const PHONE_IMAGES = 5
const PHONE_IMAGE_BYTES = 640 * 1024

/**
 * 回退的结果给手机：文字照给；图片在手机发图的上限内才带回（放回输入框重发），超了整组不带；
 * 文件附件手机发不了，不带。dropped 是没带回的个数，手机上说一声
 */
export function phoneRewind(r: RewindResult): {
  text: string
  attachments?: ImageAttachment[]
  dropped: number
  undoable: boolean
} {
  const images = r.attachments ?? []
  const fits = images.length <= PHONE_IMAGES && images.reduce((sum, a) => sum + a.bytes, 0) <= PHONE_IMAGE_BYTES
  const kept = fits ? images : []
  return {
    text: r.text,
    ...(kept.length ? { attachments: kept } : {}),
    dropped: images.length - kept.length + (r.files?.length ?? 0),
    undoable: r.undoable === true,
  }
}

/** 旁聊的历史：旧客户端发来的最近 20 轮仍校验，按宿主实际使用的范围转发。 */
function phoneSideHistory(v: unknown): { question: string; answer: string }[] {
  if (v === undefined) return []
  if (!Array.isArray(v)) throw new Error('MOBILE_BAD_ARGUMENT')
  for (const t of v.slice(-20)) {
    const o = (t ?? {}) as Record<string, unknown>
    if (typeof o.question !== 'string' || typeof o.answer !== 'string') throw new Error('MOBILE_BAD_ARGUMENT')
  }
  return sideHistory(v)
}

/** 手机传来的参数：只留手机该给的字段，其余由电脑上的设置决定（线路、平台、引擎用电脑上的；权限模式、模型、强度只认 phoneSettings 那几项） */
export function sanitize(method: string, args: unknown[], allowFull = false): unknown[] {
  switch (method) {
    case 'engine:createSession': {
      const o = (args[0] ?? {}) as Record<string, unknown>
      // 手机选了这里不认的引擎：拒绝，不悄悄换成电脑上的默认引擎
      const engine = o.engine === undefined || o.engine === null ? {} : { engine: asEngine(o.engine) }
      return [{ projectId: asString(o.projectId), ...engine, ...phoneSettings(o, allowFull) }]
    }
    case 'engine:updateSession': {
      const patch = phoneSettings((args[1] ?? {}) as Record<string, unknown>, allowFull)
      // 一项都没留下（只给了被丢弃的字段）：没东西可改，报错让手机知道
      if (!Object.keys(patch).length) throw new Error('MOBILE_BAD_ARGUMENT')
      // 第三个参数告诉电脑这是手机改的，会话里留一条记录（ops.ts 的 engine:updateSession）
      return [asString(args[0]), patch, 'mobile']
    }
    case 'engine:catalog':
      return [asEngine(args[0])]
    case 'engine:renameSession':
      return [asString(args[0]), asTitle(args[1])]
    case 'engine:setSessionPinned':
      return [asString(args[0]), asBoolean(args[1])]
    case 'engine:archiveSession':
      return [asString(args[0]), asBoolean(args[1]), args[2] === undefined ? false : asBoolean(args[2])]
    case 'engine:send': {
      const input = args[1]
      if (typeof input === 'string') return [args[0], asString(input, 100_000)]
      const o = (input ?? {}) as Record<string, unknown>
      return [
        args[0],
        {
          text: typeof o.text === 'string' ? o.text.slice(0, 100_000) : '',
          clientMessageId: asString(o.clientMessageId),
          ...(Array.isArray(o.attachments) ? { attachments: o.attachments.slice(0, 5) } : {}),
        },
      ]
    }
    case 'engine:rewind':
      // 手机上只回退对话，不还原文件（还原会批量改用户的文件，docs/mobile-app.md §14.3）
      return [asString(args[0]), asString(args[1]), { conversation: true, code: false }]
    case 'engine:undoRewind':
      return [asString(args[0])]
    // 旁聊（docs/mobile-app.md §15.3）：一问一答，历史由手机带，最多 10 轮、每段 2 万字
    case 'engine:sideQuestion':
      return [asString(args[0]), asString(args[1], 20_000), phoneSideHistory(args[2])]
    case 'engine:cancelSideQuestion':
      return [asString(args[0])]
    case 'engine:answer': {
      // 手机不能把会话切成完全放行（docs/mobile-remote.md）：allow_all 一律拒绝
      const decision = (args[2] ?? {}) as { type?: unknown }
      if (decision.type === 'allow_all') throw new Error('MOBILE_FORBIDDEN')
      // 第四个参数告诉电脑这是手机答的：批准计划后不回完全放行（ops.ts 的 engine:answer）
      return [args[0], args[1], args[2], 'mobile']
    }
    case 'engine:compact':
      return [asString(args[0])]
    default:
      return args
  }
}

export class MobileGateway {
  private readonly peers = new Map<string, Peer>()
  private pairing: Pairing | null = null
  private pairingEpoch = 0
  // 直连握手先绑定到当前连接。收到第一条通过加密校验的消息后才能替换旧连接。
  private candidates = new Map<LanConnection, Peer>()
  private sessionsTimer: ReturnType<typeof setTimeout> | null = null
  private latestSessions: SessionSummary[] | null = null
  /** PR 变了：攒着最新的一份，节流后推给开着那个会话的手机 */
  private prTimer: ReturnType<typeof setTimeout> | null = null
  private channelsTimer: ReturnType<typeof setTimeout> | null = null
  private prState: SessionStatusState | null = null
  /** 每个会话上次手机要求重查的时间 */
  private readonly prRefreshed = new Map<string, number>()
  /** 产物扫描的请求号 */
  private scans = 0
  /** 上一次的会话列表：和这次比，算出要推送的提醒 */
  private pushPrev: SessionSummary[] | null = null
  private readonly pushes: PushScheduler

  constructor(private readonly d: GatewayDeps) {
    this.pushes = new PushScheduler(
      (phone, payload) => d.cloud?.push?.(phone, payload) ?? Promise.resolve(),
      d.pushTiming?.delay,
      d.pushTiming?.gap,
      () => this.now(),
      () => waitingCount(this.pushPrev),
    )
  }

  private now(): number {
    return this.d.now?.() ?? Date.now()
  }

  online(phone: string): boolean {
    return this.peers.has(phone)
  }

  historyReferences(id: string): number {
    let count = 0
    for (const peer of this.peers.values()) if (peer.watching.includes(id)) count++
    return count
  }

  // -------------------------------------------------------------------------
  // 配对
  // -------------------------------------------------------------------------

  pairingState(): MobilePairing | null {
    const p = this.pairing
    if (!p) return null
    const expirable = p.status === 'waiting' || (p.lan && p.status === 'confirm')
    const status = expirable && this.now() > p.expires ? 'expired' : p.status
    return {
      ...(p.lan ? { lan: true } : {}),
      offer: p.offer,
      expires: p.expires,
      status,
      request: p.request ? { name: p.request.name, fingerprint: fingerprint(p.request.publicKey) } : null,
    }
  }

  async startPairing(lan = false): Promise<MobilePairing> {
    this.cancelPairing()
    const epoch = this.pairingEpoch
    const key = this.d.store.keypair()
    if (!key) throw new Error('MOBILE_NO_CIPHER')
    const relay = lan ? this.d.lanEndpoint?.() : this.d.relay()
    if (!relay) throw new Error('MOBILE_BAD_RELAY')
    // 云端的配对码：手机拿它换设备令牌；二维码和配对码同时过期
    const cloud = !lan && this.d.cloud ? await this.d.cloud.pairing() : null
    if (epoch !== this.pairingEpoch) throw new Error('MOBILE_NO_PAIRING')
    const secret = newPairingSecret(),
      expires = cloud ? Math.min(cloud.expiresAt, this.now() + PAIRING_TTL) : this.now() + PAIRING_TTL
    const offer = encodeOffer(
      {
        v: LINK_VERSION,
        relay,
        desktop: this.d.store.desktopId,
        key: toBase64Url(key.publicKey),
        secret,
        name: this.d.desktopName().slice(0, 64),
        expires,
        ...(cloud ? { code: cloud.code } : {}),
      },
      lan ? undefined : (this.d.web?.() ?? undefined),
    )
    this.pairing = { lan, secret, offer, expires, status: 'waiting', request: null }
    return this.pairingState()!
  }

  cancelPairing(): void {
    this.pairingEpoch++
    const request = this.pairing?.request
    if (request && this.pairing?.status === 'confirm') this.reject(request.phone, this.pairing.socket)
    this.pairing = null
  }

  /** 拒绝一部扫了码的手机：告诉它，并让云端作废它的设备令牌（尽力而为，云端的待确认设备 10 分钟后也会过期） */
  private reject(phone: string, socket?: LanConnection): void {
    if (socket) return this.pairResult(phone, 'rejected', socket)
    this.pairResult(phone, 'rejected')
    void this.d.cloud?.remove(phone).catch(() => {})
  }

  /** 用户在电脑上确认或拒绝扫码的手机 */
  async decide(accept: boolean): Promise<void> {
    const p = this.pairing
    if (!p?.request || p.status !== 'confirm') throw new Error('MOBILE_NO_PAIRING')
    const { phone, publicKey, name } = p.request
    if (!accept || (p.lan && this.now() > p.expires)) {
      p.status = 'rejected'
      this.reject(phone, p.socket)
      this.d.changed()
      return
    }
    // 先让云端放行（待确认的手机只能发配对请求），再记下来、告诉手机
    if (!p.lan) await this.d.cloud?.confirm(phone)
    if (this.pairing !== p) return
    {
      this.d.store.addDevice({
        id: phone,
        ...(p.lan ? { lanOnly: true } : {}),
        name,
        publicKey: toBase64Url(publicKey),
        access: 'act',
        pairedAt: this.now(),
      })
      p.status = 'accepted'
    }
    this.pairResult(phone, 'accepted', p.socket)
    this.d.changed()
  }

  private pairResult(phone: string, status: PairStatus, socket?: LanConnection): void {
    try {
      const frame = encodeFrame(
        FrameType.PairResult,
        encodeJson(status === 'handshake_failed' ? { status, v: LINK_VERSION } : { status }),
      )
      if (socket) socket.send(frame)
      else this.d.send(phone, frame)
    } catch {}
  }

  private onPair(phone: string, body: Uint8Array, socket?: LanConnection): void {
    const p = this.pairing,
      key = this.d.store.keypair()
    let request: unknown
    try {
      request = decodeJson(body)
    } catch {
      return
    }
    // 已经允许过的手机又发来配对请求：「允许」结果帧只发一次，手机当时不在线（锁屏、切走、中转在重连）就没收到，
    // 重连后会重发请求。公钥和记下的一致就再回一次（审查报告 2026-10-14）；不一致照常走下面的配对流程
    const known = this.d.store.device(phone)
    if (known && !!known.lanOnly !== !!socket) return
    if (known && (request as { key?: unknown } | null)?.key === known.publicKey) {
      this.pairResult(phone, 'accepted', socket)
      return
    }
    // 手机切到后台可能断线。有效期内只有同一部手机可以继续等待确认。
    const resume = socket && p?.lan && p.status === 'confirm' && p.request?.phone === phone
    if (!p || !!p.lan !== !!socket || !key || (p.status !== 'waiting' && !resume) || this.now() > p.expires) {
      if (socket) this.pairResult(phone, 'expired', socket)
      return
    }
    const verified = verifyPairRequest(request, p.secret, key.publicKey)
    if (!verified) {
      if (socket) this.pairResult(phone, 'rejected', socket)
      return
    }
    if (socket) {
      if (known || phone !== 'lan-' + fingerprint(verified.publicKey).replaceAll('·', '')) return socket.close()
      if (resume && p.request) {
        if (p.request.name !== verified.name || toBase64Url(p.request.publicKey) !== toBase64Url(verified.publicKey))
          return socket.close()
        if (p.socket !== socket) p.socket?.close()
      }
      p.socket = socket
      socket.waitForApproval(p.expires - this.now())
    }
    p.request = { phone, ...verified }
    p.status = 'confirm'
    this.pairResult(phone, 'pending', socket)
    this.d.changed()
  }

  // -------------------------------------------------------------------------
  // 帧、握手、调用
  // -------------------------------------------------------------------------

  receive(phone: string, frame: Uint8Array, socket?: LanConnection): void {
    const device = this.d.store.device(phone)
    if (socket) {
      if (!this.d.lanEndpoint?.() || (device && !device.lanOnly && !this.d.allowLan?.(phone))) return socket.close()
    } else if (device?.lanOnly) return
    let decoded: ReturnType<typeof decodeFrame>
    try {
      decoded = decodeFrame(frame)
    } catch {
      return
    }
    if (decoded.type === FrameType.Pair) this.onPair(phone, decoded.body, socket)
    else if (decoded.type === FrameType.Handshake1) this.onHandshake(phone, decoded.body, socket)
    else if (decoded.type === FrameType.Data) {
      const peer = (socket && this.candidates.get(socket)) || this.peers.get(phone)
      if (!peer || peer.lan !== socket || peer.phone !== phone) return
      peer.heardAt = this.now()
      peer.channel.receive(decoded.body)
    }
  }

  private onHandshake(phone: string, body: Uint8Array, socket?: LanConnection): void {
    const device = this.d.store.device(phone),
      key = this.d.store.keypair()
    // 只是提示：结果帧不加密，手机不会因此删掉配对
    if (!key) return this.pairResult(phone, 'unavailable', socket)
    if (!device) return this.pairResult(phone, 'unknown', socket)
    let message: Uint8Array, keys
    try {
      const responder = new Responder({ local: key, remote: fromBase64Url(device.publicKey), prologue: PROLOGUE })
      responder.readMessage1(body)
      ;({ message, result: keys } = responder.writeMessage2())
    } catch {
      // 解不开（密钥对不上或版本不一致）：回一声，手机不用干等
      return this.pairResult(phone, 'handshake_failed', socket)
    }
    if (!socket) this.drop(phone)
    else if (this.candidates.has(socket)) return socket.close()
    const send = (frame: Uint8Array) => (socket ? socket.send(frame) : this.d.send(phone, frame))
    let rpc: RpcCore | null = null
    const channel = new SecureChannel(
      keys,
      send,
      value => {
        if (socket && this.candidates.get(socket) === peer) {
          this.candidates.delete(socket)
          const current = this.d.store.device(phone)
          if (
            !current ||
            current.publicKey !== device.publicKey ||
            !this.d.lanEndpoint?.() ||
            (!current.lanOnly && !this.d.allowLan?.(phone))
          )
            return socket.close()
          const old = this.peers.get(phone)
          if (old?.lan === socket) old.lan = undefined
          this.drop(phone)
          this.peers.set(phone, peer)
          socket.authenticated()
          this.d.store.touch(phone, this.now())
          this.d.changed()
        }
        if (this.peers.get(phone) === peer) rpc?.receive(value)
      },
      () => this.drop(phone, peer),
      this.d.codec,
    )
    rpc = new RpcCore(
      out => {
        channel.send(out).then(
          // 被吊销的手机：把「已吊销」的回复发出去之后再断开
          () => peer.revoked && this.drop(phone, peer),
          (error: Error) => {
            // 回复太大：告诉手机这次调用失败，而不是让它一直等到超时
            if (error.message === 'LINK_FRAME_TOO_LARGE' && 'result' in out)
              void channel.send({ id: out.id, error: 'MOBILE_TOO_LARGE' }).catch(() => {})
          },
        )
      },
      (method, args) => this.handle(peer, method, args),
    )
    const peer: Peer = { lan: socket, phone, channel, rpc, watching: [], heardAt: this.now() }
    rpc.onClose = () => this.drop(phone, peer)
    if (socket) this.candidates.set(socket, peer)
    else this.peers.set(phone, peer)
    try {
      send(encodeFrame(FrameType.Handshake2, message))
    } catch {
      this.drop(phone, peer)
      return
    }
    if (socket) return
    this.d.store.touch(phone, this.now())
    this.d.changed()
  }

  private async handle(peer: Peer, method: string, args: unknown[]): Promise<unknown> {
    const device = this.d.store.device(peer.phone)
    if (!device) {
      peer.revoked = true
      throw new Error('MOBILE_REVOKED')
    }
    // tools：这台电脑能给手机用工具和加项目（§18.4），旧版没有这个字段；
    // queueMoveBefore：认得队列调序的 { before }，旧版没有，手机据此决定发对象还是数字下标
    if (method === 'hello') {
      peer.batch = (args[0] as { batch?: unknown } | undefined)?.batch === true
      // 新连上的页面在前台：断开时排上的提醒不用推了（在后台连上的手机会接着说 away）
      this.pushes.cancel(peer.phone)
      return {
        version: LINK_VERSION,
        ...((args[0] as { lan?: unknown } | undefined)?.lan === true && this.d.lanEndpoint
          ? { lanEndpoint: this.d.lanEndpoint() }
          : {}),
        name: this.d.desktopName(),
        access: device.access,
        tools: true,
        ...(this.d.workspaces ? { workspaceRead: true } : {}),
        ...(this.d.local?.sendStatus ? { sendStatus: true } : {}),
        queueMoveBefore: true,
      }
    }
    // 页面切到后台 / 回到前台（§22.2）：后台时照样推送提醒；旧版电脑不认这个方法，手机不管报错
    if (method === 'away') {
      peer.away = args[0] === true
      if (!peer.away) this.pushes.cancel(peer.phone)
      // 已配对的 App 在前台心跳里索取地址，桌面中途开启直连也不用重启。
      return !peer.away && args[1] === true && this.d.lanEndpoint ? { lanEndpoint: this.d.lanEndpoint() } : null
    }
    if (method === 'unwatch') {
      peer.watching = peer.watching.filter(id => id !== args[0])
      return null
    }
    if (method === 'defaults')
      return { engine: this.d.local?.defaultEngine() ?? null, allowFull: this.d.local?.allowFull?.() ?? false }
    if (method === 'account') {
      if (!this.d.local?.account) throw new Error('MOBILE_UNSUPPORTED')
      return (await this.d.local.account()) ?? null
    }
    if (method === 'quota') {
      // 订阅账号的额度（§17）：只看，view 就能读
      if (!this.d.local?.quota) throw new Error('MOBILE_UNSUPPORTED')
      const provider = args[0]
      if (provider !== 'claude' && provider !== 'chatgpt' && provider !== 'google')
        throw new Error('MOBILE_BAD_ARGUMENT')
      return phoneQuota(await this.d.local.quota(provider))
    }
    if (method === 'sources') {
      // 这个引擎在电脑上配好的额度来源（docs/mobile-app.md §14.4）；平台账号不给手机
      if (!this.d.local?.sources) throw new Error('MOBILE_UNSUPPORTED')
      const { account: _account, ...forPhone } = await this.d.local.sources(asAnyEngine(args[0]))
      return forPhone
    }
    if (method === 'sendStatus') {
      if (device.access !== 'act') throw new Error('MOBILE_FORBIDDEN')
      if (!this.d.local?.sendStatus) throw new Error('MOBILE_UNSUPPORTED')
      const sessionId = asString(args[0])
      const queueId = asString(args[1], 128)
      if (!/^[A-Za-z0-9_-]+$/.test(queueId)) throw new Error('MOBILE_BAD_ARGUMENT')
      return machineOf(sessionId) === 'local' ? this.d.local.sendStatus(sessionId, queueId) : null
    }
    if (method === 'search') return this.search(peer, args)
    if (method === 'image') return this.image(peer, args)
    if (method === 'fileImage') return this.fileImage(peer, args)
    if (method === 'workspaceRead') return this.workspaceRead(peer, args)
    if (method === 'queueImage') return this.queueImage(peer, args)
    if (method === 'directories' || method === 'addProject') return this.project(device.access, method, args)
    if (Object.hasOwn(FEEDBACK_ACCESS, method)) return this.feedback(device.access, method, args)
    if (Object.hasOwn(PR_ACCESS, method)) return this.pr(peer, device.access, method, args)
    if (CHANNEL_METHODS.has(method)) return this.channels(peer, device.access, method, args)
    if (Object.hasOwn(REVIEW_ACCESS, method)) return this.reviews(peer, device.access, method, args)
    if (Object.hasOwn(CHECKOUT_ACCESS, method)) return this.checkout(device.access, method, args)
    if (method === 'imageRoutes' || method === 'imageGenerate') return this.images(device.access, method, args)
    const tool = Object.hasOwn(PHONE_TOOLS, method) ? PHONE_TOOLS[method] : undefined
    if (tool) {
      if (tool.access === 'act' && device.access !== 'act') throw new Error('MOBILE_FORBIDDEN')
      const clean = tool.args(args)
      // 产物扫描按调用方分桶，同一部手机新的会取消上一次
      if (method === 'engine:artifacts') clean[0] = { ...(clean[0] as object), requestId: ++this.scans }
      return this.toolResult(method, await this.d.call(method, clean, 'mobile:' + peer.phone))
    }
    const spec = Object.hasOwn(contract, method) ? contract[method] : undefined
    if (!spec?.mobile) throw new Error('MOBILE_UNSUPPORTED')
    if (spec.mobile === 'act' && device.access !== 'act') throw new Error('MOBILE_FORBIDDEN')
    const allowFull = this.d.local?.allowFull?.() ?? false
    const clean = sanitize(method, args, allowFull)
    const owner = 'mobile:' + peer.phone
    if (method === 'engine:updateSession' || method === 'engine:createSession') await this.vet(method, clean, owner)
    if (method === 'engine:openSessionTail') {
      // 先登记再取快照：取快照期间到的事件也推过去，手机按 seq 丢掉重复的
      const id = asString(args[0])
      peer.watching = [...peer.watching.filter(w => w !== id), id].slice(-MAX_WATCHED)
    }
    const result = await this.d.call(method, clean, owner)
    if (method === 'engine:sessions') return phoneSessions(result as SessionSummary[])
    if (method === 'engine:rewind') return phoneRewind(result as RewindResult)
    return result
  }

  /**
   * 手机要改 / 新建时带的设置，对着这个会话（新会话是将要用的）引擎的能力表和模型目录再核一遍：
   * 不支持的权限模式、强度、思考摘要，不在目录里的模型，整条拒绝。sanitize 已经拦掉了 full
   */
  private async vet(method: string, clean: unknown[], owner: string): Promise<void> {
    let engine: EngineId, settings: PhoneSettings
    let recordModel: string | null = null
    if (method === 'engine:updateSession') {
      // 引擎以电脑上这个会话记录里的为准，手机不能改引擎；运行中选了下一个引擎还没生效时，设置算它的（engine/host/sessions.ts）
      const sessions = (await this.d.call('engine:sessions', [], owner)) as SessionSummary[]
      const record = sessions.find(s => s.record.id === clean[0])?.record
      if (!record) throw new Error('MOBILE_NOT_FOUND')
      engine = record.nextEngine ?? record.engine
      settings = clean[1] as PhoneSettings
      recordModel = record.model
      // 换来源，或在平台 / 自定义接口的会话里换模型：模型要对着那个来源核（不在引擎目录里，docs/mobile-app.md §14.4）
      const viaSource = !!record.platform || !!record.provider
      if (settings.source !== undefined || (settings.model !== undefined && viaSource)) {
        if (!this.d.local?.sources) throw new Error('MOBILE_UNSUPPORTED')
        const sources = await this.d.local.sources(engine)
        const toSelf = settings.source ? settings.source.kind === 'self' : !viaSource
        // 换回自己的账号时原来的模型留不留：和电脑上一样（hooks.ts selfModelFrom），目录里的 id / 别名指向的、或引擎自己的型号都算
        const prefix = ENGINES[engine].nativeModelPrefix
        const selfModels = toSelf
          ? [
              ...(await this.catalogIds(engine, owner, true)),
              ...(record.model && prefix && record.model.startsWith(prefix) ? [record.model] : []),
            ]
          : null
        const { patch, label } = resolvePhoneSource(record, settings, sources, selfModels)
        delete settings.source
        Object.assign(settings, patch)
        if (label) clean[3] = label
        checkSettings(ENGINES[engine].caps, settings, await this.modelEfforts(engine, owner, settings, record.model))
        return
      }
    } else {
      const create = clean[0] as { engine?: EngineId }
      settings = phoneSettings(create, this.d.local?.allowFull?.() ?? false)
      if (!Object.keys(settings).length) return
      // 手机没指定引擎时用电脑上的默认引擎，并写明在参数里，核对的和实际用的是同一个
      engine = create.engine ?? this.d.local?.defaultEngine() ?? 'claude'
      create.engine = engine
      // 新建时选来源（docs/mobile-app.md §20）：和已有会话换来源一样对着电脑上配好的核对，换成记录里的字段
      if (settings.source !== undefined) {
        if (!this.d.local?.sources) throw new Error('MOBILE_UNSUPPORTED')
        const sources = await this.d.local.sources(engine)
        const selfModels = settings.source.kind === 'self' ? await this.catalogIds(engine, owner, true) : null
        const { patch } = resolvePhoneSource({}, settings, sources, selfModels)
        delete (create as PhoneSettings).source
        delete settings.source
        Object.assign(create, patch)
        Object.assign(settings, patch)
        checkSettings(ENGINES[engine].caps, settings, await this.modelEfforts(engine, owner, settings, null))
        return
      }
    }
    checkSettings(ENGINES[engine].caps, settings, await this.modelEfforts(engine, owner, settings, recordModel))
    if (typeof settings.model === 'string' && !(await this.catalogIds(engine, owner)).includes(settings.model))
      throw new Error('MOBILE_BAD_ARGUMENT')
  }

  /**
   * 要的是只对本会话的强度时：会话要用的模型（这次设的 → 记录里的 → 配置里的 → 目录标默认的）在目录里报的档位，
   * 找法同电脑上的 catalogModel（hooks.ts）；不是这种强度、或目录里找不到时为空
   */
  private async modelEfforts(
    engine: EngineId,
    owner: string,
    s: PhoneSettings,
    recordModel: string | null,
  ): Promise<readonly Effort[]> {
    if (!s.effort || !isSessionOnlyEffort(s.effort)) return []
    const catalog = (await this.d.call('engine:catalog', [engine], owner)) as EngineCatalog | null
    const models = catalog?.models ?? []
    const key =
      (s.model !== undefined ? s.model : recordModel) ??
      catalog?.currentModel ??
      models.find(m => m.isDefault)?.id ??
      null
    if (!key) return []
    const found =
      models.find(m => m.id === key) ?? (key.includes('/') ? undefined : models.find(m => m.id.endsWith(`/${key}`)))
    return found?.efforts ?? []
  }

  /** 引擎目录里的模型 id；resolved 为 true 时连别名指向的型号一起 */
  private async catalogIds(engine: EngineId, owner: string, resolved = false): Promise<string[]> {
    const catalog = (await this.d.call('engine:catalog', [engine], owner)) as EngineCatalog | null
    return (catalog?.models ?? []).flatMap(m => (resolved && m.resolved ? [m.id, m.resolved] : [m.id]))
  }

  /** 文件与 Git 只读切换。旧版没有这个调用，不能让它把缺失的副本当成项目。 */
  private async workspaceRead(peer: Peer, args: unknown[]): Promise<unknown> {
    const host = this.d.workspaces
    if (!host) throw new Error('MOBILE_UNSUPPORTED')
    const o = (args[0] ?? {}) as Record<string, unknown>
    const method = asString(args[1])
    if (
      !['files:list', 'files:read', 'projectTools:gitStatus', 'projectTools:gitDiff'].includes(method) ||
      Object.keys(o).some(k => !['projectId', 'sessionId', 'copyId'].includes(k))
    )
      throw new Error('MOBILE_BAD_ARGUMENT')
    const projectId = asString(o.projectId)
    const sessionId = o.sessionId === undefined ? null : asString(o.sessionId)
    const copyId = o.copyId === undefined ? null : asString(o.copyId)
    if (copyId && !sessionId) throw new Error('MOBILE_BAD_ARGUMENT')
    const ref = copyId ? { sessionId: sessionId! } : { projectId }
    const clean = PHONE_TOOLS[method].args([ref, args[2]])
    // 只允许当前根目录内的路径。桌面端的 ::N/ 前缀会切到别的文件夹。
    if (method.startsWith('files:') && String(clean[1]).startsWith('::')) throw new Error('MOBILE_BAD_ARGUMENT')
    const owner = 'mobile:' + peer.phone
    const check = () => {
      try {
        const project = host.resolve({ projectId })
        const session = sessionId ? host.resolve({ sessionId }) : null
        if (project.projectId === projectId && (!session || session.projectId === projectId))
          return { project: project.path, session: session?.path }
      } catch {
        // 项目或会话已删除。
      }
      throw new Error('MOBILE_WORKSPACE_GONE')
    }
    const before = check()
    const verify = () => {
      const now = check()
      if (before.project !== now.project || before.session !== now.session) throw new Error('MOBILE_WORKSPACE_GONE')
    }
    const choices = await host.choices(projectId)
    const project = choices.find(c => c.projectId === projectId && !c.copyId && c.path === before.project)
    let copy = choices.find(
      c => c.projectId === projectId && c.copyId && !c.error && c.path === before.session && c.path !== before.project,
    )
    // git worktree list 也会返回磁盘上已删除、尚未 prune 的登记。副本根必须还有 .git 文件。
    if (copy && (await this.d.call('files:kind', [{ sessionId }, '.git'], owner)) !== 'file') copy = undefined
    const selected = copyId ? copy : project
    if (!selected || selected.copyId !== copyId) throw new Error('MOBILE_WORKSPACE_GONE')
    verify()
    const result = await this.d.call(method, clean, owner)
    verify()
    return {
      workspace: {
        path: selected.path,
        branch: selected.branch,
        copyId: copy?.copyId ?? null,
        machine: host.machine(projectId),
      },
      result: this.toolResult(method, result),
    }
  }

  /** 工具的结果放进一帧：Git 改动比成 diff、大文件截断、大图缩小、产物只留最近的 */
  private toolResult(method: string, result: unknown): unknown {
    if (method === 'projectTools:gitDiff') {
      const r = result as GitDiff
      return {
        path: r.path,
        binary: r.binary,
        tooLarge: r.tooLarge,
        ...phoneDiff(r.original, r.modified),
        // 图片对比（§15.17）：两端缩小后带上；image 是「超过图片上限」的提示
        ...(r.images
          ? {
              images: {
                original: this.phoneDiffImage(r.images.original),
                modified: this.phoneDiffImage(r.images.modified),
              },
            }
          : {}),
        ...(r.image ? { image: true } : {}),
      }
    }
    if (method === 'files:read') return this.phoneFile(result as FileDocument)
    if (method === 'engine:artifacts') {
      const r = result as ArtifactResponse
      return {
        ...r,
        turns: r.turns.slice(0, MAX_ARTIFACTS),
        delivered: r.delivered.slice(0, MAX_ARTIFACTS),
        truncated: r.truncated || r.turns.length > MAX_ARTIFACTS || r.delivered.length > MAX_ARTIFACTS,
      }
    }
    if (method === 'engine:artifactChange' && result) {
      const item = result as Extract<Item, { kind: 'file_change' }>
      const each = Math.floor(PHONE_DIFF_LIMIT / Math.max(1, item.changes.length))
      return { ...item, changes: item.changes.map(c => ({ ...c, diff: cutText(c.diff, each) })) }
    }
    return result
  }

  /** 手机打开的文件：长文本截断（标 cut），大图缩小，缩不了就说太大 */
  private phoneFile(doc: FileDocument): FileDocument | (FileDocument & { cut: true }) {
    if (doc.kind === 'text' && doc.content.length > PHONE_TEXT_LIMIT)
      return { ...doc, content: cutText(doc.content, PHONE_TEXT_LIMIT), readonly: true, cut: true }
    if (doc.kind === 'pdf') return { kind: 'unsupported', path: doc.path, reason: 'PDF 请到电脑上看', bytes: doc.bytes }
    // Office 文件（docs/ui/feature-gaps-batch2.md §2）：和 PDF 一样，手机协议不加新种类
    if (doc.kind === 'office')
      return { kind: 'unsupported', path: doc.path, reason: 'Office 文件请到电脑上看', bytes: doc.bytes }
    if (doc.kind !== 'image') return doc
    const dataUrl = this.fitDataUrl(doc.dataUrl, doc.bytes, IMAGE_INLINE)
    return dataUrl
      ? { ...doc, dataUrl }
      : { kind: 'unsupported', path: doc.path, reason: '图片太大，请到电脑上看', bytes: doc.bytes }
  }

  /** 一张 data URL 的图放进 limit 个字符：放得下原样，放不下逐级缩小，缩不了返回 null */
  private fitDataUrl(dataUrl: string, bytes: number, limit: number): string | null {
    if (dataUrl.length <= limit) return dataUrl
    const m = /^data:([^;,]+);base64,(.*)$/s.exec(dataUrl)
    const image: ImageAttachment | null = m && {
      id: 'file',
      name: 'image',
      mediaType: m[1] as ImageAttachment['mediaType'],
      bytes,
      width: 0,
      height: 0,
      dataBase64: m[2],
    }
    for (const edge of image ? SHRINK_EDGES : []) {
      const small = this.d.shrinkImage?.(image!, edge)
      if (!small) break
      if (small.dataBase64.length <= limit) return `data:${small.mediaType};base64,${small.dataBase64}`
    }
    return null
  }

  /**
   * 回复里 Markdown 图片指向的本地文件（docs/mobile-app.md §15.17）：地址按会话的工作目录换成项目里的路径
   * （image-path.ts，项目外的不给），经 files:read 读出来，放不进一帧就缩小
   */
  private async fileImage(peer: Peer, args: unknown[]): Promise<ImageAttachment> {
    const ref = { sessionId: asString(args[0]) }
    const owner = 'mobile:' + peer.phone
    // 读失败和「文件不存在」分开（§16.3）：找不到才是 NOT_FOUND，其余（会话所在的机器离线、SSH 断了）是 OFFLINE
    const failed = (e: unknown): never => {
      throw new Error(fileMissing(e) ? 'MOBILE_NOT_FOUND' : 'MOBILE_OFFLINE')
    }
    const target = (await this.d.call('files:target', [ref], owner).catch(failed)) as WorkspaceTarget | null
    const path = target && phoneImagePath(asString(args[1], 4096), target)
    if (!path) throw new Error('MOBILE_NOT_FOUND')
    const doc = (await this.d.call('files:read', [ref, path], owner).catch(failed)) as FileDocument | null
    const name = path.split('/').pop() ?? 'image'
    // SVG：files:read 当文本给；原样带上，手机用 flutter_svg 画（不执行脚本、不加载外部资源）
    if (doc?.kind === 'text' && /\.svg$/i.test(path) && /<svg[\s>]/i.test(doc.content)) {
      const data = Buffer.from(doc.content, 'utf8').toString('base64')
      if (data.length > IMAGE_INLINE) throw new Error('MOBILE_TOO_LARGE')
      return {
        id: 'file',
        name,
        mediaType: 'image/svg+xml' as ImageAttachment['mediaType'],
        bytes: doc.bytes,
        width: 0,
        height: 0,
        dataBase64: data,
      }
    }
    if (doc?.kind !== 'image') throw new Error('MOBILE_NOT_FOUND')
    const dataUrl = this.fitDataUrl(doc.dataUrl, doc.bytes, IMAGE_INLINE)
    const m = dataUrl && /^data:([^;,]+);base64,(.*)$/s.exec(dataUrl)
    if (!m) throw new Error('MOBILE_TOO_LARGE')
    return {
      id: 'file',
      name,
      mediaType: m[1] as ImageAttachment['mediaType'],
      bytes: doc.bytes,
      width: 0,
      height: 0,
      dataBase64: m[2],
    }
  }

  /** Git 图片对比的一端：两张一起放进一帧，每张最多半帧，缩不下写 tooLarge */
  private phoneDiffImage(side: GitDiffImageSide): GitDiffImageSide | { unavailable: 'tooLarge' } {
    if (!side || !('dataUrl' in side)) return side
    const dataUrl = this.fitDataUrl(side.dataUrl, side.bytes, IMAGE_INLINE / 2)
    return dataUrl ? { dataUrl, bytes: side.bytes } : { unavailable: 'tooLarge' }
  }

  /** 加项目：列这台电脑上的目录、把选的目录加成项目（只在这台电脑上，不经 SSH 机器） */
  private async project(access: MobileAccess, method: string, args: unknown[]): Promise<unknown> {
    if (access !== 'act') throw new Error('MOBILE_FORBIDDEN')
    const local = this.d.local
    if (method === 'directories') {
      if (!local?.directories) throw new Error('MOBILE_UNSUPPORTED')
      return local.directories(args[0] ? asString(args[0], 4096) : null)
    }
    if (!local?.addProject) throw new Error('MOBILE_UNSUPPORTED')
    return local.addProject(asString(args[0], 4096))
  }

  /** PR：只给这个会话自己的 PR；让 AI 修的文字电脑拼好，按手机发消息的路径发 */
  private async pr(peer: Peer, access: MobileAccess, method: string, args: unknown[]): Promise<unknown> {
    if (PR_ACCESS[method] === 'act' && access !== 'act') throw new Error('MOBILE_FORBIDDEN')
    const p = this.d.local?.prs?.()
    if (!p) throw new Error('MOBILE_UNSUPPORTED')
    const sessionId = asString(args[0])
    const list = (): SessionPr[] => {
      const prs = phonePrs(p.state().prs[sessionId])
      ;(peer.prSent ??= new Map()).set(sessionId, JSON.stringify(prs))
      return prs
    }
    const find = (): SessionPr => {
      const url = asString(args[1], 2000)
      const pr = p.state().prs[sessionId]?.find(x => x.url === url)
      if (!pr) throw new Error('MOBILE_NOT_FOUND')
      return pr
    }
    switch (method) {
      case 'prs':
        return list()
      case 'prRefresh': {
        const now = this.now()
        if (now - (this.prRefreshed.get(sessionId) ?? -Infinity) >= PR_REFRESH_GAP) {
          this.prRefreshed.set(sessionId, now)
          await p.refresh(sessionId)
        }
        return list()
      }
      case 'prMergeOptions':
        return p.mergeOptions(find().url)
      case 'prFix': {
        const pr = find()
        const kind = args[2]
        if (kind !== 'checks' && kind !== 'conflict') throw new Error('MOBILE_BAD_ARGUMENT')
        const text = kind === 'checks' ? prChecksRequest(pr) : prConflictRequest(pr)
        await this.d.call('engine:send', [sessionId, { text, clientMessageId: randomUUID() }], 'mobile:' + peer.phone)
        return null
      }
      default: {
        const pr = find()
        const how = args[2]
        if (how !== 'merge' && how !== 'squash' && how !== 'rebase') throw new Error('MOBILE_BAD_ARGUMENT')
        await p.merge(sessionId, pr.url, how, args[3] === true)
        return list()
      }
    }
  }

  /** 充值：转给电脑的账号模块（它核对金额、套餐、支付方式和登录状态） */
  /** 云端生图：线路只能是电脑上现在能生图的，线路名用电脑的；手机不带参考图，质量固定中档 */
  private async images(access: MobileAccess, method: string, args: unknown[]): Promise<unknown> {
    const im = this.d.local?.images
    if (!im) throw new Error('MOBILE_UNSUPPORTED')
    const found = await im.routes()
    if (method === 'imageRoutes') return found
    if (access !== 'act') throw new Error('MOBILE_FORBIDDEN')
    const o = args[1] && typeof args[1] === 'object' ? (args[1] as Record<string, unknown>) : {}
    const route = found.routes?.find(r => r.id === o.groupId)
    if (!route) throw new Error('MOBILE_BAD_ARGUMENT')
    return im.generate({
      sessionId: asString(args[0]),
      groupId: route.id,
      groupName: route.name,
      prompt: o.prompt,
      size: o.size,
      n: o.n,
      quality: 'medium',
      references: [],
    })
  }

  private async checkout(access: MobileAccess, method: string, args: unknown[]): Promise<unknown> {
    if (CHECKOUT_ACCESS[method] === 'act' && access !== 'act') throw new Error('MOBILE_FORBIDDEN')
    const c = this.d.local?.checkout
    if (!c) throw new Error('MOBILE_UNSUPPORTED')
    try {
      switch (method) {
        case 'store':
          return phoneStore(await c.store())
        case 'checkoutCreate':
          return phoneOrder(await c.create(args[0]))
        case 'checkoutGet':
          return phoneOrder(await c.get(args[0]))
        case 'checkoutVerify':
          return phoneOrder(await c.verify(args[0]))
        case 'checkoutCancel':
          return phoneOrder(await c.cancel(args[0]))
        case 'checkoutPending':
          return (await c.pending()).map(phoneOrder)
        default:
          await c.panelVerify()
          return null
      }
    } catch (e) {
      throw checkoutErrorCode(e)
    }
  }

  /** 审查结果：看一个会话的；手机上标忽略 / 恢复，发去修（文字电脑拼，按手机发消息的路径发） */
  private async reviews(peer: Peer, access: MobileAccess, method: string, args: unknown[]): Promise<unknown> {
    if (REVIEW_ACCESS[method] === 'act' && access !== 'act') throw new Error('MOBILE_FORBIDDEN')
    const r = this.d.local?.reviews?.()
    if (!r) throw new Error('MOBILE_UNSUPPORTED')
    const sessionId = asString(args[0])
    if (method === 'reviews') return phoneReviews(r.session(sessionId))
    const turnKey = asString(args[1])
    if (method === 'reviewItem') {
      const status = args[3]
      if (status !== 'ignored' && status !== 'open') throw new Error('MOBILE_BAD_ARGUMENT')
      if (!r.setStatus(sessionId, turnKey, asString(args[2]), status)) throw new Error('MOBILE_NOT_FOUND')
      return null
    }
    // reviewFix(sessionId, turnKey, ids)：ids 为 null 是「全部修复」（没处理的那些）
    const review = r.session(sessionId)[turnKey]
    if (!review) throw new Error('MOBILE_NOT_FOUND')
    const ids = Array.isArray(args[2]) ? new Set(args[2].filter((x): x is string => typeof x === 'string')) : null
    const chosen = review.items.filter(i => (ids ? ids.has(i.id) : i.status === 'open') && i.status !== 'ignored')
    if (!chosen.length) throw new Error('MOBILE_NOT_FOUND')
    const text = reviewFixRequest(chosen)
    await this.d.call('engine:send', [sessionId, { text, clientMessageId: randomUUID() }], 'mobile:' + peer.phone)
    r.markSent(
      sessionId,
      turnKey,
      chosen.map(i => i.id),
      text,
    )
    return null
  }

  /** 频道只读：本机频道的列表、时间线、图片 */
  private async channels(peer: Peer, access: MobileAccess, method: string, args: unknown[]): Promise<unknown> {
    if (method === 'channelUnwatch') {
      if (peer.openChannel === args[0]) peer.openChannel = null
      return null
    }
    const c = this.d.local?.channels?.()
    if (!c) throw new Error('MOBILE_UNSUPPORTED')
    // 团队（§16.2）：收件箱借电脑的登录读；改收件箱、同意派活要「可以操作」
    if (method === 'teamInbox') {
      const st = c.state()
      return { supported: st.inboxSupported === true, items: (st.inbox ?? []).slice(0, 200).map(phoneInboxItem) }
    }
    if (method === 'teamInboxPatch' || method === 'teamApprove') {
      if (access !== 'act') throw new Error('MOBILE_FORBIDDEN')
      if (method === 'teamApprove') {
        if (!c.approveTask) throw new Error('MOBILE_UNSUPPORTED')
        if (typeof args[1] !== 'boolean') throw new Error('MOBILE_BAD_ARGUMENT')
        await c.approveTask(asString(args[0]), args[1])
        return null
      }
      if (!c.patchInbox) throw new Error('MOBILE_UNSUPPORTED')
      await c.patchInbox(asString(args[0]), asString(args[1], 200), inboxPatch(args[2]))
      return null
    }
    const state = c.state()
    // 本机频道和团队频道（团队频道的附件在云端，看图时桌面端取来转给手机）。团队频道的「我的协作」（docs/ui/channels-unify.md §7.2）
    // 和团队频道同名，手机上不单独列；团队频道不在了它就是普通的只有我的频道，照常列
    const all = state.channels.filter(ch => ch.scope === 'local' || ch.scope === 'team')
    const visible = all.filter(ch => !(ch.sideOf && all.some(x => x.id === ch.sideOf && x.scope === 'team')))
    if (method === 'channels') {
      const channels = await Promise.all(
        visible.map(async ch => {
          // 团队频道第一次要向云端取一页；取不到（离线）就不写最后一条
          const page = await (async () => c.page(ch.id))().catch(() => ({ messages: [] as ChannelMessage[] }))
          const last = page.messages.findLast(m => lastPreview(m) !== null)
          return {
            id: ch.id,
            name: ch.name,
            topic: cut(ch.topic, 200),
            unread: ch.unread,
            mentioned: ch.mentioned === true,
            archived: !!ch.archivedAt,
            lastAt: ch.lastAt ?? ch.createdAt,
            memberIds: ch.memberIds,
            scope: ch.scope,
            teamId: ch.teamId ?? null,
            last: last && last.kind !== 'event' ? { authorId: last.authorId, text: lastPreview(last) } : null,
          }
        }),
      )
      return {
        selfId: state.self.id,
        channels,
        members: state.members.map(phoneMember),
        teams: (state.teams ?? []).map(t => ({ id: t.id, name: cut(t.name, 100) })),
      }
    }
    if (method === 'channelNeeds') {
      // 「需要你」（通知用）：只给本机频道的
      const local = new Set(visible.filter(ch => ch.scope === 'local').map(ch => ch.id))
      return {
        needs: (state.needs ?? [])
          .filter(n => local.has(n.channelId))
          .slice(0, 100)
          .map(phoneNeed),
      }
    }
    const id = asString(args[0])
    if (!visible.some(ch => ch.id === id)) throw new Error('MOBILE_NOT_FOUND')
    if (CHANNEL_ACT.has(method)) {
      if (access !== 'act') throw new Error('MOBILE_FORBIDDEN')
      // 只在本机频道、没归档的里操作；团队频道仍只能看和同意派活
      const ch = visible.find(x => x.id === id)!
      if (ch.scope !== 'local' || ch.archivedAt) throw new Error('MOBILE_FORBIDDEN')
      if (method === 'channelPost') {
        if (!c.post) throw new Error('MOBILE_UNSUPPORTED')
        await c.post(id, phonePost(args[1]))
        return null
      }
      if (method === 'channelFlow') {
        if (!c.flowAction) throw new Error('MOBILE_UNSUPPORTED')
        await c.flowAction(id, phoneFlowAction(args[1]))
        return null
      }
      const taskId = asString(args[1])
      const action = args[2]
      if (typeof action !== 'string' || !PHONE_TASK_ACTIONS.has(action)) throw new Error('MOBILE_BAD_ARGUMENT')
      if (!c.taskAction || !c.taskChannel) throw new Error('MOBILE_UNSUPPORTED')
      if (c.taskChannel(taskId) !== id) throw new Error('MOBILE_NOT_FOUND')
      await c.taskAction(taskId, action as ChannelTaskAction)
      return null
    }
    if (method === 'channelMessages') {
      const before = typeof args[1] === 'number' ? args[1] : null
      const beforeId = typeof args[2] === 'string' ? args[2] : null
      const page = await c.page(id, before, beforeId)
      peer.openChannel = id
      // 这个频道里的「我」（团队频道是我在这个团队的成员 id，同电脑 selfIdIn）
      const ch = visible.find(x => x.id === id)
      const selfId =
        state.members.find(m => m.kind === 'human' && m.you && !!ch?.memberIds.includes(m.id))?.id ?? state.self.id
      return {
        messages: page.messages.map(m => phoneChannelMessage(m, selfId)).filter(m => m !== null),
        more: page.more,
        selfId,
      }
    }
    // channelImage(channelId, messageId, index)：一张图，放不进一帧就缩小
    const index = args[2]
    if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index > 50)
      throw new Error('MOBILE_BAD_ARGUMENT')
    const image = (await c.attachments(id, asString(args[1]))).images[index]
    if (!image?.dataBase64) throw new Error('MOBILE_NOT_FOUND')
    if (image.dataBase64.length <= IMAGE_INLINE) return image
    for (const edge of SHRINK_EDGES) {
      const small = this.d.shrinkImage?.(image, edge)
      if (!small) break
      if (small.dataBase64.length <= IMAGE_INLINE) return small
    }
    throw new Error('MOBILE_TOO_LARGE')
  }

  /** 把变了的 PR 推给开着那个会话的手机 */
  private pushPrs(): void {
    const state = this.prState
    this.prState = null
    if (!state) return
    for (const peer of this.peers.values())
      for (const id of peer.watching) {
        const prs = phonePrs(state.prs[id])
        const json = JSON.stringify(prs)
        const sent = (peer.prSent ??= new Map())
        if (sent.get(id) === json) continue
        sent.set(id, json)
        peer.rpc.event('sessionStatus:changed', { kind: 'prs', sessionId: id, prs })
      }
  }

  /** 反馈：按权限放行，交给电脑的反馈模块；大的日志截短、大图缩小，回复放得进一帧 */
  private async feedback(access: MobileAccess, method: string, args: unknown[]): Promise<unknown> {
    if (FEEDBACK_ACCESS[method] === 'act' && access !== 'act') throw new Error('MOBILE_FORBIDDEN')
    const f = this.d.local?.feedback?.()
    if (!f) throw new Error('MOBILE_UNSUPPORTED')
    switch (method) {
      case 'feedback:state':
        return f.state()
      case 'feedback:list':
        return f.list(args[0] ?? null)
      case 'feedback:get':
        return f.get(args[0])
      case 'feedback:markAllRead':
        return f.markAllRead()
      case 'feedback:create':
        return f.create(args[0])
      case 'feedback:reply':
        return f.reply(args[0], args[1])
      case 'feedback:close':
        return f.close(args[0])
      case 'feedback:preview': {
        const p = await f.preview(args[0] ?? null)
        if (!p.logs || p.logs.text.length <= PHONE_TEXT_LIMIT) return p
        // 手机只是预览：留最后一段（最近的日志），提交时电脑重新取完整的
        return { ...p, logs: { ...p.logs, text: p.logs.text.slice(-PHONE_TEXT_LIMIT), cut: true } }
      }
      default: {
        const a = await f.attachment(args[0], args[1])
        if (a.kind === 'log')
          return a.text.length <= PHONE_TEXT_LIMIT
            ? a
            : { kind: 'log', text: a.text.slice(-PHONE_TEXT_LIMIT), cut: true }
        if (a.data.length <= IMAGE_INLINE) return a
        const image: ImageAttachment = {
          id: 'feedback',
          name: 'image',
          mediaType: a.mediaType as ImageAttachment['mediaType'],
          bytes: 0,
          width: 0,
          height: 0,
          dataBase64: a.data,
        }
        for (const edge of SHRINK_EDGES) {
          const small = this.d.shrinkImage?.(image, edge)
          if (!small) break
          if (small.dataBase64.length <= IMAGE_INLINE)
            return { kind: 'image', mediaType: small.mediaType, data: small.dataBase64 }
        }
        throw new Error('MOBILE_TOO_LARGE')
      }
    }
  }

  /** 搜索本机会话的对话内容（标题在手机上自己筛）；同一部手机新的搜索会取消上一次 */
  private async search(peer: Peer, args: unknown[]): Promise<PhoneSearch> {
    const local = this.d.local
    if (!local) throw new Error('MOBILE_UNSUPPORTED')
    const text = typeof args[0] === 'string' ? args[0].trim().slice(0, 200) : ''
    const projectId = typeof args[1] === 'string' && args[1] ? asString(args[1]) : null
    peer.search?.abort()
    peer.search = undefined
    if (!text) return { results: [], truncated: false }
    const controller = new AbortController()
    peer.search = controller
    try {
      const r = await local.search(text, projectId, controller.signal)
      return {
        results: r.results.slice(0, MAX_SEARCH),
        truncated: r.truncated || r.results.length > MAX_SEARCH,
        ...(r.partial ? { partial: true } : {}),
      }
    } finally {
      if (peer.search === controller) peer.search = undefined
    }
  }

  /**
   * 一条消息里的一张图（用户发的图、工具结果里的图）：会话尾部和推送事件里图片都被去掉了，点开时再取。
   * 放得下一帧就整张发，放不下就缩小成 JPEG；缩小不了报 MOBILE_TOO_LARGE。
   */
  private async image(peer: Peer, args: unknown[]): Promise<ImageAttachment> {
    const sessionId = asString(args[0]),
      itemId = asString(args[1]),
      index = args[2]
    if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index > 100)
      throw new Error('MOBILE_BAD_ARGUMENT')
    // 只取这一张（远端会话不用把整份快照经 SSH 传过来）
    const image = (await this.d.call(
      'engine:image',
      [sessionId, itemId, index],
      'mobile:' + peer.phone,
    )) as ImageAttachment | null
    return this.fitImage(image)
  }

  /** 排队中消息的一张图（§16.3）：宿主快照里的队列带着原图（手机拿到的那份被 slimForPhone 清空了） */
  private async queueImage(peer: Peer, args: unknown[]): Promise<ImageAttachment> {
    const sessionId = asString(args[0]),
      queueId = asString(args[1]),
      index = args[2]
    if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index > 100)
      throw new Error('MOBILE_BAD_ARGUMENT')
    const snapshot = (await this.d.call('engine:openSession', [sessionId], 'mobile:' + peer.phone)) as {
      queue?: QueuedMessage[]
    } | null
    return this.fitImage(snapshot?.queue?.find(q => q.id === queueId)?.attachments?.[index])
  }

  /** 一张图放得进一帧就原样给，不然一档档缩小；没有数据是 NOT_FOUND，缩不下是 TOO_LARGE */
  private fitImage(image: ImageAttachment | null | undefined): ImageAttachment {
    if (!image?.dataBase64) throw new Error('MOBILE_NOT_FOUND')
    if (image.dataBase64.length <= IMAGE_INLINE) return image
    for (const edge of SHRINK_EDGES) {
      const small = this.d.shrinkImage?.(image, edge)
      if (!small) break
      if (small.dataBase64.length <= IMAGE_INLINE) return small
    }
    throw new Error('MOBILE_TOO_LARGE')
  }

  // -------------------------------------------------------------------------
  // 事件、断开
  // -------------------------------------------------------------------------

  /** EventBus 的 tap：窗口收到什么，这里就看到什么 */
  hostEvent(channel: string, args: unknown[]): void {
    if (channel === 'engine:event' && (args[0] as HostEvent | undefined)?.kind === 'sessions')
      this.remind((args[0] as Extract<HostEvent, { kind: 'sessions' }>).sessions)
    if (!this.peers.size) return
    // 反馈有新回复、已读变了：只告诉未读数，手机上开着反馈页时自己重取（旧手机认不得 kind: 'feedback'，会忽略）
    if (channel === 'feedback:changed') {
      const unread = (args[0] as { state?: { unreadCount?: unknown } } | undefined)?.state?.unreadCount
      const data = { kind: 'feedback', unread: typeof unread === 'number' ? unread : 0 }
      for (const peer of this.peers.values()) peer.rpc.event('feedback:changed', data)
      return
    }
    // 任务、Git 状态变了（电脑上已经合并过）：手机上开着的工具页重新取。
    // 手机只看事件内容不看通道名，旧版手机认不得 kind: 'tools'，会直接忽略
    if (channel === 'projectTools:changed') {
      // 只是服务多了几行输出：手机工具页不显示实时输出，不用重取
      if ((args[0] as { kind?: unknown } | undefined)?.kind === 'output') return
      for (const peer of this.peers.values()) peer.rpc.event('projectTools:changed', { kind: 'tools' })
      return
    }
    // 审查结果变了（docs/mobile-app.md §15.5）：推给开着那个会话的手机；旧版手机认不得 kind: 'reviews'，会忽略
    if (channel === 'reviews:changed') {
      const v = args[0] as { sessionId?: unknown; turns?: SessionReviews } | undefined
      if (typeof v?.sessionId !== 'string' || !v.turns) return
      const turns = phoneReviews(v.turns)
      for (const peer of this.peers.values())
        if (peer.watching.includes(v.sessionId))
          peer.rpc.event('reviews:changed', { kind: 'reviews', sessionId: v.sessionId, turns })
      return
    }
    // 频道（docs/mobile-app.md §15.6）：新消息只推给开着那个频道的手机；列表变了合并节流后告诉所有手机重取
    if (channel === 'channels:message') {
      const v = args[0] as { channelId?: unknown; message?: ChannelMessage } | undefined
      const message = v?.message ? phoneChannelMessage(v.message) : null
      if (!message) return
      for (const peer of this.peers.values())
        if (peer.openChannel === v?.channelId)
          peer.rpc.event('channels:message', { kind: 'channelMessage', channelId: v?.channelId, message })
      return
    }
    if (channel === 'channels:changed') {
      this.channelsTimer ??= setTimeout(() => {
        this.channelsTimer = null
        for (const peer of this.peers.values()) peer.rpc.event('channels:changed', { kind: 'channels' })
      }, PR_EVENT_THROTTLE)
      return
    }
    // 对话的 PR 变了（docs/mobile-app.md §15.4）：只推手机开着的会话、变了的；旧版手机认不得 kind: 'prs'，会忽略
    if (channel === 'sessionStatus:changed') {
      this.prState = args[0] as SessionStatusState
      this.prTimer ??= setTimeout(() => {
        this.prTimer = null
        this.pushPrs()
      }, PR_EVENT_THROTTLE)
      return
    }
    if (channel !== 'engine:event') return
    const event = args[0] as HostEvent
    if (event.kind === 'session') {
      let slim: SessionEvent | null = null
      for (const peer of this.peers.values())
        if (peer.watching.includes(event.sessionId)) this.sessionEvent(peer, (slim ??= slimForPhone(event)))
    } else if (event.kind === 'sessions') {
      this.latestSessions = event.sessions
      this.sessionsTimer ??= setTimeout(() => {
        this.sessionsTimer = null
        const sessions = this.latestSessions
        this.latestSessions = null
        if (!sessions) return
        const data = slimForPhone({ kind: 'sessions', sessions: phoneSessions(sessions) })
        for (const peer of this.peers.values()) peer.rpc.event('engine:event', data)
      }, SESSIONS_THROTTLE)
    } else if (event.kind === 'projects') {
      for (const peer of this.peers.values()) peer.rpc.event('engine:event', event)
    }
  }

  /**
   * 会话事件：流式增量攒一会儿，打包成一帧发；别的事件（审批、状态、条目完成）到了先发攒着的，再立刻发它，顺序不变。
   * 不合并增量的内容：手机按 seq 一条条应用（apps/mobile/src/data/session.ts）
   */
  private sessionEvent(peer: Peer, event: SessionEvent): void {
    if (!peer.batch) {
      peer.rpc.event('engine:event', event)
      return
    }
    if (event.event.type !== 'item_delta') {
      // 先发攒着的，再单独发这一条：它可能很大（条目完成带整段输出），不和增量挤一帧
      this.flush(peer)
      peer.rpc.event('engine:event', event)
      return
    }
    ;(peer.pending ??= []).push(event)
    peer.pendingChars = (peer.pendingChars ?? 0) + event.event.delta.length
    if (peer.pendingChars >= DELTA_BATCH_CHARS) this.flush(peer)
    else peer.flushTimer ??= setTimeout(() => this.flush(peer), DELTA_BATCH)
  }

  private flush(peer: Peer): void {
    if (peer.flushTimer) clearTimeout(peer.flushTimer)
    peer.flushTimer = undefined
    const events = peer.pending ?? []
    peer.pending = undefined
    peer.pendingChars = 0
    if (events.length === 1) peer.rpc.event('engine:event', events[0])
    else if (events.length) peer.rpc.event('engine:event', { kind: 'batch', events })
  }

  /** 会话列表变了：有新的「等你处理 / 完成 / 出错」时，推给不在线或页面在后台的手机 */
  private remind(sessions: SessionSummary[]): void {
    if (!this.d.cloud?.push) return
    const changes = pushChanges(this.pushPrev, sessions)
    this.pushPrev = sessions
    for (const device of this.d.store.devices) {
      if (device.lanOnly) continue
      const peer = this.peers.get(device.id)
      if (!peer || peer.away || this.now() - (peer.heardAt ?? 0) > SILENT_AFTER) this.pushes.add(device.id, changes)
    }
  }

  /** 中转说这部手机断开了 */
  phoneLeft(phone: string, socket?: LanConnection): void {
    if (socket) {
      const candidate = this.candidates.get(socket)
      if (candidate) this.drop(phone, candidate)
    }
    if (this.peers.get(phone)?.lan === socket) this.drop(phone)
  }

  viaLan(id: string): boolean {
    return !!this.peers.get(id)?.lan
  }

  dropRelay(): void {
    for (const [id, peer] of this.peers) if (!peer.lan) this.drop(id)
    if (!this.pairing?.lan) this.cancelPairing()
  }

  refreshLan(): void {
    const endpoint = this.d.lanEndpoint?.() ?? null
    for (const [id, peer] of this.peers) {
      if (peer.lan) {
        if (!endpoint || (!this.d.store.device(id)?.lanOnly && !this.d.allowLan?.(id))) this.drop(id)
      }
    }
    if (!endpoint && this.pairing?.lan) this.cancelPairing()
  }

  /** 到中转的连接断了：所有加密会话作废，手机重连后重新握手 */
  dropAll(): void {
    for (const phone of [...this.peers.keys()]) this.drop(phone)
    if (this.pairing?.status === 'confirm') this.pairing = null
  }

  /** 电脑上移除了这部手机：告诉它（手机显示「已被电脑移除」、不再自动重连），再断开 */
  revoke(phone: string, lanOnly = false): void {
    const peer = this.peers.get(phone)
    if (lanOnly && peer?.lan) {
      // 只通过现有加密通道通知。等最后一帧写入后再正常关闭 WebSocket。
      void peer.channel.send({ event: 'pairingRevoked', data: phone }).then(
        () => this.drop(phone, peer, true),
        () => this.drop(phone, peer),
      )
      return
    }
    if (!lanOnly) this.reject(phone)
    this.drop(phone)
  }

  /** 断开这部手机的加密会话（手机可以重新握手） */
  drop(phone: string, only?: Peer, flush = false): void {
    if (only?.lan && this.candidates.get(only.lan) === only) {
      this.candidates.delete(only.lan)
      only.lan.close()
      only.rpc.close()
      return
    }
    const peer = this.peers.get(phone)
    if (!peer || (only && peer !== only)) return
    this.peers.delete(phone)
    peer.lan?.close(flush)
    if (peer.flushTimer) clearTimeout(peer.flushTimer)
    peer.search?.abort()
    peer.channel.fail(new Error('MOBILE_DISCONNECTED'))
    peer.rpc.close()
    this.d.changed()
  }

  close(): void {
    if (this.sessionsTimer) clearTimeout(this.sessionsTimer)
    this.sessionsTimer = null
    if (this.prTimer) clearTimeout(this.prTimer)
    this.prTimer = null
    if (this.channelsTimer) clearTimeout(this.channelsTimer)
    this.channelsTimer = null
    this.pushes.close()
    for (const c of this.candidates.values()) this.drop(c.phone, c)
    this.dropAll()
    this.pairing = null
  }
}
