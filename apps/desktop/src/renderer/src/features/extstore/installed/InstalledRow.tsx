import type { ExtPackInfo, ExtStoreUpdate } from '@pixelsky/protocol'
import { packDescription } from '@pixelsky/protocol'
import { useState } from 'react'
import { ArrowDownToLine, Ellipsis, Info, Power, RefreshCw, Trash2 } from 'lucide-react'
import { Button, cn, IconButton, Popover, PopoverItem, Switch } from '@/ui'
import { useI18n } from '@/i18n/I18nProvider'
import { PackIcon, PackThemePreview } from '@/features/settings/extensions/PackList'
import { packTitle } from '@/features/settings/extensions/model'
import { ShadowedMark } from './InstalledBadges'
import { formatMonthDay, INSTALLED_KINDS, packVersion, rowState } from './installedModel'

export interface InstalledRowProps {
  pack: ExtPackInfo
  update: ExtStoreUpdate | undefined
  site: string | null
  /** 这一行正在装（更新 / 换回） */
  installing: boolean
  /** 有别的操作在跑：开关和按钮都不可点 */
  busy: boolean
  error?: string
  onReload(key: string): void
  onOpen(key: string): void
  onToggle(key: string, enabled: boolean): void
  onUpdate(pack: ExtPackInfo): void
  onRollback(pack: ExtPackInfo, version: string): void
  /** 点「卸载」：由页签弹确认框 */
  onUninstall(pack: ExtPackInfo): void
}

