// 「没换成账号」提示的文字（docs/ui/feature-gaps-batch3.md §1）：纯函数，提示条和测试用
import type { NoticeAccountsBlocked } from '@pixelsky/protocol'
import { tr } from '@/i18n/core'
import { clockText } from '@/features/session/quota/quotaModel'

/** 「没换成账号」的文字（docs/ui/feature-gaps-batch3.md §1）：每个账号为什么不行；恢复时间过了就不写 */
export function blockedNoticeText(b: NoticeAccountsBlocked, now: number): string {
  const parts = b.accounts.map(a =>
    a.reason === 'expired'
      ? tr('accounts.blocked.expired', { name: a.name })
      : a.reason === 'error'
        ? tr('accounts.blocked.error', { name: a.name })
        : a.resetsAt !== null && a.resetsAt > now
          ? tr('accounts.blocked.usedUntil', { name: a.name, time: clockText(a.resetsAt) })
          : tr('accounts.blocked.used', { name: a.name }),
  )
  return tr('accounts.blocked.text', { count: b.accounts.length, list: parts.join(tr('accounts.blocked.join')) })
}
