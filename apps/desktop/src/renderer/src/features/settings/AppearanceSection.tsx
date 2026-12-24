import { Check, Image, Monitor, Moon, Palette, PanelsTopLeft, Sparkles, Sun, Type, type LucideIcon } from 'lucide-react'
import { cn, Segmented } from '@/ui'
import { tr } from '@/i18n/core'
import { useI18n } from '@/i18n/I18nProvider'
import { BASE_COLORS } from '@/features/appearance/customThemeBase'
import { useCustomThemes } from '@/features/appearance/customTheme'
import { deriveVars, themeVars } from '@/features/appearance/customThemeCore'
import { DEFAULT_PALETTE } from '@/features/appearance/palettes'
import { PalettePreview } from './PalettePreview'
import { SectionTitle, SettingGroup, SettingRow } from './SettingRow'
import { SettingsPanels } from './SettingsTabs'
import { useTheme, type MotionPreference, type ThemePreference } from '@/features/appearance/ThemeProvider'
import { FontSettings } from './FontSettings'
import { AccentSettings } from './AccentSettings'
import { PaletteSettings } from './PaletteSettings'
import { MinimalModeSettings, WorkbenchFrameSettings } from './MinimalModeSettings'
import { ModeTransitionSettings } from './ModeTransitionSettings'
import { WallpaperSettings } from './WallpaperSettings'
import { GlassSettings } from './GlassSettings'
import type { PaneFocusMotion } from '@/features/appearance/paneFocusMotion'
import { FileIconThemeSettings } from './FileIconThemeSettings'
import { EditorThemeSettings } from './EditorThemeSettings'
import { SidebarLayoutEditor } from './SidebarLayoutEditor'
import { SidebarSettings } from './SidebarSettings'

const THEME_OPTIONS: Array<{ value: ThemePreference; label: string; icon: LucideIcon }> = [
  {
    value: 'light',
    get label() {
      return tr('settings.SettingsDialog.light')
    },
    icon: Sun,
  },
  {
    value: 'dark',
    get label() {
      return tr('settings.SettingsDialog.dark')
    },
    icon: Moon,
  },
  {
    value: 'system',
    get label() {
      return tr('settings.SettingsDialog.system')
    },
    icon: Monitor,
  },
]

const MOTION_OPTIONS: Array<{ value: MotionPreference; label: string }> = [
  {
    value: 'on',
    get label() {
      return tr('settings.SettingsDialog.alwaysOn')
    },
  },
  {
    value: 'system',
    get label() {
      return tr('settings.SettingsDialog.system')
    },
  },
  {
    value: 'off',
    get label() {
      return tr('settings.motion.off')
    },
  },
]

const PANE_FOCUS_OPTIONS: Array<{ value: PaneFocusMotion; label: string }> = [
  {
    value: 'flash',
    get label() {
      return tr('settings.SettingsDialog.highlight')
    },
  },
  {
    value: 'slide',
    get label() {
      return tr('settings.SettingsDialog.slide')
    },
  },
  {
    value: 'none',
    get label() {
      return tr('settings.SettingsDialog.none')
    },
  },
]

function ThemeModeSetting() {
  const { preference, setPreference } = useTheme()
  const { themes, extThemes, activeId } = useCustomThemes()
  const active = [...themes, ...extThemes].find(theme => theme.id === activeId)
  const colors = (mode: 'light' | 'dark') =>
    active ? themeVars(active, mode) : deriveVars(BASE_COLORS[DEFAULT_PALETTE][mode], mode)
  const light = colors('light')
  const dark = colors('dark')

  return (
    <SettingRow
      title={tr('settings.searchIndex.theme')}
      description={tr('settings.SettingsDialog.whenFollowingSystemTheme')}
    >
      <div className="grid grid-cols-3 gap-3 @max-[480px]:gap-1.5">
        {THEME_OPTIONS.map(({ value, label, icon: Icon }) => (
          <button
            type="button"
            key={value}
            aria-pressed={preference === value}
            onClick={() => setPreference(value)}
            className={cn(
              'min-w-0 rounded-lg border p-2 text-left transition-colors @max-[480px]:p-1',
              preference === value
                ? 'border-accent-line bg-accent-soft/45 text-accent-fg'
                : 'border-line-subtle text-fg-secondary hover:bg-hover',
            )}
          >
            <div className="relative">
              <PalettePreview vars={value === 'dark' ? dark : light} />
              {value === 'system' && (
                <div className="absolute inset-0 [clip-path:inset(0_0_0_50%)]">
                  <PalettePreview vars={dark} />
                </div>
              )}
            </div>
            <div className="mt-2 flex items-center gap-2 px-1 pb-0.5 text-meta font-medium @max-[480px]:gap-1">
              <Icon size={14} className="@max-[480px]:hidden" />
              {label}
              {preference === value && <Check size={14} className="ml-auto shrink-0" />}
            </div>
          </button>
        ))}
      </div>
    </SettingRow>
  )
}

