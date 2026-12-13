// PR 检查没过时自动让 AI 修（docs/ui/feature-gaps-batch2.md §4）。每轮 PR 查询后（service.ts 交来这一轮看到的 PR）判断：
// 对话自己建的 PR（建 PR 那一步输出里记下的链接）还开着，检查从「进行中 / 通过」变成「没过」，
// 就给这个对话发「让 AI 修检查」（prChecksRequest，和手动点的同一段话）。防止来回烧额度：
// - 同一个「PR + head 提交」只自动发一次；用户已经手动点过同一个提交的不发；
// - 同一个 PR 最多自动 3 轮，再没过就停下（记成 stopped，界面按通知设置提醒一次）；
// - 对话已归档、文件夹没了、只读（副本删了）不发；对话在跑时照常发，引擎宿主把它排进队列（和用户在跑时发消息一样）。
// 记录存在 userData/session-status/autofix.json。planAutofix 等是纯函数；AutofixRunner 不碰 Electron，发送从外面注入。
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { describeError, logger } from '@pixelsky/engine'
import {
  prChecksRequest,
  prChecksRequestUrl,
  type PrAutofixPatch,
  type PrAutofixView,
  type SessionPr,
} from '../../shared/types/session-status'
import { parsePrUrl } from './github'

const log = logger('session-status')

/** 同一个 PR 最多自动修几轮 */
export const AUTOFIX_MAX_ROUNDS = 3
/** 这么久没再看到的 PR 记录清掉 */
export const AUTOFIX_KEEP_MS = 30 * 24 * 60 * 60_000
/** 自动发出的消息 id 最多记这么多（对话里的「自动」标签用） */
export const AUTOFIX_MESSAGES_KEEP = 200
/** 每个 PR 最多记几个手动修过的提交 */
const MANUAL_KEEP = 10
/** 看到的状态没变时，「最近看到」隔这么久才更新一次，免得每轮都写文件 */
const TOUCH_MS = 24 * 60 * 60_000

export interface PrAutofixRecord {
  /** PR 地址（原样） */
  url: string
  /** 上一轮看到的 head 提交和检查汇总：判断「变成没过」用 */
  seen?: { head: string; ci: SessionPr['ci'] }
  /** 自动发过「修检查」的 head 提交：同一个提交只发一次，个数就是轮数 */
  sent: string[]
  /** 用户自己点过「让 AI 修检查」时的 head 提交 */
  manual: string[]
  /** 这个 PR 不自动修 */
  off?: true
  /** 到了轮数上限，已经通知过 */
  stopped?: true
  /** 最近一次看到（或改过）的时间 */
  at: number
}

export interface AutofixData {
  /** 设置 › 项目「PR 检查没过时自动让 AI 修」，默认关 */
  enabled: boolean
  /** 按 PR 地址（小写）记 */
  prs: Record<string, PrAutofixRecord>
  /** 自动发出的消息 id（旧的在前） */
  messages: string[]
}

export const EMPTY_AUTOFIX: AutofixData = { enabled: false, prs: {}, messages: [] }

/** 这一轮查到的：某个对话的一个 PR（service.ts 给） */
export interface AutofixSighting {
  sessionId: string
  pr: SessionPr
  /** PR 链接是这个对话建 PR 时记下的；只按所在分支找到的（false）可能是别人的、来自 fork 的，不自动修 */
  linked: boolean
  /** 对话最近更新时间：几个对话都记下了这个 PR 时发给最近的那个 */
  updatedAt: number
  /** 发不了：已归档、文件夹没了、只读（副本删了） */
  blocked: boolean
}

export type AutofixAction =
  | { kind: 'send'; sessionId: string; pr: SessionPr; head: string; messageId: string }
  | { kind: 'stop'; sessionId: string; pr: SessionPr; rounds: number }

const key = (url: string): string => url.toLowerCase()
const blank = (url: string, now: number): PrAutofixRecord => ({ url, sent: [], manual: [], at: now })

