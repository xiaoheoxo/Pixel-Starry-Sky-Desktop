// 额度弹窗里每个账号的已用和恢复时间（docs/ui/feature-gaps-batch3.md §1，样稿 feature-gaps/account.html「switch-safe」）：
// 这个引擎有两个以上订阅账号时，在弹窗底部列出来：用完的写几时恢复，当前的写「当前」，登出的写「已登出」
import { useEffect } from 'react'
import { tr } from '@/i18n/core'
import { useI18n } from '@/i18n/I18nProvider'
import { cn } from '@/ui'
import { loadAccountsQuota, useAccounts, useAccountsQuota } from '@/features/model-channels/accountsStore'
import type { QuotaSource } from './quotaStore'
import { accountQuotaRows, type AccountQuotaRow } from './quotaAccountsModel'

const DOT: Record<AccountQuotaRow['tone'], string> = {
  ok: 'bg-success',
  used: 'bg-danger',
  off: 'bg-fg-faint',
  idle: 'bg-line-strong',
}

export function QuotaAccounts({
  engine,
  now,
  source,
}: {
  engine: 'codex' | 'claude'
  now: number
  source: QuotaSource
}) {
  useI18n()
  const list = useAccounts(engine)
  const quotas = useAccountsQuota(engine)
  const many = (list?.accounts.length ?? 0) > 1
  useEffect(() => {
    if (many) void loadAccountsQuota(engine)
  }, [engine, many])
  if (!list || !many) return null
  return (
    <div data-quota-accounts className="mt-2.5 border-t border-line px-0.5 pt-2">
      <p className="mb-1 text-label text-fg-faint">{tr('quota.accounts.title')}</p>
      <ul className="flex flex-col gap-1 text-meta">
        {accountQuotaRows(list, quotas, now, source).map(r => (
          <li key={r.id} className="flex min-w-0 items-center gap-2">
            <i aria-hidden className={cn('size-1.5 shrink-0 rounded-full', DOT[r.tone])} />
            <span className="min-w-0 flex-1 truncate text-fg-secondary" title={r.name}>
              {r.name}
            </span>
            <span className={cn('shrink-0 tabular-nums', r.tone === 'off' ? 'text-danger' : 'text-fg-muted')}>
              {r.text}
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}
