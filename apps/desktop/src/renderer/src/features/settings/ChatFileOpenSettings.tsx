import { useI18n } from '@/i18n/I18nProvider'
import { tr } from '../../i18n/core'
import { Segmented } from '@/ui'
import { setChatFileOpen, useChatFileOpen } from '@/features/files/chatFileOpen'
import type { ChatFileOpen } from '../../../../shared/systemOpen'
import { SettingRow } from './SettingRow'

/** 设置 › 对话：点对话里蓝色的文件，在侧栏打开、用电脑上的程序打开，还是按类型（docs/ui/panel-close-open-with.md ①） */
export function ChatFileOpenSettings() {
  useI18n()
  const value = useChatFileOpen()
  const options: { value: ChatFileOpen; label: string }[] = [
    { value: 'panel', label: tr('path.openPanel') },
    { value: 'system', label: tr('path.openSystem') },
    { value: 'type', label: tr('path.openType') },
  ]
  return (
    <SettingRow
      title={tr('path.openSetting')}
      description={tr('path.openSettingHint')}
      control={<Segmented label={tr('path.openSetting')} options={options} value={value} onChange={setChatFileOpen} />}
    />
  )
}