/** 同一个 PR 有几个对话都记下了链接时发给谁：发得了的里面最近更新的 */
function pickSession(group: readonly AutofixSighting[]): AutofixSighting | null {
  const open = group.filter(s => !s.blocked)
  open.sort((a, b) => b.updatedAt - a.updatedAt)
  return open[0] ?? null
}

/**
 * 这一轮该自动修的：返回新的记录和要做的事（发消息 / 到上限停下）。
 * 只认对话建 PR 时记下链接的：只按分支找到的（检出来看的别人的 PR、同名分支的 fork PR）既不发也不记。
 * 不管开没开都记下看到的状态：开关打开时已经没过的 PR 不算「变成没过」，不会一打开就发一串。
 * 只认 gh 查到的（有每项检查、有提交号）：公开接口回退、只知道链接的看不到检查，不当作变化。
 * 第一次看到只当起点（gh 刚登录、记录过期清掉、轮询没轮到的，可能已经没过很久了）；
 * 建 PR 后几秒就会查一次，那时检查还没跑完
 */
export function planAutofix(
  data: AutofixData,
  sightings: readonly AutofixSighting[],
  now: number,
  newId: () => string,
): { data: AutofixData; actions: AutofixAction[] } {
  const groups = new Map<string, AutofixSighting[]>()
  for (const s of sightings) {
    if (!s.linked || !s.pr.checks || !s.pr.headOid) continue
    const list = groups.get(key(s.pr.url))
    if (list) list.push(s)
    else groups.set(key(s.pr.url), [s])
  }
  const prs = { ...data.prs }
  const messages = [...data.messages]
  const actions: AutofixAction[] = []
  for (const [k, group] of groups) {
    const pr = group[0].pr
    const head = pr.headOid!
    const prev = prs[k]
    const same = prev?.seen?.head === head && prev.seen.ci === pr.ci
    const rec: PrAutofixRecord = {
      ...(prev ?? blank(pr.url, now)),
      seen: { head, ci: pr.ci },
      at: same && now - prev.at < TOUCH_MS ? prev.at : now,
    }
    prs[k] = rec
    if (!data.enabled || rec.off) continue
    if ((pr.state !== 'open' && pr.state !== 'draft') || pr.ci !== 'fail') continue
    const turned = !!prev?.seen && (prev.seen.head !== head || prev.seen.ci !== 'fail')
    if (!turned || rec.sent.includes(head) || rec.manual.includes(head)) continue
    const target = pickSession(group)
    if (!target) continue
    if (rec.sent.length >= AUTOFIX_MAX_ROUNDS) {
      if (!rec.stopped) {
        prs[k] = { ...rec, stopped: true }
        actions.push({ kind: 'stop', sessionId: target.sessionId, pr, rounds: rec.sent.length })
      }
      continue
    }
    const messageId = newId()
    prs[k] = { ...rec, sent: [...rec.sent, head] }
    messages.push(messageId)
    actions.push({ kind: 'send', sessionId: target.sessionId, pr, head, messageId })
  }
  for (const [k, rec] of Object.entries(prs)) if (now - rec.at > AUTOFIX_KEEP_MS) delete prs[k]
  return { data: { ...data, prs, messages: messages.slice(-AUTOFIX_MESSAGES_KEEP) }, actions }
}

/**
 * 自动发的没发出去（对话删了、工作目录在维护、引擎出错）：这一轮不算；看到的状态改回「不是没过」，
 * 下一轮再看到这个提交没过时重新发（不然不算变化，这个提交再也不会自动修）
 */
export function unsend(data: AutofixData, url: string, head: string, messageId: string): AutofixData {
  const rec = data.prs[key(url)]
  const messages = data.messages.filter(id => id !== messageId)
  if (!rec) return { ...data, messages }
  const at = rec.sent.lastIndexOf(head)
  const sent = at < 0 ? rec.sent : [...rec.sent.slice(0, at), ...rec.sent.slice(at + 1)]
  const seen = rec.seen?.head === head ? { seen: { head, ci: null } } : {}
  return { ...data, prs: { ...data.prs, [key(url)]: { ...rec, sent, ...seen } }, messages }
}

