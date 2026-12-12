// 输入框 @ 引用别的对话（docs/ui/at-session.md §3）：引用卡片就是一个文字附件，跟文件附件一起存草稿、一起发；
// 会话 id、带几轮、读的时间记在附件 id 里（附件 id 只许 [A-Za-z0-9_-]，远端会话 id 带「~」，所以 base64url）
import type { FileAttachment } from '@pixelsky/protocol'

export const QUOTE_COUNTS = [1, 3, 5] as const
export const QUOTE_DEFAULT = 3
/** 超过这么多字卡片上字数变橙：会占不少上下文 */
export const QUOTE_WARN_CHARS = 8000

export interface QuoteInfo {
  sessionId: string
  count: number
  /** 读的时间（毫秒） */
  at: number
}

const encode = (text: string): string => btoa(text).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
const decode = (text: string): string => atob(text.replaceAll('-', '+').replaceAll('_', '/'))

export const quoteId = (q: QuoteInfo): string => `q${q.count}_${q.at.toString(36)}_${encode(q.sessionId)}`

/** 引用卡片的附件 id 解出来；普通文件附件返回 null */
export function quoteInfo(id: string): QuoteInfo | null {
  const m = /^q([1-9])_([0-9a-z]+)_([A-Za-z0-9_-]+)$/.exec(id)
  if (!m) return null
  try {
    return { count: Number(m[1]), at: parseInt(m[2], 36), sessionId: decode(m[3]) }
  } catch {
    return null
  }
}

/** 附件名里的标题：太长截断，去掉路径分隔符 */
const shortTitle = (title: string): string => {
  const clean = title.replace(/[\\/\r\n]+/g, ' ').trim() || '对话'
  return clean.length > 40 ? `${clean.slice(0, 40)}…` : clean
}

export function quoteAttachment(info: QuoteInfo, quote: { title: string; text: string }): FileAttachment {
  return {
    id: quoteId(info),
    name: `对话-${shortTitle(quote.title)}.md`,
    bytes: new TextEncoder().encode(quote.text).length,
    lines: quote.text.split('\n').length,
    encoding: 'utf-8',
    text: quote.text,
  }
}

/** 卡片上显示的标题：附件名去掉前后缀 */
export const quoteTitle = (file: Pick<FileAttachment, 'name'>): string =>
  file.name.replace(/^对话-/, '').replace(/\.md$/, '')
