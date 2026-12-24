// 设置 › AI 辅助（docs/ui/settings-reorg.md §4）：AI 写提交信息、优化提示词（共用一条通道）和语音输入
import { Mic, FilePenLine } from 'lucide-react'
import { SettingsPanels } from './SettingsTabs'
import { tr } from '@/i18n/core'
import { useI18n } from '@/i18n/I18nProvider'
import { VoiceSettings } from '@/features/voice/VoiceSettings'
import { AiCommitSettings } from './models/AiCommitSettings'
import { SectionTitle, SettingGroup } from './SettingRow'

export function AssistSection() {
  useI18n()
  return (
    <section>
      <SectionTitle>{tr('settingsNav.assist')}</SectionTitle>
      <SettingsPanels
        items={[
          { id: 'settingsLayout.writing', icon: FilePenLine, content: <AiCommitSettings /> },
          {
            id: 'voice.settings.title',
            icon: Mic,
            content: (
              <SettingGroup>
                <VoiceSettings />
              </SettingGroup>
            ),
          },
        ]}
      />
    </section>
  )
}
