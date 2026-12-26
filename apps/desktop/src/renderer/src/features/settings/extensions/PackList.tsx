import { useEffect, useState } from 'react'
import type { ExtPackInfo } from '@pixelsky/protocol'
import { useI18n } from '@/i18n/I18nProvider'
import { tr } from '@/i18n/core'
import { extThemeId, parseExtTheme, themeVars, type ExtThemeEntry } from '@/features/appearance/customThemeCore'
import { PalettePreview } from '../PalettePreview'
import { packAssetUrl, readPackJson } from '@/features/extpacks/store'
import { packTitle } from './model'
import { PackBadge } from './PackBadge'

/**
 * 扩展图标：清单里的 icon，没有就用名字首字母。
 * 商店目录里的扩展还没装、没有 pack，传 src（pixelsky-ext://store-icon/…）和 name；图片加载失败也退回首字母
 */
export function PackIcon({
  pack,
  size = 32,
  src,
  name,
}: {
  pack?: ExtPackInfo
  size?: number
  src?: string
  name?: string
}) {
  const { locale } = useI18n()
  const [failed, setFailed] = useState<string | null>(null)
  const icon = pack?.manifest?.icon
  const style = { width: size, height: size }
  const url = src ?? (pack && icon && pack.status !== 'error' ? packAssetUrl(pack.key, icon) : undefined)
  if (url && failed !== url) {
    return (
      <img
        src={url}
        alt=""
        draggable={false}
        className="shrink-0 rounded-md"
        style={style}
        onError={() => setFailed(url)}
      />
    )
  }
  const title = name ?? (pack ? packTitle(pack, locale) : '')
  return (
    <span
      aria-hidden
      style={style}
      className="flex shrink-0 items-center justify-center rounded-md bg-avatar text-ui font-medium text-avatar-fg"
    >
      {/* 跳过开头的符号：「.env 文件支持」显示 E 而不是「.」 */}
      {(title.match(/[\p{L}\p{N}]/u)?.[0] ?? '?').toUpperCase()}
    </span>
  )
}

export function PackStatus({ pack }: { pack: ExtPackInfo }) {
  const { t } = useI18n()
  if (pack.status === 'error') return <PackBadge tone="danger">{t('extensions.status.error')}</PackBadge>
  if (pack.status === 'warning') {
    const n = pack.issues.filter(i => i.severity === 'warning').length
    return <PackBadge tone="warn">{tr('extensions.status.warnings', { n })}</PackBadge>
  }
  return null
}

/** 读扩展实际提供的主题，停用后也能预览。与外观页共用按扩展修订号缓存的 JSON。 */
export function PackThemePreview({ pack, compact = false }: { pack: ExtPackInfo; compact?: boolean }) {
  const { t } = useI18n()
  const item = pack.manifest?.contributes.uiThemes?.[0]
  const [theme, setTheme] = useState<ExtThemeEntry | null>(null)
  useEffect(() => {
    setTheme(null)
    if (!item || pack.status === 'error') return
    let active = true
    void readPackJson(pack.key, item.path)
      .then(file => {
        if (active) setTheme(parseExtTheme(extThemeId(pack.id ?? pack.key, item.id), item.label, file))
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [pack.key, pack.id, pack.revision, pack.status, item])
  if (!theme) return compact ? <PackIcon pack={pack} size={30} /> : null
  const modes = ['light', 'dark'] as const
  if (compact)
    return (
      <span aria-hidden className="flex size-full overflow-hidden" data-theme-swatch>
        {modes.map(mode => {
          const colors = theme[mode]
          return (
            <span
              key={mode}
              style={{ background: colors['bg-app'], color: colors['theme-accent'], borderColor: colors['bg-sidebar'] }}
              className="flex flex-1 flex-col justify-center gap-1 border-l-[3px] px-0.5"
            >
              <span className="h-1 rounded-sm bg-current" />
              <span className="h-0.5 w-3/4 rounded-sm" style={{ background: colors.text }} />
            </span>
          )
        })}
      </span>
    )
  return (
    <div className="mt-4 grid grid-cols-2 gap-3">
      {modes.map(mode => (
        <div key={mode} className="min-w-0 text-meta text-fg-muted">
          <PalettePreview vars={themeVars(theme, mode)} glass={!!theme.glass} />
          {t(`settings.SettingsDialog.${mode}`)}
        </div>
      ))}
    </div>
  )
}