/** 用户自己发了「让 AI 修检查」：记下当时的提交，同一个提交不再自动发。已经记过的原样返回 */
export function noteManual(data: AutofixData, url: string, head: string, now: number): AutofixData {
  const rec = data.prs[key(url)] ?? blank(url, now)
  if (rec.manual.includes(head)) return data
  const manual = [...rec.manual, head].slice(-MANUAL_KEEP)
  return { ...data, prs: { ...data.prs, [key(url)]: { ...rec, manual, at: now } } }
}

/** 改开关：整体开关，或单个 PR 不自动修 */
export function applyPatch(data: AutofixData, patch: PrAutofixPatch, now: number): AutofixData {
  if ('enabled' in patch) return { ...data, enabled: patch.enabled }
  const rec = data.prs[key(patch.url)] ?? blank(patch.url, now)
  const { off: _off, ...rest } = rec
  return { ...data, prs: { ...data.prs, [key(patch.url)]: { ...rest, ...(patch.off ? { off: true } : {}), at: now } } }
}

/** 界面传来的开关参数 */
export function parsePatch(raw: unknown): PrAutofixPatch {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  if (typeof o.enabled === 'boolean' && !('url' in o)) return { enabled: o.enabled }
  if (typeof o.url === 'string' && o.url.length <= 300 && parsePrUrl(o.url) && typeof o.off === 'boolean')
    return { url: o.url, off: o.off }
  throw new Error('参数错误')
}

export function autofixView(data: AutofixData): PrAutofixView {
  const recs = Object.entries(data.prs)
  return {
    enabled: data.enabled,
    off: recs.filter(([, r]) => r.off).map(([k]) => k),
    sent: Object.fromEntries(recs.filter(([, r]) => r.sent.length).map(([k, r]) => [k, r.sent])),
    stopped: recs.filter(([, r]) => r.stopped).map(([k]) => k),
    messages: data.messages,
  }
}

const strings = (v: unknown, max: number): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.length <= 200).slice(-max) : []

/** 文件里读出来的 → AutofixData；不认识的字段丢掉，坏的记录跳过 */
export function readAutofix(raw: unknown): AutofixData {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const prs: Record<string, PrAutofixRecord> = {}
  const list = o.prs && typeof o.prs === 'object' ? Object.values(o.prs as Record<string, unknown>) : []
  for (const value of list) {
    const r = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
    if (typeof r.url !== 'string' || !parsePrUrl(r.url)) continue
    const seen = (r.seen && typeof r.seen === 'object' ? r.seen : null) as Record<string, unknown> | null
    const ci = seen?.ci
    prs[key(r.url)] = {
      url: r.url,
      ...(seen && typeof seen.head === 'string' && (ci === null || ci === 'pass' || ci === 'fail' || ci === 'pending')
        ? { seen: { head: seen.head, ci } }
        : {}),
      sent: strings(r.sent, AUTOFIX_MAX_ROUNDS),
      manual: strings(r.manual, MANUAL_KEEP),
      ...(r.off === true ? { off: true as const } : {}),
      ...(r.stopped === true ? { stopped: true as const } : {}),
      at: typeof r.at === 'number' && Number.isFinite(r.at) ? r.at : 0,
    }
  }
  return { enabled: o.enabled === true, prs, messages: strings(o.messages, AUTOFIX_MESSAGES_KEEP) }
}

/** 记录放哪：测试用内存里的，应用里用 AutofixStore（文件） */
export interface AutofixRecords {
  get(): AutofixData
  /** fn 拿到的总是最新的一份；返回的和原来一样就不写 */
  update(fn: (data: AutofixData) => AutofixData): void
}

export class AutofixStore implements AutofixRecords {
  private data: AutofixData = EMPTY_AUTOFIX
  private writing: Promise<void> = Promise.resolve()

  constructor(private readonly file: string) {}

  async load(): Promise<void> {
    try {
      this.data = readAutofix(JSON.parse(await readFile(this.file, 'utf8')) as unknown)
    } catch {
      /* 没有文件或损坏：从空的开始（默认关） */
    }
  }

  get(): AutofixData {
    return this.data
  }

