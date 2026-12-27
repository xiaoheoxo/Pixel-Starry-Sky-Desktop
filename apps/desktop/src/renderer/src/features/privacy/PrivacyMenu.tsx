// 顶栏的隐私模式按钮和菜单（docs/ui/stream-privacy.md）：没开时是一只眼睛，开着时是带字的胶囊，直播时一眼能确认
import { useState } from 'react'
import { Eye, EyeOff } from 'lucide-react'
import { Button, cn, Kbd, Popover, Segmented, Switch } from '@/ui'
import { useI18n } from '@/i18n/I18nProvider'
import { setPrivacy, usePrivacy } from '@/ui/privacy/store'
import { TOGGLE_PRIVACY, withShortcut } from '@/features/layout/shortcuts'
import { useSettings } from '@/features/settings/SettingsProvider'
import { requestSettingsRow } from '@/features/settings/settingsJump'
import { isHidden, levelHide, levelOf, type PrivacyLevel } from '../../../../shared/privacy'

export function PrivacyLevelPicker({ size }: { size?: 'sm' }) {
  const { t } = useI18n()
  const { hide } = usePrivacy()
  return (
    <Segmented<PrivacyLevel | ''>
      size={size}
      label={t('privacy.level')}
      options={[
        { value: 'standard', label: t('privacy.standard') },
        { value: 'strict', label: t('privacy.strict') },
      ]}
      value={levelOf(hide) ?? ''}
      onChange={level => level && setPrivacy({ hide: levelHide(level), allow: { terminal: false } })}
    />
  )
}

export function PrivacyMenu() {
  const { t } = useI18n()
  const state = usePrivacy()
  const settings = useSettings()
  const [open, setOpen] = useState(false)
  const label = withShortcut(t('privacy.title'), TOGGLE_PRIVACY)
  const allowed = (['terminal', 'browser'] as const).filter(k => state.on && state.allow[k] && state.hide[k])
  const Icon = state.on ? EyeOff : Eye
  return (
    <div className="no-drag relative mr-1.5 shrink-0">
      <button
        type="button"
        data-privacy-menu
        aria-label={label}
        title={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        onMouseDown={e => open && e.stopPropagation()}
        onClick={() => setOpen(v => !v)}
        className={cn(
          'press inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-meta',
          state.on ? 'bg-accent-soft font-medium text-accent-fg' : 'text-fg-muted hover:bg-hover hover:text-fg',
        )}
      >
        <Icon size={15} strokeWidth={1.5} />
        {state.on && <span className="whitespace-nowrap @max-[680px]:hidden">{t('privacy.title')}</span>}
      </button>
      <Popover
        open={open}
        onClose={() => setOpen(false)}
        align="end"
        role="dialog"
        aria-label={t('privacy.title')}
        className="w-80 p-3"
      >
        <div className="flex items-center justify-between gap-3">
          <span className="text-ui font-medium text-fg">{t('privacy.title')}</span>
          <Switch checked={state.on} label={t('privacy.title')} onChange={on => setPrivacy({ on })} />
        </div>
        <p className="mt-0.5 text-meta text-fg-muted">
          {state.live ? t('privacy.live', { app: state.live }) : t(state.on ? 'privacy.onHint' : 'privacy.offHint')}
        </p>
        <div className="my-3 border-t border-line-subtle" />
        <div className="flex items-center justify-between gap-3">
          <span className="text-ui text-fg">{t('privacy.level')}</span>
          <PrivacyLevelPicker size="sm" />
        </div>
        <p className="mt-1 text-meta text-fg-muted">
          {t(levelOf(state.hide) ? 'privacy.levelDesc' : 'privacy.levelCustom')}
        </p>
        {allowed.map(k => (
          <div key={k} className="mt-3 flex items-center justify-between gap-3">
            <span className="text-meta text-warn">
              {t(k === 'terminal' ? 'privacy.allowTerminal' : 'privacy.allowBrowser')}
            </span>
            <Button className="h-7 shrink-0 px-2 text-meta" onClick={() => setPrivacy({ allow: { [k]: false } })}>
              {t('privacy.hideAgain')}
            </Button>
          </div>
        ))}
        <div className="my-3 border-t border-line-subtle" />
        <div className="flex items-center justify-between">
          <Kbd>{TOGGLE_PRIVACY.label}</Kbd>
          <Button
            variant="ghost"
            className="h-7 px-2 text-meta"
            onClick={() => {
              setOpen(false)
              requestSettingsRow(t('privacy.title'))
              settings.openSettings('general')
            }}
          >
            {t('privacy.more')}
          </Button>
        </div>
      </Popover>
    </div>
  )
}

/** 刚自动打开、直播软件退出时右下角的提示；一直留着等用户处理（和反馈提示同一个位置，压在它上面） */
export function PrivacyNotice() {
  const { t } = useI18n()
  const { notice, on } = usePrivacy()
  if (!notice || !on) return null
  const found = notice.kind === 'found'
  const app = notice.app
  return (
    <div
      role="status"
      aria-live="polite"
      data-privacy-notice={notice.kind}
      className="fade-in fixed right-4 bottom-4 z-[91] w-[340px] max-w-[calc(100%-32px)] rounded-xl border border-line-card bg-popover p-3.5 text-fg shadow-menu"
    >
      <p className="text-ui font-medium">{found ? t('privacy.found') : t('privacy.gone', { app })}</p>
      <p className="mt-0.5 text-meta text-fg-secondary">
        {found ? t('privacy.foundDesc', { app }) : t('privacy.goneDesc')}
      </p>
      <div className="mt-2.5 flex items-center gap-2">
        <Button variant="primary" onClick={() => setPrivacy(found ? { notice: null } : { on: false })}>
          {t(found ? 'privacy.gotIt' : 'privacy.turnOff')}
        </Button>
        <Button variant="ghost" onClick={() => setPrivacy(found ? { on: false } : { notice: null })}>
          {t(found ? 'privacy.notNow' : 'privacy.keep')}
        </Button>
      </div>
    </div>
  )
}

/** 放行的终端 / 网页上面那一条：提醒观众看得到，点一下重新藏起来 */
export function PrivacyLiveBar({ topic }: { topic: 'terminal' | 'browser' }) {
  const { t } = useI18n()
  const state = usePrivacy()
  if (!state.on || !state.hide[topic] || isHidden(state, topic)) return null
  return (
    <div className="flex shrink-0 items-center gap-2 border-b border-line-layout py-0.5 pr-1 pl-3 text-meta text-warn">
      <span className="min-w-0 flex-1 truncate">
        {t(topic === 'terminal' ? 'privacy.allowTerminal' : 'privacy.allowBrowser')}
      </span>
      <Button variant="ghost" className="h-6 px-2 text-meta" onClick={() => setPrivacy({ allow: { [topic]: false } })}>
        {t('privacy.hideAgain')}
      </Button>
    </div>
  )
}
