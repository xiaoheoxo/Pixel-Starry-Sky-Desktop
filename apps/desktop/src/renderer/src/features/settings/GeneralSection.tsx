import { SlidersHorizontal, ShieldCheck } from 'lucide-react'
import { SettingsPanels } from './SettingsTabs'
import { Segmented, Switch } from '@/ui'
import { tr } from '@/i18n/core'
import { useI18n } from '@/i18n/I18nProvider'
import { LOCALE_OPTIONS, type Locale } from '../../../../shared/i18n/messages'
import { updateActions, useUpdateState } from '@/features/update/store'
import { useWhatsNew, whatsNewActions } from '@/features/update/whatsNew'
import { PrivacySettings } from '@/features/privacy/PrivacySettings'
import { CloseActionSettings } from './CloseActionSettings'
import { KeepAwakeSettings } from './KeepAwakeSettings'
import { SectionTitle, SettingGroup, SettingRow, Toggle } from './SettingRow'

export function GeneralSection() {
  useI18n()
  return (
    <section>
      <SectionTitle>{tr('settingsNav.general')}</SectionTitle>
      <SettingsPanels
        items={[
          { id: 'settingsLayout.preferences', icon: SlidersHorizontal, content: <GeneralPreferences /> },
          { id: 'privacy.group', icon: ShieldCheck, content: <PrivacySettings /> },
        ]}
      />
    </section>
  )
}

function GeneralPreferences() {
  const { locale, setLocale, t } = useI18n()
  const update = useUpdateState()
  const { muted } = useWhatsNew()
  return (
    <>
      <SettingGroup title={tr('settingsLayout.general.basic')}>
        <SettingRow
          title={tr('settings.SettingsDialog.interfaceLanguage')}
          description={tr('settings.SettingsDialog.chooseLanguageUsedBy')}
          control={
            <Segmented
              label={t('settings.SettingsDialog.interfaceLanguage')}
              options={LOCALE_OPTIONS}
              value={locale}
              onChange={value => setLocale(value as Locale)}
            />
          }
        />
        <CloseActionSettings />
        <KeepAwakeSettings />
      </SettingGroup>

      <SettingGroup title={tr('update.group')}>
        <SettingRow
          title={tr('whatsNew.setting')}
          description={tr('whatsNew.settingHint')}
          control={
            <Toggle label={tr('whatsNew.setting')} checked={!muted} onChange={on => whatsNewActions.setMuted(!on)} />
          }
        />
        {update && (
          <SettingRow
            title={tr('update.beta')}
            description={tr('update.betaHint')}
            control={
              <Switch
                checked={update.beta}
                disabled={update.status === 'unsupported'}
                label={tr('update.beta')}
                onChange={on => void updateActions.setBeta(on)}
              />
            }
          />
        )}
      </SettingGroup>
    </>
  )
}