/** 同组的开关、更多操作始终对齐。停用、回退和更新状态优先显示。 */
export function InstalledRow(p: InstalledRowProps) {
  const { pack } = p
  const [open, setOpen] = useState(false)
  const { locale, t } = useI18n()
  const state = rowState(pack, p.update, p.site)
  const title = packTitle(pack, locale)
  const version = packVersion(pack)
  const line = state.line
  let status: React.ReactNode = pack.manifest ? packDescription(pack.manifest, locale) : null
  if (state.blocked) {
    status = (
      <span data-blocked className="text-danger">
        {t('extstore.installed.line.blocked', {
          reason: state.blocked.reason,
          date: formatMonthDay(state.blocked.at),
        })}
      </span>
    )
  } else if (state.shadowedBy) {
    status = <ShadowedMark by={state.shadowedBy} />
  } else if (line?.kind === 'available') {
    status = (
      <span className="text-warn">
        {t('extstore.installed.line.available', { from: line.from, latest: line.latest })}
      </span>
    )
  } else if (line?.kind === 'engineNeed') {
    status = <span className="text-warn">{t('extstore.installed.line.engineNeed', { need: line.need })}</span>
  } else if (line?.kind === 'otherSite') {
    status = <span>{t('extstore.installed.line.otherSite', { site: line.site })}</span>
  }
  const showVersion = version && !state.blocked && line?.kind !== 'available'
  const disabled = p.busy || p.installing
  const kind = INSTALLED_KINDS.find(key => pack.manifest?.contributes[key]?.length)
  const label =
    pack.manifest?.contributes.snippets?.length || kind === 'grammars'
      ? t('extensions.languageSupport')
      : kind && t(`extstore.installed.category.${kind}`)
  const view = () => p.onOpen(pack.key)
  const toggle = (on: boolean) => p.onToggle(pack.key, on)
  const choose = (fn: () => void) => () => {
    setOpen(false)
    fn()
  }
  return (
    <li
      data-pack-key={pack.key}
      data-tone={state.tone}
      className={cn(
        'relative grid min-h-[72px] grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-[18px] gap-y-1 py-3 pr-[13px] pl-[18px] hover:bg-hover @max-[600px]:grid-cols-[minmax(0,1fr)_auto] @max-[600px]:gap-x-2 @max-[600px]:px-3',
        'before:absolute before:inset-x-[18px] before:top-0 before:h-px before:bg-line-subtle first:before:hidden',
        state.tone === 'blocked' && 'bg-danger/10',
        state.tone === 'shadowed' && 'opacity-60',
      )}
    >
      <button
        type="button"
        onClick={view}
        title={title}
        className={cn(
          'no-drag flex min-w-0 items-center gap-3.5 text-left @max-[400px]:gap-2',
          !pack.enabled && !state.blocked && 'opacity-70',
        )}
      >
        <span className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-line-subtle shadow-xs">
          {pack.source === 'builtin' && pack.manifest?.contributes.uiThemes?.length ? (
            <PackThemePreview pack={pack} compact />
          ) : (
            <PackIcon pack={pack} size={30} />
          )}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-2">
            <span className="truncate text-[length:calc(14.5px*var(--font-scale,1))] font-medium text-fg">{title}</span>
            {showVersion && (
              <span className="max-w-[40%] truncate text-meta text-fg-muted tabular-nums @max-[400px]:hidden">
                v{version}
              </span>
            )}
          </span>
          <span
            className={cn('mt-1 block text-meta text-fg-muted', state.blocked ? 'break-words' : 'truncate')}
            title={typeof status === 'string' ? status : undefined}
          >
            {status}
          </span>
        </span>
      </button>
      <div className="flex min-w-[100px] items-center justify-center text-list text-fg-muted @max-[600px]:col-start-1 @max-[600px]:row-start-2 @max-[600px]:justify-start @max-[600px]:pl-12">
        {state.canUpdate ? (
          <Button
            variant="ghost"
            icon={ArrowDownToLine}
            className="text-accent-fg"
            disabled={disabled}
            onClick={() => p.onUpdate(pack)}
          >
            {p.installing ? t('extstore.installed.updating') : t('extstore.installed.update')}
          </Button>
        ) : state.rollbackTo ? (
          <Button disabled={disabled} onClick={() => p.onRollback(pack, state.rollbackTo!)}>
            {t('extstore.installed.rollback', { version: state.rollbackTo })}
          </Button>
        ) : !pack.enabled ? (
          t('plugins.disabled')
        ) : (
          <span className="@max-[600px]:hidden">{label}</span>
        )}
      </div>
      <div className="flex items-center gap-3 @max-[600px]:col-start-2 @max-[600px]:row-start-1 @max-[600px]:gap-1">
        <Switch
          checked={pack.enabled}
          disabled={disabled || state.switchDisabled}
          label={t('extensions.enable', { name: title })}
          onChange={toggle}
        />
        <div>
          <IconButton
            icon={Ellipsis}
            iconSize={18}
            label={t('extensions.moreFor', { name: title })}
            active={open}
            aria-haspopup="menu"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          />
          <Popover open={open} onClose={() => setOpen(false)} align="end" role="menu">
            <PopoverItem icon={<Info size={15} />} onClick={choose(view)}>
              {t('extensions.viewDetails')}
            </PopoverItem>
            {state.canUpdate && (
              <PopoverItem
                icon={<ArrowDownToLine size={15} />}
                disabled={disabled}
                onClick={choose(() => p.onUpdate(pack))}
              >
                {t('extstore.installed.update')}
                {line?.kind === 'available' && ' · v' + line.latest}
              </PopoverItem>
            )}
            <PopoverItem
              icon={<Power size={15} />}
              disabled={disabled || state.switchDisabled}
              onClick={choose(() => toggle(!pack.enabled))}
            >
              {t(pack.enabled ? 'extensions.detail.disable' : 'extensions.detail.enable')}
            </PopoverItem>
            {pack.source === 'folder' && (
              <PopoverItem
                icon={<RefreshCw size={15} />}
                disabled={disabled}
                onClick={choose(() => p.onReload(pack.key))}
              >
                {t('extensions.detail.reload')}
              </PopoverItem>
            )}
            {state.canUninstall && (
              <div className="mt-1 border-t border-line pt-1">
                <PopoverItem
                  icon={<Trash2 size={15} className="text-danger" />}
                  disabled={disabled}
                  onClick={choose(() => p.onUninstall(pack))}
                >
                  <span className="text-danger">
                    {t(pack.source === 'folder' ? 'extensions.detail.remove' : 'extstore.installed.uninstall')}
                  </span>
                </PopoverItem>
              </div>
            )}
          </Popover>
        </div>
      </div>
      {p.error && (
        <p role="alert" className="col-span-full pl-12 text-meta break-words text-danger">
          {p.error}
        </p>
      )}
    </li>
  )
}
