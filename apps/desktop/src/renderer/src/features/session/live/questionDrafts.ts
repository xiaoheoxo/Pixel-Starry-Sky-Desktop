import type { Question } from '@pixelsky/protocol'
import { SESSION_REMOVED_EVENT } from '@/features/engine/sessionLifecycle'
import type { QuestionDraft } from './questionModel'

export interface QuestionPage {
  page: number
  drafts: Record<string, QuestionDraft | null>
}

interface Saved extends QuestionPage {
  itemId: string
  form: string
}

// 同步审批在 keepAlive 中已固定。异步提问每会话只留当前一张，既不保留历史组件也不落盘。
const saved = new Map<string, Saved>()
const LIMIT = 64

export function savedQuestion(sessionId: string, itemId: string, form: string): QuestionPage | undefined {
  const entry = saved.get(sessionId)
  return entry?.itemId === itemId && entry.form === form ? entry : undefined
}
export function saveQuestion(
  sessionId: string,
  itemId: string,
  form: string,
  questions: Question[],
  { drafts, page }: QuestionPage,
): void {
  const safe = { ...drafts }
  for (const q of questions) if (q.secret) delete safe[q.question]
  saved.delete(sessionId)
  if (!page && !Object.keys(safe).length) return
  saved.set(sessionId, { itemId, form, page, drafts: safe })
  if (saved.size > LIMIT) saved.delete(saved.keys().next().value!)
}
export function forgetQuestion(sessionId: string, itemId: string, form: string): void {
  if (savedQuestion(sessionId, itemId, form)) saved.delete(sessionId)
}

if (typeof window !== 'undefined')
  window.addEventListener?.(SESSION_REMOVED_EVENT, e => {
    for (const id of (e as CustomEvent<{ ids: string[] }>).detail.ids) saved.delete(id)
  })
