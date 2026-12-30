import { useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type RefObject } from 'react'
import { MessageCircleQuestion } from 'lucide-react'
import { useI18n } from '@/i18n/I18nProvider'
import { tr, translateMessage } from '../../../i18n/core'
import { isTypingTarget } from '@/ui/menuDigit'
import { forgetQuestion } from './questionDrafts'
import { isComposingKey } from './approvals/cardKeys'
import { QuestionPager } from './QuestionPager'
import { formatAsyncAnswer, type ActiveAsyncQuestion } from './asyncQuestionModel'

const STORAGE_PREFIX = 'pixelsky.asyncQuestion.dismissed:'
const EMPTY_SET: ReadonlySet<string> = new Set()
const dismissedCache = new Map<string, ReadonlySet<string>>()
const dismissedListeners = new Set<() => void>()

export function clearDismissedAsyncQuestionCache(): void {
  dismissedCache.clear()
}

export function readDismissedAsyncQuestions(sessionId: string | null): Set<string> {
  if (!sessionId) return new Set<string>()
  const cached = dismissedCache.get(sessionId)
  if (cached) return new Set<string>(cached)
  if (typeof sessionStorage === 'undefined') return new Set<string>()
  try {
    const raw = sessionStorage.getItem(STORAGE_PREFIX + sessionId)
    if (!raw) return new Set<string>()
    const parsed = JSON.parse(raw)
    const set = Array.isArray(parsed)
      ? new Set<string>(parsed.filter((x): x is string => typeof x === 'string'))
      : new Set<string>()
    dismissedCache.set(sessionId, set)
    return new Set<string>(set)
  } catch {
    return new Set<string>()
  }
}

export function saveDismissedAsyncQuestion(sessionId: string | null, itemId: string): Set<string> {
  const next = readDismissedAsyncQuestions(sessionId)
  next.add(itemId)
  const trimmed = new Set([...next].slice(-64))
  if (sessionId) {
    dismissedCache.set(sessionId, trimmed)
    if (typeof sessionStorage !== 'undefined') {
      try {
        sessionStorage.setItem(STORAGE_PREFIX + sessionId, JSON.stringify([...trimmed]))
      } catch {
        /* sessionStorage 满时仅保留内存状态 */
      }
    }
    dismissedListeners.forEach(fn => fn())
  }
  return trimmed
}

/** 订阅某会话已跳过的异步提问 id（多窗格双开同一会话时点「跳过」实时同步） */
export function useDismissedAsyncQuestions(sessionId: string | null): ReadonlySet<string> {
  return useSyncExternalStore(
    fn => {
      dismissedListeners.add(fn)
      return () => dismissedListeners.delete(fn)
    },
    () => {
      if (!sessionId) return EMPTY_SET
      let cached = dismissedCache.get(sessionId)
      if (!cached) {
        cached = readDismissedAsyncQuestions(sessionId)
        dismissedCache.set(sessionId, cached)
      }
      return cached
    },
  )
}

/**
 * Codex 异步提问卡片（request_user_input_async）：
 * 常驻在输入框上方，不随 turn_completed 消失；复用同步提问卡的推荐项、自由输入和 1–9 / Alt+↑ / Ctrl+Enter 快捷键。
 */
export function AsyncQuestionCard({
  sessionId,
  active,
  bounds,
  onSubmit,
  onDismiss,
  onEscape,
}: {
  sessionId: string
  active: ActiveAsyncQuestion
  bounds?: RefObject<HTMLElement | null>
  onSubmit: (text: string) => Promise<void>
  onDismiss: (itemId: string) => void
  onEscape?: () => void
}) {
  useI18n()
  const { itemId, questions } = active
  // 同一条目替换题面、选项、保密标记时也要从新表单开始。
  const form = JSON.stringify(questions)
  const dismiss = (): void => {
    forgetQuestion(sessionId, itemId, form)
    onDismiss(itemId)
  }
  const cardRef = useRef<HTMLElement>(null)
  const [sending, setSending] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)

  // 与同步审批一致：输入框里按 Alt+↑ 聚焦到提问卡第一个可交互控件
  useEffect(() => {
    const root = bounds?.current
    if (!root) return
    const onKey = (e: globalThis.KeyboardEvent): void => {
      if (
        isComposingKey(e) ||
        !e.altKey ||
        e.key !== 'ArrowUp' ||
        !(e.target as HTMLElement | null)?.closest?.('.composer-card')
      )
        return
      const target = cardRef.current?.querySelector<HTMLElement>('button:not(:disabled), input:not(:disabled)')
      if (!target) return
      e.preventDefault()
      target.focus()
    }
    root.addEventListener('keydown', onKey, true)
    return () => root.removeEventListener('keydown', onKey, true)
  }, [bounds, itemId])

  const mod = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl'
  const ctrlName = mod === '⌘' ? 'Meta' : 'Control'

  const sendAnswers = (picked: Record<string, string>): void => {
    const text = formatAsyncAnswer(questions, picked)
    if (!text || sending) return
    setSending(true)
    setFailure(null)
    void onSubmit(text)
      .then(() => {
        dismiss()
      })
      .catch((err: unknown) => {
        setSending(false)
        setFailure(err instanceof Error ? err.message : String(err))
      })
  }

  const onKeyDown = (e: KeyboardEvent<HTMLElement>): void => {
    if (sending || e.defaultPrevented || isComposingKey(e.nativeEvent)) return
    const target = e.target as HTMLElement
    const typing = isTypingTarget(target)
    const native = e.nativeEvent
    if (native.repeat && e.key === 'Enter' && !typing) {
      e.preventDefault()
      return
    }
    if (!typing && e.key === 'Escape' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
      e.preventDefault()
      onEscape?.()
      return
    }
    // 选项、翻页、提交在 QuestionPager 里（docs/ui/question-pager.md §4）
  }

  return (
    <div className="mb-3" data-async-questions>
      <section
        ref={cardRef}
        key={itemId}
        tabIndex={-1}
        aria-live="polite"
        aria-keyshortcuts={`${ctrlName}+Enter Escape`}
        onKeyDown={onKeyDown}
        data-async-question-card={itemId}
        className="pop-in shrink-0 rounded-xl border border-line-strong bg-surface shadow-menu outline-none"
      >
        <header className="flex items-center gap-2 px-4 pt-3.5 pb-2 text-ui font-medium text-fg">
          <MessageCircleQuestion size={16} strokeWidth={1.5} className="shrink-0 text-fg-secondary" />
          <span className="min-w-0 flex-1 truncate">{tr('codex.asyncQuestion.title')}</span>
          <span className="shrink-0 rounded-sm bg-subtle px-1.5 py-0.5 text-label font-normal text-fg-muted">
            {tr('codex.asyncQuestion.badge')}
          </span>
        </header>

        <QuestionPager
          key={JSON.stringify([sessionId, itemId, form])}
          resume={{ sessionId, itemId, form }}
          questions={questions}
          sending={sending}
          mod={mod}
          onSubmit={sendAnswers}
          onSkipAll={() => {
            dismiss()
            onEscape?.()
          }}
          notice={
            failure && (
              <p role="alert" className="px-4 pb-2 text-meta text-danger">
                {tr('session.live.ApprovalCard.sendFailed', { p0: translateMessage(failure) })}
              </p>
            )
          }
        />
      </section>
    </div>
  )
}
