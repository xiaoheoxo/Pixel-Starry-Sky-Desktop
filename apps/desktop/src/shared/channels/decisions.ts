// 流程交付消息里的「要你定」解析：支持纯文本（含「｜」分隔选项或括号选项）和结构化条目
import type { FlowDecision, FlowResult } from '../types/channels'

const MAX_OPTIONS = 4
const SUGGESTED_RE = /[（(]\s*(?:建议|recommended)\s*[)）]/i

function suggestedIndex(options: readonly string[]): number | undefined {
  const i = options.findIndex(o => SUGGESTED_RE.test(o))
  return i >= 0 ? i : undefined
}

/** 提取末尾最外层括号（支持里面嵌一层「（建议）」），没有返回 null */
function trailingParens(s: string): { head: string; body: string } | null {
  const end = s.at(-1)
  if (end !== '）' && end !== ')') return null
  let depth = 0
  for (let i = s.length - 1; i >= 0; i--) {
    const ch = s[i]
    if (ch === '）' || ch === ')') depth++
    else if (ch === '（' || ch === '(') {
      depth--
      if (depth === 0) return { head: s.slice(0, i).trim(), body: s.slice(i + 1, -1).trim() }
    }
  }
  return null
}

/** 把一条字符串或对象解析成带选项的拍板项 */
export function parseDecideItem(raw: unknown): FlowDecision | null {
  if (typeof raw === 'string') {
    const s = raw.trim()
    if (!s) return null
    if (s.includes('｜') || s.includes('|')) {
      const parts = s
        .split(/[｜|]/)
        .map(p => p.trim())
        .filter(Boolean)
      if (!parts.length) return null
      const q = parts[0]
      const options = parts.slice(1, 1 + MAX_OPTIONS)
      const suggested = suggestedIndex(options)
      return { q, options, ...(suggested !== undefined ? { suggested } : {}) }
    }
    // 兼容末尾括号里的选项：如「自动重算报告吗？（要（建议） / 不要）」或「（选项：要、不要）」
    const tail = trailingParens(s)
    if (tail && tail.head) {
      const prefix = tail.body.match(/^(?:选项|options)[:：]\s*(.+)$/i)
      const body = prefix ? prefix[1].trim() : tail.body
      if (prefix || /[|/｜]/.test(body)) {
        const opts = body
          .split(prefix ? /[、/,，|｜]/ : /[/|｜]/)
          .map(o => o.trim())
          .filter(Boolean)
        if (opts.length >= 2 && opts.length <= MAX_OPTIONS && opts.every(o => o.length <= 24)) {
          const suggested = suggestedIndex(opts)
          return { q: tail.head, options: opts, ...(suggested !== undefined ? { suggested } : {}) }
        }
      }
    }
    return { q: s, options: [] }
  }
  if (raw && typeof raw === 'object') {
    const r = raw as Record<string, unknown>
    const q = typeof r.q === 'string' ? r.q.trim().slice(0, 300) : ''
    if (!q) return null
    const options = Array.isArray(r.options)
      ? r.options
          .filter((x): x is string => typeof x === 'string' && !!x.trim())
          .slice(0, MAX_OPTIONS)
          .map(x => x.trim().slice(0, 80))
      : []
    const suggested =
      typeof r.suggested === 'number' &&
      Number.isInteger(r.suggested) &&
      r.suggested >= 0 &&
      r.suggested < options.length
        ? r.suggested
        : suggestedIndex(options)
    const answer = typeof r.answer === 'string' && r.answer.trim() ? r.answer.trim().slice(0, 300) : undefined
    return {
      q,
      options,
      ...(suggested !== undefined ? { suggested } : {}),
      ...(answer ? { answer } : {}),
    }
  }
  return null
}

/** 从步骤交付里取出规范化的待拍板列表（优先 decisions，旧数据退回解析 decide） */
export function normalizeDecisions(
  result: Pick<FlowResult, 'decide' | 'decisions'> | null | undefined,
): FlowDecision[] {
  if (!result) return []
  if (result.decisions?.length) return result.decisions
  return (result.decide ?? []).map(parseDecideItem).filter((d): d is FlowDecision => !!d)
}
