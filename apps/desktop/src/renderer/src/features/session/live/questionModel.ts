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

/**
 * 一题一页提交时的回答（docs/ui/question-pager.md §3）：答了的照常，跳过的（和没答的）写 skipText。
 * 一题都没答是 null：等于「不回答」，由调用方按跳过整张卡处理
 */
export function pagedAnswers(
  questions: Question[],
  drafts: Record<string, QuestionDraft | null>,
  skipText: string,
): Record<string, string> | null {
  const answers: Record<string, string> = {}
  let any = false
  for (const q of questions) {
    const value = draftAnswer(q, drafts[q.question] ?? EMPTY_DRAFT)
    if (value !== null) any = true
    answers[q.question] = value ?? skipText
  }
  return any ? answers : null
}
