// 系统通知调度（docs/ui/notifications.md §3–§4）：监听所有机器的引擎事件，按偏好决定是否让主进程弹出。
// 窗口级挂载一次，不渲染任何内容；演示模式不工作。
import { useEffect, useRef } from 'react'
import { tr, translateMessage } from '../../i18n/core'
import { getEngineState, isViewingSession, subscribeEngine } from '@/features/engine/store'
import { OPEN_SESSION_EVENT } from '@/features/engine/openRequests'
import { getNotificationPrefs, useNotificationPrefs } from '@/features/settings/notifications'
import { useSettings } from '@/features/settings/SettingsProvider'
import { recovered } from '@/features/recovery/recovered'
import { requestFeedback } from '@/features/feedback/focus'
import { threadOfNotification } from '@/features/feedback/logic'
import { getPage, setPage } from '@/features/layout/page'
import { channelActions, getChannels, selectedChannel } from '@/features/channels/store'
import { channelNotice, taskOfNotice } from '@/features/channels/channelNotice'
import {
  BACKGROUND_SETTLE_MS,
  backgroundChange,
  chimes,
  createDeliveryState,
  decide,
  isQuiet,
  newlyStopped,
  notificationFor,
  recoveredIntents,
  settledIntent,
  type NotificationIntent,
} from './policy'
import { ring } from './sounds'
import { CHECK_EVERY_MS, markReminderSent, quotaReminderFor, sentReminders } from './quotaReminder'
import { resetClock } from '@/features/session/quota/quotaModel'
import type { SessionStatusState } from '../../../../shared/types/session-status'

const QUOTA_NAMES = { claude: 'Claude', chatgpt: 'ChatGPT', google: 'Antigravity' } as const
/** 额度推送很频繁（每轮对话都有）：由它触发的检查至少隔这么久 */
const QUOTA_EVENT_GAP_MS = 5 * 60_000

const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text)

function payload(
  intent: NotificationIntent,
  summary: boolean,
  count: number,
): { title: string; body: string; sessionId: string | null } {
  if (summary)
    return { title: tr('notifications.title'), body: tr('notifications.body.summary', { count }), sessionId: null }
  const record = getEngineState().sessions.find(s => s.record.id === intent.sessionId)?.record
  const title = clip(record?.title || tr('notifications.title'), 120)
  const detail = intent.detail ? clip(translateMessage(intent.detail).replace(/\s+/g, ' ').trim(), 120) : ''
  const body =
    intent.kind === 'completed'
      ? intent.planLeft
        ? tr('session.unfinished.notify', { n: intent.planLeft })
        : tr('notifications.body.completed')
      : intent.kind === 'failed'
        ? detail
          ? tr('notifications.body.failedWith', { error: detail })
          : tr('notifications.failed.title')
        : detail
          ? tr('notifications.body.waitingWith', { detail })
          : tr('notifications.waiting.title')
  return { title, body: clip(body, 300), sessionId: intent.sessionId }
}

