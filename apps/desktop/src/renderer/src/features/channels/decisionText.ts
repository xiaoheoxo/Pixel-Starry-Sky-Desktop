// 「需要你决定」那一行的显示：成员写在一行里的「1. … 2. …」拆成一条一条的（docs/ui/needs-answer-anywhere-mockup.html）

/** 编号：前面是开头、空白或标点，后面不是数字（「2.5」不算） */
const MARK = /(^|[\s（(：:；;，,。、])(\d{1,2})[.．、)）]\s*(?=[^\s\d])/g

/** 换成 Markdown：从 1 开始连着编号、至少两条才拆；没编号的原样返回 */
export function decisionMarkdown(text: string): string {
  const marks: { start: number; body: number }[] = []
  for (const m of text.matchAll(MARK))
    if (Number(m[2]) === marks.length + 1) {
      // 「（1）」：前面的括号是编号自己的，跟编号一起去掉
      const own = /[（(]/.test(m[1]) && /[)）]\s*$/.test(m[0])
      marks.push({ start: m.index + (own ? 0 : m[1].length), body: m.index + m[0].length })
    }
  if (marks.length < 2) return text
  const head = text.slice(0, marks[0].start).trim()
  // 「（1. … 2. …）」：外面这层括号拆开后没用了，前后一起去掉
  const wrapped = /[（(]$/.test(head)
  const items = marks.map((m, i) => {
    const item = text
      .slice(m.body, marks[i + 1]?.start)
      .trim()
      .replace(/[；;，,。]+$/, '')
    return wrapped && i === marks.length - 1 ? item.replace(/[）)]$/, '') : item
  })
  const lead = head.replace(/[（(：:]+$/, '').trim()
  return [...(lead ? [lead, ''] : []), ...items.map((x, i) => `${i + 1}. ${x}`)].join('\n')
}

/** 一行里显示时去掉加粗和代码符号 */
export const decisionPlain = (text: string): string => text.replace(/\*\*|`/g, '')
