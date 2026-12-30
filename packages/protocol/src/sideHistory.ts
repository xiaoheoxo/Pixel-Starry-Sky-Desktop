import type { SideTurn } from './types'

const MAX_TURNS = 10
const MAX_CHARS = 20_000

function clip(text: string): string {
  if (text.length <= MAX_CHARS) return text
  const last = text.charCodeAt(MAX_CHARS - 1)
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? MAX_CHARS - 1 : MAX_CHARS)
}

/** 旁聊上下文只用最近十组问答。只投影文字，展示历史和附件候选不受限。 */
export function sideHistory(raw: unknown): SideTurn[] {
  if (!Array.isArray(raw)) return []
  return raw.slice(-MAX_TURNS).flatMap(turn => {
    const { question, answer } = (turn ?? {}) as Partial<SideTurn>
    return typeof question === 'string' && typeof answer === 'string'
      ? [{ question: clip(question), answer: clip(answer) }]
      : []
  })
}
