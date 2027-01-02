import { useEffect, useState } from 'react'
import { useI18n } from '@/i18n/I18nProvider'
import { tr } from '../../../i18n/core'
// 错误卡片下面的一键按钮（docs/ui/source-switch.md §3.5）：只给最近一轮的错误，按错误类型和会话的额度来源给下一步。
// 按钮只发请求（features/engine/sourceActions.ts），切换额度来源的确认由同一会话的输入框负责。不会自动切换。
import type { NoticeError, SessionRecord } from '@pixelsky/protocol'
import { demoRetry, requestSourceAction, type SourceAction } from '@/features/engine'
import { isDemo } from '@/data'
import { useSettings } from '@/features/settings/SettingsProvider'
import { requestLogFocus } from '@/features/logs/focus'
import { requestFeedback } from '@/features/feedback/focus'
import { openAuthDialog } from '@/features/model-channels/authDialogStore'
import { accountName, switchAccount, useAccounts } from '@/features/model-channels/accountsStore'
import { actionsFor, classifyError, isRateLimited, loginActions, noticeActions, type LoginAction } from './errorKind'

/** 限流后「等 1 分钟后继续」等多久 */
export const RATE_LIMIT_WAIT_MS = 60_000

// 纯函数在 errorKind.ts（测试不用加载引擎）；侧栏悬停卡从这里取 actionsFor
export { actionsFor, noticeActions }

export const SOURCE_ACTION_LABEL: Record<SourceAction, string> = {
  get 'open-menu'() {
    return tr('session.live.NoticeActions.changeRoute')
  },
  get 'use-self'() {
    return tr('session.live.NoticeActions.continueWithOwnAccount')
  },
  get 'use-platform'() {
    return tr('session.live.NoticeActions.continueWithPlatform')
  },
  get 'open-account'() {
    return tr('session.live.NoticeActions.viewAccount')
  },
  get 'sign-in'() {
    return tr('session.live.NoticeActions.signInAgain')
  },
  get 'edit-provider'() {
    return tr('customApi.editEndpoint')
  },
  get retry() {
    return tr('session.live.NoticeActions.retry')
  },
  get 'compact-retry'() {
    return tr('session.live.NoticeActions.compactRetry')
  },
}

