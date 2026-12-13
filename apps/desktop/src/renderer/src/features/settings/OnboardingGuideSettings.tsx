import { useI18n } from '@/i18n/I18nProvider'
import { tr } from '@/i18n/core'
import { Button } from '@/ui'
import { useSettings } from './SettingsProvider'
import { SettingRow } from './SettingRow'
import { runMainAction } from './windowBridge'

/** 设置 › 对话 › 提示：把新手指导再走一遍（docs/ui/onboarding-guide.md §1） */
export function OnboardingGuideSettings() {
  useI18n()
  const { closeSettings } = useSettings()
  return (
    <SettingRow
      title={tr('onboarding.guide.settingTitle')}
      description={tr('onboarding.guide.settingDesc')}
      control={
        <div className="flex shrink-0 items-center gap-2">
          <Button
            className="h-7 px-2.5 text-meta"
            onClick={() => {
              // 设置在独立窗口里时由主窗口打开（docs/ui/settings-window.md §3.4）
              closeSettings()
              runMainAction({ kind: 'openGuide' })
            }}
          >
            {tr('onboarding.guide.reopen')}
          </Button>
          {/* 工作台的分步引导（docs/ui/feature-gaps-batch4.md §2） */}
          <Button
            className="h-7 px-2.5 text-meta"
            onClick={() => {
              closeSettings()
              runMainAction({ kind: 'openTour' })
            }}
          >
            {tr('onboarding.tour.reopen')}
          </Button>
        </div>
      }
    />
  )
}
