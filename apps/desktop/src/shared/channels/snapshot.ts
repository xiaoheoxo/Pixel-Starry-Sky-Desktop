// 发到频道的会话快照（docs/ui/feature-gaps-batch4.md §3）：卡片要的字段、校验、团队频道里藏在正文里的标记。
// 主进程和界面都用；不导入 electron
import type { ChannelSnapshot, ChannelTextMessage } from '../types/channels'

/** 卡片上问、答各留多少字 */
export const SNAPSHOT_QUESTION_MAX = 300
export const SNAPSHOT_ANSWER_MAX = 600
/** 全文（附件 snapshot.md）最多多少字符：和频道文本附件同一个量级 */
export const SNAPSHOT_FULL_MAX = 100_000
export const SNAPSHOT_FILE_NAME = 'snapshot.md'

const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '')
const count = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0)

/** 只认这几个字段，长度截好；缺会话 id 或问答都空时为 null */
export function validSnapshot(raw: unknown): ChannelSnapshot | null {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null
  if (!o) return null
  const sessionId = str(o.sessionId, 200)
  const question = str(o.question, SNAPSHOT_QUESTION_MAX)
  const answer = str(o.answer, SNAPSHOT_ANSWER_MAX)
  if (!sessionId || (!question && !answer)) return null
  const turn = typeof o.turn === 'number' && Number.isInteger(o.turn) && o.turn > 0 ? o.turn : null
  const itemId = str(o.itemId, 200)
  return {
    v: 1,
    title: str(o.title, 200),
    turn,
    turns: count(o.turns),
    question,
    answer,
    files: count(o.files),
    added: count(o.added),
    removed: count(o.removed),
    sessionId,
    ...(itemId ? { itemId } : {}),
  }
}

// ---- 团队频道：云端只存正文，卡片字段藏在正文最后一行的 Markdown 引用定义里（渲染时不显示） ----

const MARK = 'pixelsky-snapshot:'
const LINE = /^\[\/\/\]: # \(pixelsky-snapshot:([^()\s]+)\)\s*$/m
/** encodeURIComponent 不编码的 ( ) ' ! * ~ 也编掉：括号会提前结束这一行 */
const encode = (s: string): string =>
  encodeURIComponent(s).replace(/[()'!*~]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)

/** 正文后面接的那一行 */
export function snapshotMarker(s: ChannelSnapshot): string {
  return `[//]: # (${MARK}${encode(JSON.stringify(s))})`
}

/** 从正文里读出标记；没有或坏了为 null */
export function readSnapshotMarker(text: string): ChannelSnapshot | null {
  const m = LINE.exec(text)
  if (!m) return null
  try {
    return validSnapshot(JSON.parse(decodeURIComponent(m[1])))
  } catch {
    return null
  }
}

/** 去掉标记行后的正文（界面显示、复制用） */
export const stripSnapshotMarker = (text: string): string => text.replace(LINE, '').trimEnd()

/** 这条消息是不是快照：本机频道看字段，团队频道看正文里的标记 */
export function snapshotOf(m: Pick<ChannelTextMessage, 'snapshot' | 'text'>): ChannelSnapshot | null {
  return m.snapshot ?? (m.text.includes(MARK) ? readSnapshotMarker(m.text) : null)
}
