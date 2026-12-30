import { EMPTY_QUESTION_DRAFT as EMPTY_DRAFT, draftAnswer, type Question, type QuestionDraft } from '@pixelsky/protocol'

export { EMPTY_DRAFT, draftAnswer, type QuestionDraft }
export {
  canWriteIn,
  displayQuestionLabel as displayLabel,
  isQuestionRecommended as isRecommended,
  pickOption,
  recommendedAnswers,
  toggleOther,
} from '@pixelsky/protocol'

/** 全部答完时返回 问题 → 答案；有一题没答完就是 null */
export function collectAnswers(
  questions: Question[],
  drafts: Record<string, QuestionDraft>,
): Record<string, string> | null {
  const answers: Record<string, string> = {}
  for (const q of questions) {
    const value = draftAnswer(q, drafts[q.question] ?? EMPTY_DRAFT)
    if (value === null) return null
    answers[q.question] = value
  }
  return answers
}
