// 自动修检查发出的消息（docs/ui/feature-gaps-batch2.md §4）：气泡顶上一个小标签「自动 · PR 检查没过」，和自己发的区分开。
// 哪些是自动发的由主进程记着（sessionStatus 状态里的 autofix.messages），不改消息条目，手机上看到的是普通消息
import { Wrench } from 'lucide-react'
import { useI18n } from '@/i18n/I18nProvider'
import { tr } from '@/i18n/core'
import { useSessionStatusValue } from '@/features/sidebar/useSessionStatus'
import { isAutofixMessage } from '../../../../../shared/types/session-status'

export function AutofixLabel({ itemId }: { itemId: string }) {
  useI18n()
  const auto = useSessionStatusValue(s => isAutofixMessage(s.autofix, itemId))
  if (!auto) return null
  return (
    <span data-autofix-source className="mb-1 flex items-center gap-1 text-label text-fg-faint">
      <Wrench size={12} strokeWidth={1.75} aria-hidden />
      {tr('prAutofix.label')}
    </span>
  )
}
