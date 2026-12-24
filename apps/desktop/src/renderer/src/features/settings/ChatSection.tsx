import { History, Keyboard, MessagesSquare, Bell } from 'lucide-react'
import { SettingsPanels } from './SettingsTabs'
import { tr } from '@/i18n/core'
import { useI18n } from '@/i18n/I18nProvider'
import { CacheMissSettings } from './CacheMissSettings'
import { ChatFileOpenSettings } from './ChatFileOpenSettings'
import { ComposerAutoHeightSettings } from './ComposerAutoHeightSettings'
import { ComposerStyleSettings } from './ComposerStyleSettings'
import { FeatureTipsSettings } from './FeatureTipsSettings'
import { FullAccessStripSettings } from './FullAccessStripSettings'
import { LongConversationSettings } from './LongConversationSettings'
import { NewTaskViewSettings } from './NewTaskViewSettings'
import { MessageActionsSettings, MessageTimeSettings } from './MessageActionsSettings'
import { OlderFoldSettings } from './OlderFoldSettings'
import { OnboardingGuideSettings } from './OnboardingGuideSettings'
import { PortTipSettings } from './PortTipSettings'
import { QuotaDisplaySettings } from './QuotaDisplaySettings'
import { ReplyStatsSettings } from './ReplyStatsSettings'
import { SectionTitle, SettingGroup } from './SettingRow'
import { StopBackgroundAgentsSettings } from './StopBackgroundAgentsSettings'
import { SubagentViewSettings } from './SubagentViewSettings'
import { TurnRailSettings } from './TurnRailSettings'

export function ChatSection() {
  useI18n()
  return (
    <section>
      <SectionTitle>{tr('settingsNav.chat')}</SectionTitle>

      <SettingsPanels
        items={[
          {
            id: 'settingsChat.composer',
            icon: Keyboard,
            content: (
              <>
                <SettingGroup>
                  <NewTaskViewSettings />
                  <ComposerStyleSettings />
                  <ComposerAutoHeightSettings />
                </SettingGroup>
                <SettingGroup title={tr('settingsChat.inputTools')}>
                  <QuotaDisplaySettings />
                  <FullAccessStripSettings />
                </SettingGroup>
              </>
            ),
          },
          {
            id: 'settingsChat.messages',
            icon: MessagesSquare,
            content: (
              <SettingGroup>
                <ReplyStatsSettings />
                <MessageTimeSettings />
                <MessageActionsSettings />
                <ChatFileOpenSettings />
              </SettingGroup>
            ),
          },
          {
            id: 'settingsChat.long',
            icon: History,
            content: (
              <SettingGroup>
                <LongConversationSettings />
                <OlderFoldSettings />
                <TurnRailSettings />
              </SettingGroup>
            ),
          },
          {
            id: 'settingsChat.activity',
            icon: Bell,
            content: (
              <>
                <SettingGroup title={tr('settingsChat.running')}>
                  <SubagentViewSettings />
                  <StopBackgroundAgentsSettings />
                </SettingGroup>
                <SettingGroup title={tr('settingsChat.tips')}>
                  <CacheMissSettings />
                  <PortTipSettings />
                  <FeatureTipsSettings />
                  <OnboardingGuideSettings />
                </SettingGroup>
              </>
            ),
          },
        ]}
      />
    </section>
  )
}
