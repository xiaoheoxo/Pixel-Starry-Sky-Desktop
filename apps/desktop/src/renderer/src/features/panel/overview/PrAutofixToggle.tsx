// PR 卡片上的「这个 PR 不自动修」（docs/ui/feature-gaps-batch2.md §4）：设置 › 项目里开了自动修才显示，
// 旁边写自动修过几轮、到了上限写已停。开关存在主进程，改完主进程推一次状态
import { useState } from 'react'
import { useToast } from '@/ui'
import { useI18n } from '@/i18n/I18nProvider'
import { tr, translateMessage } from '@/i18n/core'
import { cleanIpcError } from '@/features/account/useStore'
import { useSessionStatusValue } from '@/features/sidebar/useSessionStatus'
import type { SessionPr } from '../../../../../shared/types/session-status'

export function PrAutofixToggle({ pr }: { pr: SessionPr }) {
  useI18n()
  const toast = useToast()
  const view = useSessionStatusValue(s => s.autofix)
  const [busy, setBusy] = useState(false)
  const api = window.pixelsky?.sessionStatus
  if (!api || !view?.enabled || pr.unknown || (pr.state !== 'open' && pr.state !== 'draft')) return null
  const key = pr.url.toLowerCase()
  const off = view.off.includes(key)
  const rounds = view.sent[key]?.length ?? 0
  const stopped = view.stopped.includes(key)
  const change = async (next: boolean): Promise<void> => {
    setBusy(true)
    try {
      await api.setAutofix({ url: pr.url, off: next })
    } catch (e) {
      toast(tr('prAutofix.saveFailed', { error: translateMessage(cleanIpcError(e, String(e))) }))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div data-overview-pr-autofix className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-1.5 pl-8 text-meta">
      <label className="flex cursor-pointer items-center gap-1.5 text-fg-muted">
        <input
          type="checkbox"
          checked={off}
          disabled={busy}
          onChange={e => void change(e.target.checked)}
          className="accent-accent"
        />
        {tr('prAutofix.prOff')}
      </label>
      {stopped ? (
        <span className="text-warn">{tr('prAutofix.stopped', { count: rounds })}</span>
      ) : rounds > 0 ? (
        <span className="text-fg-faint">{tr('prAutofix.rounds', { count: rounds })}</span>
      ) : null}
    </div>
  )
}
