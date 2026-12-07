import { useI18n } from '@/i18n/I18nProvider'
import { tr } from '../../i18n/core'
import { SettingRow, Toggle } from './SettingRow'
import { setComposerAutoHeight, useComposerAutoHeight } from '@/features/session/composerAutoHeight'

/** 设置 › 对话 › 输入框：输入框高度跟不跟着内容变 */
export function ComposerAutoHeightSettings() {
  useI18n()
  const on = useComposerAutoHeight()
  return (
    <SettingRow
      title={tr('composer.autoHeightSetting.title')}
      description={tr('composer.autoHeightSetting.desc')}
      control={<Toggle label={tr('composer.autoHeightSetting.title')} checked={on} onChange={setComposerAutoHeight} />}
    />
  )
}