/** 卡片下面最后一个按钮「查看日志」：打开设置 › 日志，筛到这个会话这一轮（docs/ui/logging.md §3.2） */
export function NoticeActions({
  record,
  text,
  error,
  turnStart,
  retry = false,
  compact = false,
}: {
  record: SessionRecord
  text: string
  /** 引擎给的结构化报错信息（notice.error）；没有时按文字归类 */
  error?: NoticeError
  /** 引擎支持原生压缩（snapshot.flags.compactAvailable）：上下文超限时给「压缩后重试」 */
  compact?: boolean
  /** 给「重试」：会话空闲、队列也空着时（没发出去的消息在队列里有自己的重试） */
  retry?: boolean
  /** 这一轮用户消息的时间；没有时按十分钟前 */
  turnStart: number | null
}) {
  useI18n()
  const settings = useSettings()
  const kind = classifyError(text, error)
  const ownAuth = kind === 'auth' && !record.platform && !record.provider
  const accountEngine = ownAuth && (record.engine === 'claude' || record.engine === 'codex') ? record.engine : undefined
  const accounts = useAccounts(accountEngine)
  const logins = loginActions(kind, record, record.engine, accounts)
  const rateLimited = isRateLimited(text, error)
  const actions = noticeActions(kind, record, record.engine, {
    retry,
    compact,
    rateLimited,
  })
  // 登录好 / 换好账号后重发失败的那条（和「重试」一样）
  const resend = (): void => (isDemo ? demoRetry(record.id) : requestSourceAction(record.id, 'retry'))
  // 限流后等一会再发「继续」（docs/ui/upstream-429.md §2）：只在这张卡还在时等——用户自己发了消息（会话跑起来，卡片收掉）、
  // 切走会话就不等了。shortcut: 等待跟着卡片走，切回来要重新点；要跨会话记着时挪进 store
  const [waitUntil, setWaitUntil] = useState<number | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const waiting = waitUntil !== null && retry
  // 等的时候队列里进了消息（不再给「重试」）：不等了，免得队列跑完又补发一条「继续」
  useEffect(() => {
    if (!retry) setWaitUntil(null)
  }, [retry])
  useEffect(() => {
    if (!waiting) return
    const timer = setInterval(() => {
      const t = Date.now()
      setNow(t)
      if (t >= waitUntil) {
        setWaitUntil(null)
        resend()
      }
    }, 1000)
    return () => clearInterval(timer)
    // resend 只依赖 record.id
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting, waitUntil, record.id])
  const runLogin = (a: LoginAction): void => {
    if (!accountEngine) return
    if (a.kind === 'relogin')
      openAuthDialog(accountEngine === 'claude' ? 'claude' : 'chatgpt', { target: a.target, onDone: resend })
    else void switchAccount(accountEngine, a.account.id).then(resend, () => undefined)
  }
  const viewLogs = () => {
    requestLogFocus(record.id, turnStart ?? Date.now() - 10 * 60_000)
    settings.openSettings('logs')
  }
  // 反馈：预填报错文字、会话编号，日志取这一轮开始前 1 分钟起（docs/ui/feedback.md §2.5）
  const sendFeedback = () => {
    requestFeedback({
      type: 'bug',
      error: { text, sessionId: record.id, at: Date.now() },
      logsSince: (turnStart ?? Date.now() - 10 * 60_000) - 60_000,
    })
    settings.openSettings('feedback')
  }
  return (
    <div data-notice-actions className="mt-1.5 flex flex-wrap gap-1.5 pl-[27px]">
      {rateLimited && retry && (
        <button
          type="button"
          data-rate-limit-wait={waiting ? 'on' : 'off'}
          onClick={() => {
            const t = Date.now()
            setNow(t)
            setWaitUntil(waiting ? null : t + RATE_LIMIT_WAIT_MS)
          }}
          className="press h-7 rounded-md border border-accent bg-accent px-2.5 text-meta text-accent-on tabular-nums hover:opacity-90"
        >
          {waiting
            ? tr('rateLimit.waiting', { p0: Math.max(1, Math.ceil((waitUntil - now) / 1000)) })
            : tr('rateLimit.waitRetry')}
        </button>
      )}
      {logins.map(a => (
        <button
          key={a.kind}
          type="button"
          onClick={() => runLogin(a)}
          className={
            a.kind === 'relogin'
              ? 'press h-7 rounded-md border border-accent bg-accent px-2.5 text-meta text-accent-on hover:opacity-90'
              : 'press h-7 rounded-md border border-line bg-surface px-2.5 text-meta text-fg-secondary hover:bg-hover hover:text-fg'
          }
        >
          {a.kind === 'relogin'
            ? tr('session.live.NoticeActions.signInAgain')
            : tr('session.live.NoticeActions.switchAccount', { name: accountName(a.account) })}
        </button>
      ))}
      {actions.map(a => (
        <button
          key={a}
          type="button"
          onClick={() => (a === 'retry' && isDemo ? demoRetry(record.id) : requestSourceAction(record.id, a))}
          className="press h-7 rounded-md border border-line bg-surface px-2.5 text-meta text-fg-secondary hover:bg-hover hover:text-fg"
        >
          {SOURCE_ACTION_LABEL[a]}
        </button>
      ))}
      <button
        type="button"
        onClick={viewLogs}
        className="press h-7 rounded-md px-2.5 text-meta text-fg-muted hover:bg-hover hover:text-fg"
      >
        {tr('logs.viewLogs')}
      </button>
      <button
        type="button"
        onClick={sendFeedback}
        className="press h-7 rounded-md px-2.5 text-meta text-fg-muted hover:bg-hover hover:text-fg"
      >
        {tr('feedback.noticeAction')}
      </button>
    </div>
  )
}