  update(fn: (data: AutofixData) => AutofixData): void {
    const next = fn(this.data)
    if (next === this.data) return
    const text = JSON.stringify(next)
    if (text === JSON.stringify(this.data)) return
    this.data = next
    // 先写临时文件再改名，写入排队，不会写一半
    this.writing = this.writing
      .then(async () => {
        await mkdir(dirname(this.file), { recursive: true })
        const tmp = `${this.file}.tmp`
        await writeFile(tmp, text, 'utf8')
        await rename(tmp, this.file)
      })
      .catch(error => log.warn('保存自动修检查记录失败', { error: describeError(error) }))
  }

  /** 等排队的写入都落盘（退出时用） */
  flush(): Promise<void> {
    return this.writing
  }
}

export interface AutofixDeps {
  records: AutofixRecords
  /** 按用户发消息的路径发（engine:send）：对话在跑时引擎宿主把它排进队列，不打断 */
  send(sessionId: string, input: { text: string; clientMessageId: string }): Promise<unknown>
  /** 记录在一轮查询之外变了（开关、发送失败撤回）：推一次状态 */
  changed(): void
  now(): number
  newId(): string
}

/** 把判断、发送、记录接在一起；不依赖 Electron（index.ts 接线） */
export class AutofixRunner {
  constructor(private readonly d: AutofixDeps) {}

  view(): PrAutofixView {
    return autofixView(this.d.records.get())
  }

  set(raw: unknown): PrAutofixView {
    const patch = parsePatch(raw)
    this.d.records.update(data => applyPatch(data, patch, this.d.now()))
    this.d.changed()
    return this.view()
  }

  /** 每轮 PR 查询后（service.ts 在推送状态之前调，推出去的已经带上这一轮自动发的消息） */
  sighted(sightings: readonly AutofixSighting[]): void {
    let actions: AutofixAction[] = []
    this.d.records.update(data => {
      const planned = planAutofix(data, sightings, this.d.now(), () => this.d.newId())
      actions = planned.actions
      return planned.data
    })
    // 到了上限只记下（stopped 随状态推给界面）：系统通知由界面按通知设置（勿扰、只在不在前台时）决定
    for (const action of actions)
      if (action.kind === 'stop') log.info('PR 自动修到了轮数上限', { url: action.pr.url, rounds: action.rounds })
      else void this.send(action)
  }

  private async send(a: Extract<AutofixAction, { kind: 'send' }>): Promise<void> {
    try {
      await this.d.send(a.sessionId, { text: prChecksRequest(a.pr), clientMessageId: a.messageId })
      log.info('PR 检查没过，已自动让 AI 修', { url: a.pr.url, head: a.head })
    } catch (error) {
      // 按最新的记录撤回（await 期间可能改了开关、又看到了新状态）
      this.d.records.update(data => unsend(data, a.pr.url, a.head, a.messageId))
      this.d.changed()
      log.warn('自动让 AI 修检查没发出去', { url: a.pr.url, error: describeError(error) })
    }
  }

  /** 已经认过的队列条目：同一条一直留在队列里时，以后推了新提交不会再记一次 */
  private readonly noted = new Set<string>()

  /**
   * 对话的消息队列变了：里面有用户自己发的「让 AI 修检查」（窗口、手机都是这段话），记下那个 PR 当时的提交，
   * 同一个提交不再自动发。每条只在第一次出现时认；没发出去、不确定发没发的不算。prs 只在认出这种消息时才取
   */
  queued(items: readonly { id: string; text: string; status?: string }[], prs: () => readonly SessionPr[]): void {
    const auto = new Set(this.d.records.get().messages)
    for (const item of items) {
      if (auto.has(item.id) || this.noted.has(item.id) || item.status === 'failed' || item.status === 'uncertain')
        continue
      const url = prChecksRequestUrl(item.text)
      if (!url) continue
      this.noted.add(item.id)
      const pr = prs().find(p => key(p.url) === key(url))
      if (pr?.headOid) this.d.records.update(data => noteManual(data, pr.url, pr.headOid!, this.d.now()))
    }
  }
}