function MotionSettings() {
  useI18n()
  const { motion, setMotion, systemReducedMotion, paneFocusMotion, setPaneFocusMotion } = useTheme()
  const motionDisabled = motion === 'off' || (motion === 'system' && systemReducedMotion)
  return (
    <SettingGroup anchorId="motion">
      <SettingRow
        title={tr('settings.searchIndex.motion')}
        description={tr('settings.SettingsDialog.animationsForSidebarAnd')}
        hint={
          systemReducedMotion
            ? motion === 'on'
              ? tr('settings.SettingsDialog.systemAnimationsAreDisabled')
              : motion === 'system'
                ? tr('settings.SettingsDialog.systemAnimationsAreDisabled2')
                : undefined
            : undefined
        }
        control={
          <Segmented
            label={tr('settings.searchIndex.motion')}
            options={MOTION_OPTIONS}
            value={motion}
            onChange={setMotion}
          />
        }
      />

      <SettingRow
        title={tr('settings.searchIndex.paneSwitching')}
        description={tr('settings.SettingsDialog.highlightBrieflyLightsUp')}
        hint={
          motionDisabled
            ? tr('settings.SettingsDialog.motionIsDisabledPane')
            : tr('settings.SettingsDialog.onlyAffectsFocusChanges')
        }
        control={
          <Segmented
            label={tr('settings.searchIndex.paneSwitching')}
            options={PANE_FOCUS_OPTIONS}
            value={paneFocusMotion}
            onChange={setPaneFocusMotion}
            disabled={motionDisabled}
          />
        }
      />
      <ModeTransitionSettings />
    </SettingGroup>
  )
}

export function AppearanceSection() {
  useI18n()
  return (
    <section>
      <SectionTitle>{tr('settings.SettingsDialog.appearance')}</SectionTitle>
      <SettingsPanels
        items={[
          {
            id: 'settingsLayout.anchor.theme',
            icon: Palette,
            content: (
              <SettingGroup anchorId="theme">
                <ThemeModeSetting />
                <AccentSettings />
                <PaletteSettings />
                <FileIconThemeSettings />
                <EditorThemeSettings />
              </SettingGroup>
            ),
          },
          {
            id: 'settingsLayout.layout',
            icon: PanelsTopLeft,
            content: (
              <div className="grid items-start gap-6 @min-[760px]:grid-cols-2">
                <div>
                  <SettingGroup title={tr('settingsLayout.workbench')}>
                    <MinimalModeSettings />
                    <WorkbenchFrameSettings />
                  </SettingGroup>
                  <SidebarSettings />
                </div>
                <div>
                  <SettingGroup title={tr('sidebar.layout.title')}>
                    <div className="p-4">
                      <p className="mb-3 text-meta text-fg-secondary">{tr('settingsLayout.iconHint')}</p>
                      <SidebarLayoutEditor />
                      <details className="mt-3 text-meta text-fg-muted">
                        <summary className="cursor-pointer hover:text-fg">{tr('settingsLayout.iconHelp')}</summary>
                        <p className="mt-2">{tr('sidebar.layout.description')}</p>
                      </details>
                    </div>
                  </SettingGroup>
                </div>
              </div>
            ),
          },
          {
            id: 'settingsLayout.anchor.fonts',
            icon: Type,
            content: (
              <SettingGroup anchorId="fonts">
                <FontSettings />
              </SettingGroup>
            ),
          },
          {
            id: 'settingsLayout.anchor.wallpaper',
            icon: Image,
            content: (
              <SettingGroup anchorId="wallpaper">
                <WallpaperSettings />
                <GlassSettings />
              </SettingGroup>
            ),
          },
          { id: 'settingsLayout.anchor.motion', icon: Sparkles, content: <MotionSettings /> },
        ]}
      />
    </section>
  )
}
