import { useState } from 'react'
import { History, Keyboard, MessagesSquare, Bell } from 'lucide-react'
import { SettingsPanels } from './SettingsTabs'
import { tr, translateMessage } from '@/i18n/core'
import { useI18n } from '@/i18n/I18nProvider'
import { Switch } from '@/ui'
import { setAutoVisuals, useEngineState } from '@/features/engine/store'
import { CacheMissSettings } from './CacheMissSettings'
import { setBrowserPillVisible, useBrowserPillVisible } from './browserPillVisibility'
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
import { SectionTitle, SettingGroup, SettingRow } from './SettingRow'
import { StopBackgroundAgentsSettings } from './StopBackgroundAgentsSettings'
import { SubagentViewSettings } from './SubagentViewSettings'
import { TurnRailSettings } from './TurnRailSettings'

function AutoVisualsSetting() {
  useI18n()
  const enabled = useEngineState(s => s.autoVisuals)
  const [error, setError] = useState<string | null>(null)
  const title = tr('settingsChat.autoVisuals')
  return (
    <SettingRow
      title={title}
      description={error ? translateMessage(error) : tr('settingsChat.autoVisualsHint')}
      control={
        <Switch
          label={title}
          checked={enabled ?? true}
          disabled={enabled === null}
          onChange={value => {
            setError(null)
            void setAutoVisuals(value).catch(e => setError((e as Error).message))
          }}
        />
      }
    />
  )
}

function BrowserPillSetting() {
  useI18n()
  const visible = useBrowserPillVisible()
  const title = tr('terminal.pills.settingTitle')
  return (
    <SettingRow
      title={title}
      description={tr('terminal.pills.settingHint')}
      control={<Switch label={title} checked={visible} onChange={setBrowserPillVisible} />}
    />
  )
}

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
                <AutoVisualsSetting />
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
                  <BrowserPillSetting />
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
