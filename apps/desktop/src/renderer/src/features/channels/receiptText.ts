// 交付回执的文字整理：导语 + 要点；老数据（或模型不听话）把整份报告塞进 summary 时按编号拆开

/** summary 超过这么多字、又没交 points，才尝试拆 */
const SPLIT_MIN = 120

// 「1) 」「2、」「3. 」「①」这类编号：前面是开头、空白或句末标点
const MARKER = /(?:^|(?<=[\s。；;：:]))(?:\d{1,2}[)）.、]|[①-⑨])\s*/g

export interface ReceiptText {
  lead: string
  points: string[]
}

export function receiptText(summary: string, points: readonly string[] | undefined): ReceiptText {
  const lead = summary.trim()
  const given = (points ?? []).map(p => p.trim()).filter(Boolean)
  if (given.length || lead.length < SPLIT_MIN) return { lead, points: given }
  const marks = [...lead.matchAll(MARKER)]
  if (marks.length >= 2) {
    const parts = marks.map((m, i) => lead.slice(m.index! + m[0].length, marks[i + 1]?.index ?? lead.length).trim())
    const head = lead
      .slice(0, marks[0].index)
      .trim()
      .replace(/[：:]\s*$/, '')
    return { lead: head || firstSentence(parts[0]), points: parts.filter(Boolean) }
  }
  const lines = lead
    .split(/\n+/)
    .map(l => l.replace(/^\s*[-*•·]\s*/, '').trim())
    .filter(Boolean)
  if (lines.length >= 2) return { lead: lines[0], points: lines.slice(1) }
  return { lead, points: [] }
}

function firstSentence(s: string): string {
  const m = /^.+?[。；;!?！？]/.exec(s)
  return (m ? m[0] : s).trim()
}

export type InlinePart = { code: boolean; text: string }

// 没写反引号时认出来当代码显示的：驼峰类名、带点/下划线/括号的标识符、@注解
const IDENT =
  /@[A-Z]\w*(?:\([^)\s]*\))?|[A-Za-z_$][\w$]*(?:\.[\w$]+)+(?:\([^)\s]*\))?|[a-z]+[A-Z][\w$]*(?:\([^)\s]*\))?|[A-Z][a-z0-9]+(?:[A-Z][a-z0-9]*)+[\w$]*|[a-z][a-z0-9]*_[\w$]+|[A-Z][A-Z0-9]*_[A-Z0-9_]+/g

/** 把一行字拆成普通文字和代码片段：有反引号就只认反引号，没有就猜标识符 */
export function inlineParts(text: string): InlinePart[] {
  const out: InlinePart[] = []
  const push = (code: boolean, t: string) => {
    if (!t) return
    const last = out[out.length - 1]
    if (last && last.code === code && !code) last.text += t
    else out.push({ code, text: t })
  }
  if (/`[^`]+`/.test(text)) {
    text.split(/(`[^`]+`)/).forEach(seg => {
      if (/^`[^`]+`$/.test(seg)) push(true, seg.slice(1, -1))
      else push(false, seg)
    })
    return out
  }
  let at = 0
  for (const m of text.matchAll(IDENT)) {
    push(false, text.slice(at, m.index))
    push(true, m[0])
    at = m.index! + m[0].length
  }
  push(false, text.slice(at))
  return out
}
