// 提问卡的题目和底部按钮（docs/ui/question-pager.md）：一道题时一页铺开；两道以上一题一页，顶上题目标签，最后一页确认。
// ApprovalCard（轮次里的提问）和 AsyncQuestionCard（Codex 异步提问）共用；它们自己管标题、发送和失败提示。
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Check, ChevronLeft, ChevronRight } from 'lucide-react'
import type { Question } from '@pixelsky/protocol'
import { useI18n } from '@/i18n/I18nProvider'
import { tr } from '../../../i18n/core'
import { Button, cn } from '@/ui'
import { isTypingTarget } from '@/ui/menuDigit'
import {
  EMPTY_DRAFT,
  canWriteIn,
  displayLabel,
  draftAnswer,
  isRecommended,
  pagedAnswers,
  pickOption,
  recommendedAnswers,
  toggleOther,
  type QuestionDraft,
} from './questionModel'
import { saveQuestion, savedQuestion } from './questionDrafts'
import { isComposingKey, questionShortcut } from './approvals/cardKeys'

const FOOTER = 'flex flex-wrap items-center gap-2 rounded-b-xl border-t border-line-subtle bg-wall-tint px-4 py-2.5'

export function QuestionPager({
  questions,
  resume,
  sending,
  onSubmit,
  onSkipAll,
  notice,
  mod,
}: {
  questions: Question[]
  resume?: { sessionId: string; itemId: string; form: string }
  sending: boolean
  /** 提交回答（问题 → 答案；跳过的题已经填好说明） */
  onSubmit: (answers: Record<string, string>) => void
  /** 一题都不答 */
  onSkipAll: () => void
  /** 题目和底部按钮之间（发送失败的提示） */
  notice?: ReactNode
  /** 快捷键提示里的修饰键（Ctrl / ⌘） */
  mod: string
}) {
  useI18n()
  // null 表示主动跳过，直接替换旧答案。标签、确认页和提交都读同一份草稿。
  const { sessionId, itemId, form } = resume ?? {}
  const initial = sessionId && itemId && form ? savedQuestion(sessionId, itemId, form) : undefined
  const [drafts, setDrafts] = useState<Record<string, QuestionDraft | null>>(() => initial?.drafts ?? {})
  const [page, setPage] = useState(() => initial?.page ?? 0)
  useLayoutEffect(() => {
    if (sessionId && itemId && form && !sending) saveQuestion(sessionId, itemId, form, questions, { drafts, page })
  }, [sessionId, itemId, form, questions, drafts, page, sending])
  const root = useRef<HTMLDivElement>(null)
  const paged = questions.length > 1
  const review = paged && page === questions.length
  const draft = (q: Question): QuestionDraft => drafts[q.question] ?? EMPTY_DRAFT
  const answered = (qi: number): boolean => draftAnswer(questions[qi], draft(questions[qi])) !== null
  const update = (qi: number, next: (d: QuestionDraft) => QuestionDraft): void => {
    const q = questions[qi]
    setDrafts(prev => ({ ...prev, [q.question]: next(prev[q.question] ?? EMPTY_DRAFT) }))
  }
  const recommended = recommendedAnswers(questions)
  const skipText = tr('question.skippedAnswer')
  const submit = (): void => {
    const answers = pagedAnswers(questions, drafts, skipText)
    if (answers) onSubmit(answers)
    else onSkipAll()
  }
  // 一道题：答完才能提交（和以前一样）
  const single = !paged && answered(0) ? pagedAnswers(questions, drafts, skipText) : null

  // 换页：焦点落到这一页第一个选项（确认页落在「提交回答」）
  const moved = useRef(false)
  useEffect(() => {
    if (!moved.current) return
    moved.current = false
    root.current?.querySelector<HTMLElement>('[data-question-option], [data-question-submit]')?.focus()
  }, [page])
  const go = (to: number): void => {
    if (!paged) return
    moved.current = true
    setPage(Math.max(0, Math.min(questions.length, to)))
  }
  const skipThis = (): void => {
    setDrafts(prev => ({ ...prev, [questions[page].question]: null }))
    go(page + 1)
  }

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (sending || e.defaultPrevented || isComposingKey(e.nativeEvent) || e.repeat) return
    const target = e.target as HTMLElement
    const typing = isTypingTarget(target)
    const native = e.nativeEvent
    // ← →：翻页
    if (paged && !typing && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault()
        go(page + (e.key === 'ArrowRight' ? 1 : -1))
        return
      }
    }
    // Enter 只在选项区里当「下一步」（在标签、箭头、底部按钮上留给按钮本身）；数字键除了底部按钮都认
    // （输入框里按 Alt+↑ 进来时焦点落在第一个标签上）
    const inPage = !!target.closest('[data-question-page]') || target === root.current
    const inFooter = !!target.closest('footer')
    // 输入框里的 Enter 也当「下一步」（以前是直接提交）
    const enterInInput = typing && e.key === 'Enter' && !e.shiftKey && !e.altKey
    const result = enterInInput
      ? ({ type: 'next' } as const)
      : questionShortcut(native, { typing, canAdvance: inPage, canPick: !inFooter && !review })
    if (!result) return
    if (result.type === 'pick') {
      const qi = paged ? page : 0
      const q = questions[qi]
      if (result.index < q.options.length) {
        e.preventDefault()
        update(qi, d => pickOption(q, d, q.options[result.index].label))
      } else if (result.index === q.options.length && canWriteIn(q) && q.options.length > 0) {
        e.preventDefault()
        update(qi, d => toggleOther(q, d))
      }
      return
    }
    e.preventDefault()
    if (!paged) {
      // 一道题：Ctrl+Enter、输入框里的 Enter 提交；选项上的 Enter 只把焦点移到「提交回答」（和以前一样，免得误交）
      if (result.type === 'submit' || enterInInput) {
        if (single) onSubmit(single)
      } else root.current?.querySelector<HTMLElement>('[data-question-submit]:not(:disabled)')?.focus()
    } else if (review) {
      if (result.type === 'submit') submit()
    } else if (answered(page)) go(page + 1)
  }

  const optionsOf = (qi: number) => {
    const q = questions[qi]
    const d = draft(q)
    const role = q.multiSelect ? 'checkbox' : 'radio'
    const row = (on: boolean) =>
      cn(
        'flex w-full items-start gap-3 border-t border-line-subtle px-4 py-2.5 text-left first:border-t-0 hover:bg-hover focus-visible:bg-hover focus-visible:outline-none',
        on && 'bg-accent-soft hover:bg-accent-soft focus-visible:bg-accent-soft',
      )
    const mark = (on: boolean) => (
      <span
        aria-hidden
        className={cn(
          'mt-0.5 inline-flex size-[18px] shrink-0 items-center justify-center border-[1.5px] transition-colors duration-(--dur-fast)',
          q.multiSelect ? 'rounded-[5px]' : 'rounded-full',
          on ? 'border-accent bg-accent text-accent-on' : 'border-fg-faint',
        )}
      >
        {on &&
          (q.multiSelect ? (
            <Check size={12} strokeWidth={3} />
          ) : (
            <span className="size-1.5 rounded-full bg-accent-on" />
          ))}
      </span>
    )
    return (
      <div role={q.multiSelect ? 'group' : 'radiogroup'} aria-label={q.question}>
        {q.options.map((o, oi) => {
          const on = d.picks.includes(o.label)
          return (
            <button
              key={o.label}
              type="button"
              role={role}
              aria-checked={on}
              data-question-option
              onClick={() => update(qi, x => pickOption(q, x, o.label))}
              className={row(on)}
            >
              {mark(on)}
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-1.5 text-list text-fg">
                  {displayLabel(o.label)}
                  {isRecommended(o.label) && (
                    <span data-recommended className="rounded-sm bg-accent-soft px-1.5 py-px text-label text-accent-fg">
                      {tr('question.recommended')}
                    </span>
                  )}
                </span>
                {o.description && <span className="mt-0.5 block text-meta text-fg-muted">{o.description}</span>}
              </span>
              {oi < 9 && <kbd className="mt-0.5 shrink-0 font-mono text-label text-fg-faint">{oi + 1}</kbd>}
            </button>
          )
        })}
        {canWriteIn(q) && q.options.length > 0 && (
          <button
            type="button"
            role={role}
            aria-checked={d.other}
            data-question-option
            data-question-other
            onClick={() => update(qi, x => toggleOther(q, x))}
            className={row(d.other)}
          >
            {mark(d.other)}
            <span className="min-w-0 flex-1 text-list text-fg">{tr('question.other')}</span>
            {q.options.length < 9 && (
              <kbd className="mt-0.5 shrink-0 font-mono text-label text-fg-faint">{q.options.length + 1}</kbd>
            )}
          </button>
        )}
        {canWriteIn(q) && (q.options.length === 0 || d.other) && (
          <div className={cn('px-4 pb-2.5', q.options.length === 0 && 'pt-2.5')}>
            <input
              type={q.secret ? 'password' : 'text'}
              aria-label={q.question}
              placeholder={tr('question.otherPlaceholder')}
              autoFocus={q.options.length > 0}
              className="w-full rounded-md border border-line bg-subtle px-3 py-2 text-list text-fg placeholder:text-fg-faint"
              value={d.text}
              onChange={event => {
                const text = event.target.value
                update(qi, x => ({ ...x, text }))
              }}
            />
          </div>
        )}
      </div>
    )
  }

  const title = (qi: number) => {
    const q = questions[qi]
    return (
      <>
        {!paged && q.header && (
          <span className="mr-1.5 rounded-sm bg-subtle px-1.5 py-0.5 text-label text-fg-muted">{q.header}</span>
        )}
        {q.question}
        {q.multiSelect && (
          <span className="ml-1.5 text-meta font-normal text-fg-faint">
            {tr('session.live.ApprovalCard.selectMultiple')}
          </span>
        )}
      </>
    )
  }
  const tabLabel = (qi: number) => questions[qi].header?.trim() || tr('question.tabFallback', { n: qi + 1 })

  // ---- 一道题：一页铺开 ----
  if (!paged)
    return (
      <div ref={root} onKeyDown={onKeyDown}>
        <div data-question-page className="max-h-[40vh] overflow-auto">
          <div className="px-4 pt-1 pb-2 text-list text-fg">{title(0)}</div>
          {optionsOf(0)}
        </div>
        {notice}
        <footer className={FOOTER}>
          <Button
            variant="primary"
            disabled={!single || sending}
            className="disabled:opacity-50"
            data-question-submit
            title={`${tr('approvals.keys.submit')} (${mod}+Enter)`}
            onClick={() => single && onSubmit(single)}
          >
            {tr('session.live.ApprovalCard.submitAnswers')}
          </Button>
          {recommended && (
            <Button variant="outline" disabled={sending} data-all-recommended onClick={() => onSubmit(recommended)}>
              {tr('question.allRecommended')}
            </Button>
          )}
          <Button variant="ghost" disabled={sending} onClick={onSkipAll}>
            {tr('session.live.ApprovalCard.skip')}
          </Button>
        </footer>
      </div>
    )

  // ---- 两道以上：一题一页 ----
  return (
    <div ref={root} onKeyDown={onKeyDown}>
      <div role="tablist" aria-label={tr('question.tabs')} className="flex flex-wrap gap-1 px-4 pb-2">
        {questions.map((q, qi) => {
          const done = answered(qi)
          return (
            <button
              key={qi}
              type="button"
              role="tab"
              aria-selected={qi === page}
              data-question-tab={qi}
              onClick={() => go(qi)}
              className={cn(
                'inline-flex h-6 max-w-40 items-center gap-1 rounded-full border px-2.5 text-label',
                qi === page
                  ? 'border-accent-line bg-accent-soft text-accent-fg'
                  : 'border-transparent bg-subtle text-fg-secondary hover:bg-hover',
                drafts[q.question] === null && qi !== page && 'text-fg-faint',
              )}
            >
              {done && <Check size={12} strokeWidth={2.5} className="shrink-0 text-success" />}
              <span className="truncate">{tabLabel(qi)}</span>
            </button>
          )
        })}
        <button
          type="button"
          role="tab"
          aria-selected={review}
          data-question-tab="review"
          onClick={() => go(questions.length)}
          className={cn(
            'inline-flex h-6 items-center rounded-full border px-2.5 text-label',
            review
              ? 'border-accent-line bg-accent-soft text-accent-fg'
              : 'border-transparent bg-subtle text-fg-secondary hover:bg-hover',
          )}
        >
          {tr('question.reviewTab')}
        </button>
      </div>

      <div className="flex items-start gap-2 border-t border-line-subtle bg-subtle/60 px-4 py-2.5">
        <div className="min-w-0 flex-1 text-list font-medium text-fg">
          {review ? tr('question.reviewTitle') : title(page)}
        </div>
        <div className="flex shrink-0 items-center gap-0.5 text-meta text-fg-muted">
          <button
            type="button"
            aria-label={tr('question.prev')}
            disabled={page === 0}
            onClick={() => go(page - 1)}
            className="press inline-flex size-6 items-center justify-center rounded-md hover:bg-hover disabled:opacity-30"
          >
            <ChevronLeft size={15} strokeWidth={1.5} />
          </button>
          {!review && (
            <span className="tabular-nums">{tr('question.pageOf', { n: page + 1, m: questions.length })}</span>
          )}
          <button
            type="button"
            aria-label={tr('question.next')}
            disabled={review}
            onClick={() => go(page + 1)}
            className="press inline-flex size-6 items-center justify-center rounded-md hover:bg-hover disabled:opacity-30"
          >
            <ChevronRight size={15} strokeWidth={1.5} />
          </button>
        </div>
      </div>

      <div
        key={page}
        data-question-page
        data-question-index={review ? undefined : page}
        className="fade-in max-h-[40vh] overflow-auto"
      >
        {review ? (
          <dl className="grid grid-cols-[minmax(4em,max-content)_1fr] gap-x-3 gap-y-1.5 px-4 py-3 text-list">
            {questions.map((q, qi) => {
              const d = draft(q)
              // 显示时去掉「（推荐）」这类标注；交给 AI 的还是原文
              const value =
                draftAnswer(q, d) === null
                  ? null
                  : [...d.picks.map(displayLabel), ...(d.other || q.options.length === 0 ? [d.text.trim()] : [])]
                      .filter(Boolean)
                      .join(', ')
              return (
                <div key={qi} className="contents">
                  <dt className="truncate text-meta leading-6 text-fg-muted">{tabLabel(qi)}</dt>
                  <dd className={cn('min-w-0 break-words', value === null ? 'text-fg-faint' : 'text-fg')}>
                    {value === null ? tr('question.skipped') : value}
                  </dd>
                </div>
              )
            })}
          </dl>
        ) : (
          optionsOf(page)
        )}
      </div>

      {notice}
      <footer className={FOOTER}>
        {review ? (
          <>
            <Button variant="ghost" disabled={sending} onClick={() => go(questions.length - 1)}>
              {tr('question.backToEdit')}
            </Button>
            <Button variant="ghost" disabled={sending} onClick={onSkipAll}>
              {tr('question.skipAll')}
            </Button>
            <span className="flex-1" />
            <Button
              variant="primary"
              disabled={sending}
              data-question-submit
              title={`${tr('approvals.keys.submit')} (${mod}+Enter)`}
              onClick={submit}
            >
              {tr('session.live.ApprovalCard.submitAnswers')}
            </Button>
          </>
        ) : (
          <>
            <Button variant="ghost" disabled={sending} data-question-skip onClick={skipThis}>
              {tr('session.live.ApprovalCard.skip')}
            </Button>
            {recommended && (
              <Button variant="ghost" disabled={sending} data-all-recommended onClick={() => onSubmit(recommended)}>
                {tr('question.allRecommended')}
              </Button>
            )}
            <span className="flex-1" />
            <Button
              variant="primary"
              disabled={!answered(page) || sending}
              className="disabled:opacity-50"
              data-question-next
              title={`${tr('question.nextStep')} (${mod}+Enter)`}
              onClick={() => go(page + 1)}
            >
              {page === questions.length - 1 ? tr('question.toReview') : tr('question.nextStep')}
            </Button>
          </>
        )}
      </footer>
    </div>
  )
}
