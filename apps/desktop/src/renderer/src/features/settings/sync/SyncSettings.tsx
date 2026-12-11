import { useEffect, useState } from 'react'
import { Check, RefreshCw } from 'lucide-react'
import { useI18n } from '@/i18n/I18nProvider'
import { tr, translateMessage } from '../../../i18n/core'
import { Button, Switch, cn } from '@/ui'
import { CardZone, OptionGrid } from '../SettingRow'
import { SYNC_CATEGORIES, type SyncCategory } from './registry'
import { setSyncPrefs, syncNow, useSyncPrefs, useSyncStatus } from './engine'

const CATEGORY_LABEL: Record<SyncCategory, () => string> = {
  appearance: () => tr('settings.sync.appearance'),
  display: () => tr('settings.sync.display'),
  notifications: () => tr('settings.sync.notifications'),
  keybindings: () => tr('settings.sync.keybindings'),
  platform: () => tr('settings.sync.platform'),
  engine: () => tr('settings.sync.engine'),
}

function ago(at: number, now: number): string {
  const s = Math.max(0, Math.round((now - at) / 1000))
  if (s < 60) return tr('settings.sync.justNow')
  const m = Math.round(s / 60)
  return m < 60 ? tr('settings.sync.minutesAgo', { p0: m }) : tr('settings.sync.hoursAgo', { p0: Math.round(m / 60) })
}

/** 设置 › 账号里的「设置云同步」（docs/ui/settings-sync.md §5.3），登录后显示 */
export function SyncSettings() {
  useI18n()
  const prefs = useSyncPrefs()
  const status = useSyncStatus()
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(t)
  }, [])
  // 演示模式也显示（同步本身不跑，见 engine.ts）
  if (!window.pixelsky?.settingsSync) return null
  // 主开关一行（同 SettingRow），下面「同步内容」选项分区（开关在前、文字在后），最后卡脚放状态和「立即同步」
  return (
    <div data-setting-title="设置云同步" className="overflow-hidden rounded-xl bg-surface shadow-sm">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 px-5 py-3.5">
        <div className="min-w-0 flex-[1_1_16em]">
          <div className="text-ui font-medium text-fg">{tr('settings.sync.title')}</div>
          <p className="mt-0.5 text-meta text-fg-muted">{tr('settings.sync.description')}</p>
        </div>
        <div className="ml-auto">
          <Switch
            checked={prefs.enabled}
            label={tr('settings.sync.title')}
            onChange={enabled => setSyncPrefs({ enabled })}
          />
        </div>
      </div>
      {prefs.enabled && (
        <>
          <CardZone>
            <OptionGrid>
              {SYNC_CATEGORIES.map(c => (
                <label key={c} className="flex min-w-0 cursor-pointer items-center gap-2 text-list text-fg-secondary">
                  <Switch
                    size="sm"
                    checked={!prefs.off.includes(c)}
                    label={CATEGORY_LABEL[c]()}
                    onChange={on => setSyncPrefs({ off: on ? prefs.off.filter(x => x !== c) : [...prefs.off, c] })}
                  />
                  <span className="min-w-0">{CATEGORY_LABEL[c]()}</span>
                </label>
              ))}
            </OptionGrid>
          </CardZone>
          <CardZone className="flex flex-wrap items-center justify-between gap-2 py-3">
            <span
              className={cn('flex items-center gap-1.5 text-meta', status.error ? 'text-danger' : 'text-fg-muted')}
              role="status"
            >
              {/* 同步过且没出错：前面一个 ✓，不只靠文字 */}
              {!status.syncing && !status.error && status.lastSyncAt && (
                <Check size={13} strokeWidth={2} className="shrink-0 text-accent-fg" />
              )}
              {status.syncing
                ? tr('settings.sync.syncing')
                : status.error
                  ? translateMessage(status.error)
                  : status.lastSyncAt
                    ? tr('settings.sync.lastSync', { p0: ago(status.lastSyncAt, now) })
                    : tr('settings.sync.notYet')}
            </span>
            <Button
              variant="outline"
              icon={RefreshCw}
              className="h-7 px-2.5 text-meta"
              disabled={status.syncing}
              onClick={() => void syncNow()}
            >
              {tr('settings.sync.now')}
            </Button>
          </CardZone>
        </>
      )}
    </div>
  )
}
