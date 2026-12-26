// 额度弹窗里每个账号一行（docs/ui/feature-gaps-batch3.md §1）：纯函数，QuotaAccounts 用
import { DEFAULT_ACCOUNT, type EngineAccount, type EngineAccountQuota, type EngineAccounts } from '@pixelsky/protocol'
import { tr } from '@/i18n/core'
import type { QuotaSource } from './quotaStore'
import { durationText } from './quotaModel'

/** 账号显示名：备注优先，其次邮箱（同 accountsStore.accountName） */
const accountName = (a: Pick<EngineAccount, 'label' | 'email' | 'id'>): string =>
  a.label || a.email || (a.id === DEFAULT_ACCOUNT ? '—' : a.id)

export interface AccountQuotaRow {
  id: string
  name: string
  tone: 'ok' | 'used' | 'off' | 'idle'
  text: string
}

/** 每个账号一行：已用取各窗口最大的；用满的按最晚恢复的窗口写多久后恢复 */
export function accountQuotaRows(
  list: Pick<EngineAccounts, 'current' | 'accounts'>,
  quotas: EngineAccountQuota[],
  now: number,
  source?: Pick<QuotaSource, 'accountId' | 'quota'>,
): AccountQuotaRow[] {
  return list.accounts.map((a: EngineAccount) => {
    const current = a.id === (source?.accountId ?? list.current)
    const q = current && source?.quota?.status === 'ok' ? source.quota : quotas.find(x => x.id === a.id)
    const name = accountName(a)
    if (a.status === 'expired') return { id: a.id, name, tone: 'off', text: tr('quota.accounts.expired') }
    const windows = q?.windows ?? []
    const used = q?.blocked
      ? 100
      : windows.length
        ? Math.round(Math.max(...windows.map(w => (w.rejected ? 100 : w.usedPercent))))
        : null
    const tag = current ? ` · ${tr('accounts.current')}` : ''
    if (used === null)
      return { id: a.id, name, tone: current ? 'ok' : 'idle', text: tr('quota.accounts.unknown') + tag }
    if (used >= 100) {
      const resets = windows
        .filter(w => w.rejected || w.usedPercent >= 100)
        .flatMap(w => (w.resetsAt && w.resetsAt > now ? [w.resetsAt] : []))
      const at = resets.length ? Math.max(...resets) : null
      return {
        id: a.id,
        name,
        tone: 'used',
        text:
          (at
            ? tr('quota.accounts.resetsIn', { used, time: durationText(at - now) })
            : tr('quota.accounts.used', { used })) + tag,
      }
    }
    return {
      id: a.id,
      name,
      tone: current ? 'ok' : 'idle',
      text: current ? tr('quota.accounts.current', { used }) : tr('quota.accounts.used', { used }),
    }
  })
}