export function NotificationDispatcher() {
  // 托盘菜单显示「勿扰 1 小时」还是「结束勿扰」（docs/ui/tray.md §2.2）
  const { dndUntil } = useNotificationPrefs()
  const { openSettings } = useSettings()
  const openSettingsRef = useRef(openSettings)
  openSettingsRef.current = openSettings
  useEffect(() => {
    if (!window.pixelsky?.demo) window.pixelsky?.tray?.reportDnd(dndUntil)
  }, [dndUntil])
  useEffect(() => {
    const bridge = window.pixelsky
    if (!bridge || bridge.demo) return
    const state = createDeliveryState()
    const deliver = (intent: NotificationIntent) => {
      const prefs = getNotificationPrefs()
      // 频道派出去的活：按频道的说法写，点开回到频道里那张卡（docs/ui/channels-local-ai.md §3.1 #12）
      const channels = getChannels()
      const record = getEngineState().sessions.find(s => s.record.id === intent.sessionId)?.record
      const detail = intent.detail ? translateMessage(intent.detail) : ''
      const channel = channelNotice(intent, detail, channels, record?.title ?? null)
      // 这个频道调成了不提醒 / 只提醒要我处理的：会话自己的提醒也不发（同一件事）
      if (channel?.muted) return
      const viewingChannel =
        !!channel && getPage() === 'channels' && selectedChannel(channels)?.id === channel.channelId
      const decision = decide(
        intent,
        {
          prefs,
          focused: document.hasFocus(),
          viewing: isViewingSession(intent.sessionId) || viewingChannel,
          now: Date.now(),
        },
        state,
      )
      if (!decision.show) {
        if (chimes(decision, prefs)) ring(prefs, intent.kind, false)
        return
      }
      const content =
        channel && !decision.summary
          ? { title: channel.title, body: channel.body, sessionId: intent.sessionId }
          : payload(intent, decision.summary, state.recent.length)
      void bridge.notifications
        .show({
          id: decision.summary ? `summary-${Date.now()}` : (channel?.id ?? intent.dedupeKey),
          ...content,
          sound: ring(prefs, intent.kind, true),
          attention: intent.kind === 'waiting',
        })
        .catch(() => {})
    }
    // 后台子智能体跑完后引擎通常马上接着开一轮，那一轮结束时提醒；一直没接着干就补一条（docs/ui/notifications.md §7）
    const settling = new Map<string, ReturnType<typeof setTimeout>>()
    const summaryOf = (id: string) => getEngineState().sessions.find(s => s.record.id === id)
    const offEvents = bridge.engine.onEvent(event => {
      const bg = backgroundChange(event, id => summaryOf(id)?.state === 'idle')
      if (bg) {
        clearTimeout(settling.get(bg.sessionId))
        settling.delete(bg.sessionId)
        if (bg.change === 'settled')
          settling.set(
            bg.sessionId,
            setTimeout(() => {
              settling.delete(bg.sessionId)
              const s = summaryOf(bg.sessionId)
              if (s?.state === 'idle' && !s.background) deliver(settledIntent(bg.sessionId, Date.now()))
            }, BACKGROUND_SETTLE_MS),
          )
      }
      const intent = notificationFor(event)
      if (intent) deliver(intent)
    })
    // Dot 在两轮之间发来的新消息（docs/ui/dot-optimize.md §7 #3）：走「任务完成」的开关、勿扰、前台规则，点开回到那个对话
    const offDot = bridge.dotChat?.onChange?.(({ notice }) => {
      if (!notice) return
      const prefs = getNotificationPrefs()
      const decision = decide(
        {
          kind: 'completed',
          sessionId: notice.sessionId,
          dedupeKey: `dot:${notice.key}:${notice.messageId}`,
          detail: null,
        },
        {
          prefs,
          focused: document.hasFocus(),
          viewing: isViewingSession(notice.sessionId),
          now: Date.now(),
        },
        state,
      )
      if (!decision.show) {
        if (chimes(decision, prefs)) ring(prefs, 'completed', false)
        return
      }
      const preview = notice.preview.replace(/\s+/g, ' ').trim()
      void bridge.notifications
        .show({
          id: `dot-${notice.key}`,
          title: clip(notice.name, 120),
          body: clip(preview || tr('dot.newMessage'), 300),
          sessionId: notice.sessionId,
          sound: ring(prefs, 'completed', true),
          attention: false,
        })
        .catch(() => {})
    })
    // PR 自动修检查到了轮数上限（docs/ui/feature-gaps-batch2.md §4）：走「出错」的开关、勿扰、前台规则，点开回到那个对话
    let stopped: ReadonlySet<string> | null = null
    const onStatus = (status: SessionStatusState): void => {
      const prefs = getNotificationPrefs()
      for (const n of newlyStopped(stopped, status)) {
        const decision = decide(
          { kind: 'failed', sessionId: n.sessionId, dedupeKey: `pr-autofix:${n.url}`, detail: null },
          { prefs, focused: document.hasFocus(), viewing: isViewingSession(n.sessionId), now: Date.now() },
          state,
        )
        if (!decision.show) {
          if (chimes(decision, prefs)) ring(prefs, 'failed', false)
          continue
        }
        void bridge.notifications
          .show({
            id: `pr-autofix-${n.number}`,
            title: tr('prAutofix.stoppedTitle', { number: n.number }),
            body: tr('prAutofix.stoppedBody', { count: n.rounds }),
            sessionId: n.sessionId,
            sound: ring(prefs, 'failed', true),
            attention: false,
          })
          .catch(() => {})
      }
      stopped = new Set(status.autofix?.stopped ?? [])
    }
    const offStatus = bridge.sessionStatus?.onChange(onStatus)
    void bridge.sessionStatus?.get().then(
      s => void (stopped ??= new Set(s.autofix?.stopped ?? [])),
      () => {},
    )
    // 崩溃后重新加载：恢复期间丢掉的审批请求，等会话列表到了补一次（只补一次）
    let offRecovered: (() => void) | undefined
    if (recovered) {
      const catchUp = () => {
        if (!getEngineState().ready) return
        offRecovered?.()
        for (const intent of recoveredIntents(getEngineState().sessions)) deliver(intent)
      }
      offRecovered = subscribeEngine(catchUp)
      catchUp()
    }
    // 点击通知：主进程已经把窗口带到前台，这里打开对应会话（会自动切换机器、切回工作台）
    const offClicks = bridge.notifications.onClick(({ id, sessionId }) => {
      // 团队回复了反馈：打开设置 › 反馈 › 那一条（docs/ui/feedback.md §2.5）
      const threadId = threadOfNotification(id)
      if (threadId) {
        requestFeedback({ threadId })
        openSettingsRef.current('feedback')
        return
      }
      // 频道任务的提醒：回到频道，定位到那张卡
      const task = taskOfNotice(id)
      if (task) {
        setPage('channels')
        void channelActions.focusMessage(task.channelId, task.taskId)
        return
      }
      if (sessionId) window.dispatchEvent(new CustomEvent(OPEN_SESSION_EVENT, { detail: { sessionId } }))
    })
    return () => {
      offEvents()
      offDot?.()
      offStatus?.()
      offRecovered?.()
      offClicks()
      for (const timer of settling.values()) clearTimeout(timer)
    }
  }, [])
  // 周额度快恢复、还剩很多时提醒一次（docs/magpie-learn.md 第 2 条）：只读主进程缓存的快照，不发请求
  useEffect(() => {
    const bridge = window.pixelsky
    if (!bridge || bridge.demo || !bridge.quota) return
    let busy = false
    let last = 0
    const check = async (): Promise<void> => {
      if (busy) return
      busy = true
      last = Date.now()
      try {
        for (const provider of ['claude', 'chatgpt', 'google'] as const) {
          const prefs = getNotificationPrefs()
          const now = Date.now()
          // 勿扰时先不提醒、也不记下：下次检查再说
          if (!prefs.quotaReminder || isQuiet(prefs, new Date(now))) return
          const quota = await bridge.quota.get(provider).catch(() => null)
          const due = quota ? quotaReminderFor(quota, now) : null
          if (!due || sentReminders().includes(due.key)) continue
          markReminderSent(due.key)
          const body = tr('notifications.quotaReminder.body', {
            name: QUOTA_NAMES[provider],
            when: resetClock(due.resetsAt, now),
            left: due.left,
          })
          if (document.hasFocus()) void import('@/features/panes/store').then(m => m.notify(body))
          else
            void bridge.notifications
              .show({
                id: `quota-${due.key}`,
                title: tr('notifications.quotaReminder.title'),
                body: clip(body, 300),
                sessionId: null,
                sound: ring(prefs, 'completed', true),
                attention: false,
              })
              .catch(() => {})
        }
      } finally {
        busy = false
      }
    }
    const first = setTimeout(() => void check(), 60_000)
    const timer = setInterval(() => void check(), CHECK_EVERY_MS)
    const off = bridge.quota.onChange(() => {
      if (Date.now() - last >= QUOTA_EVENT_GAP_MS) void check()
    })
    return () => {
      clearTimeout(first)
      clearInterval(timer)
      off()
    }
  }, [])
  return null
}
