// CVP 账号的小标（docs/ui/cvp-badge-mockup.html 极简版）：输入框模型按钮旁、侧栏会话行、账号页当前账号。
// 认法见 cvpModel.ts
import { Shield, ShieldCheck } from 'lucide-react'
import { tr } from '@/i18n/core'
import { useI18n } from '@/i18n/I18nProvider'
import { useEngineState } from '@/features/engine'
import { useLoadedCatalog } from '@/features/engine/catalog'
import { offersMythos, usesClaudeAccount } from './cvpModel'

export { offersMythos, usesClaudeAccount }

export function CvpBadge({ full = false }: { full?: boolean }) {
  useI18n()
  return (
    <span
      data-cvp
      title={tr('cvp.title')}
      className="inline-flex h-[18px] shrink-0 items-center gap-1 rounded-full border border-accent/35 pr-1.5 pl-1 text-label leading-none font-semibold text-accent-fg"
    >
      <ShieldCheck size={11} strokeWidth={2} />
      {tr(full ? 'cvp.verified' : 'cvp.badge')}
    </span>
  )
}

/** 侧栏会话行：一个灰色小盾牌。只读已经取到的模型表，不为它单独去取 */
export function SessionCvpMark({ sessionId }: { sessionId: string }) {
  useI18n()
  const own = useEngineState(s => {
    const record = s.sessions.find(x => x.record.id === sessionId)?.record
    return !!record && usesClaudeAccount(record)
  })
  const cvp = offersMythos(useLoadedCatalog('claude'))
  if (!own || !cvp) return null
  return (
    <span data-cvp="mark" title={tr('cvp.title')} className="shrink-0 text-fg-faint">
      <Shield size={12} strokeWidth={1.75} />
    </span>
  )
}
