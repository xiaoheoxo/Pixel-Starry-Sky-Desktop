// 服务方换了模型的提醒（docs/ui/feature-gaps-batch3.md §3，样稿 feature-gaps/account.html「model-swap」）：
// 文字按 notice.swap 拼（界面语言），右边「设置」打开 设置 › 模型与额度
import { USAGE_ACCOUNT_PIXELSKY, type NoticeModelSwap } from '@pixelsky/protocol'
import { tr } from '@/i18n/core'
import { useI18n } from '@/i18n/I18nProvider'
import { useSettings } from '@/features/settings/SettingsProvider'

export function modelSwapNoticeText(swap: NoticeModelSwap): string {
  const source =
    swap.source === USAGE_ACCOUNT_PIXELSKY
      ? tr('modelSwap.sourcePlatform')
      : tr('modelSwap.sourceCustom', { name: swap.source })
  const text = tr('modelSwap.notice', { requested: swap.requested, actual: swap.actual, source })
  return swap.stopped ? `${text} ${tr('modelSwap.stopped')}` : text
}

export function ModelSwapSettingsLink() {
  useI18n()
  const settings = useSettings()
  return (
    <button
      type="button"
      data-model-swap-settings
      onClick={() => settings.openSettings('models')}
      className="press shrink-0 text-meta text-accent-fg hover:underline"
    >
      {tr('accounts.notice.settings')}
    </button>
  )
}
