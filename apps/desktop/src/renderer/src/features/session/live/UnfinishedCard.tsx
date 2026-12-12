import { useMemo, useState } from 'react'
import { ListTodo } from 'lucide-react'
import type { Item, PlanLeft } from '@pixelsky/protocol'
import { useI18n } from '@/i18n/I18nProvider'
import { tr, translateMessage } from '../../../i18n/core'
import { Button } from '@/ui'

/** 卡片上最多列几条没做的步骤 */
const SHOW_STEPS = 4

/**
 * 「没做完」卡（docs/ui/session-stall.md §3）：一轮正常结束、计划还有没勾完的步骤时放在对话末尾（「下一步」框的位置）。
 * 「接着做」替用户发一句话；「算做完了」本机记下，卡片和侧栏标记一起去掉
 */
export function UnfinishedCard({
  plan,
  items,
  onContinue,
  onDismiss,
}: {
  plan: PlanLeft
  items: readonly Item[]
  onContinue: (text: string) => Promise<void>
  onDismiss: () => void
}) {
  useI18n()
  const [sending, setSending] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  // 没做的步骤从对话里那份待办取（记录里只有个数和下一步）；找不到就只写个数
  const rest = useMemo(() => {
    const todo = items.findLast(i => i.id === plan.itemId)
    return todo?.kind === 'todo' ? todo.steps.filter(s => s.status !== 'completed').map(s => s.text.trim()) : []
  }, [items, plan.itemId])
  const go = (): void => {
    if (sending) return
    setSending(true)
    setFailure(null)
    void onContinue(tr('session.unfinished.continueText')).catch((err: unknown) => {
      setSending(false)
      setFailure(err instanceof Error ? err.message : String(err))
    })
  }
  return (
    <section
      aria-live="polite"
      data-unfinished={plan.itemId}
      className="conversation-message pop-in rounded-xl border border-line-card bg-surface px-4 py-3"
    >
      <div className="flex items-center gap-1.5 text-list font-medium text-fg">
        <ListTodo size={15} strokeWidth={1.5} className="shrink-0 text-warn" />
        {tr('session.unfinished.title', { n: plan.left })}
      </div>
      {rest.length > 0 ? (
        <ul className="mt-1.5 space-y-0.5 text-meta text-fg-secondary">
          {rest.slice(0, SHOW_STEPS).map((text, i) => (
            <li key={i} className="flex min-w-0 items-baseline gap-1.5">
              <span aria-hidden className="text-fg-faint">
                ○
              </span>
              <span className="min-w-0 truncate" title={text}>
                {text}
              </span>
            </li>
          ))}
          {rest.length > SHOW_STEPS && (
            <li className="text-fg-faint">{tr('session.unfinished.more', { n: rest.length - SHOW_STEPS })}</li>
          )}
        </ul>
      ) : (
        plan.next && <p className="mt-1 truncate text-meta text-fg-secondary">{plan.next}</p>
      )}
      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        <Button variant="primary" disabled={sending} className="disabled:opacity-50" onClick={go}>
          {tr('session.unfinished.continue')}
        </Button>
        <Button variant="ghost" disabled={sending} onClick={onDismiss}>
          {tr('session.unfinished.done')}
        </Button>
      </div>
      {failure && (
        <p role="alert" className="mt-2 text-meta text-danger">
          {tr('session.live.ApprovalCard.sendFailed', { p0: translateMessage(failure) })}
        </p>
      )}
    </section>
  )
}
