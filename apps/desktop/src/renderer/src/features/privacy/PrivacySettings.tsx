// 设置 › 通用 › 直播隐私（docs/ui/stream-privacy.md）
import { useI18n } from '@/i18n/I18nProvider'
import { setPrivacy, usePrivacy } from '@/ui/privacy/store'
import { SettingGroup, SettingRow, Toggle } from '@/features/settings/SettingRow'
import { levelOf, PRIVACY_KINDS } from '../../../../shared/privacy'
import { PrivacyLevelPicker } from './PrivacyMenu'

export function PrivacySettings() {
  const { t } = useI18n()
  const state = usePrivacy()
  return (
    <div className="grid items-start gap-6 @min-[760px]:grid-cols-2">
      <div>
        <SettingGroup title={t('privacy.group')}>
          <SettingRow
            title={t('privacy.title')}
            description={t('privacy.desc')}
            control={<Toggle label={t('privacy.title')} checked={state.on} onChange={on => setPrivacy({ on })} />}
          />
          <SettingRow
            title={t('privacy.auto')}
            description={t('privacy.autoDesc')}
            control={<Toggle label={t('privacy.auto')} checked={state.auto} onChange={auto => setPrivacy({ auto })} />}
          />
          <SettingRow
            title={t('privacy.level')}
            description={t(levelOf(state.hide) ? 'privacy.levelDesc' : 'privacy.levelCustom')}
            control={<PrivacyLevelPicker />}
          />
          {(['secret', 'code'] as const).map(k => (
            <SettingRow
              key={k}
              title={t(`privacy.kind.${k}`)}
              description={t(`privacy.kind.${k}Desc`)}
              control={<span className="text-meta text-fg-muted">{t('privacy.always')}</span>}
            />
          ))}
        </SettingGroup>
      </div>
      <div>
        <SettingGroup title={t('privacy.items')}>
          {PRIVACY_KINDS.map(k => (
            <SettingRow
              key={k}
              title={t(`privacy.kind.${k}`)}
              description={t(`privacy.kind.${k}Desc`)}
              control={
                <Toggle
                  label={t(`privacy.kind.${k}`)}
                  checked={state.hide[k]}
                  onChange={on => setPrivacy({ hide: { [k]: on } })}
                />
              }
            />
          ))}
        </SettingGroup>
      </div>
    </div>
  )
}
