import { useRef, useState } from 'react'
import { SettingsPanels } from './SettingsTabs'
import { requestSettingsRow } from './settingsJump'
import { Minus, Plus, RefreshCw, Terminal, TextCursor } from 'lucide-react'
import { useI18n } from '@/i18n/I18nProvider'
import { Select, Button, Segmented, cn } from '@/ui'
import { ConfirmDialog } from '@/ui/ConfirmDialog'
import {
  terminalProfile,
  removeTerminalProfile,
  refreshTerminals,
  terminalSetDefault,
  terminalSetEncoding,
  useTerminalStore,
} from '@/features/terminal/store'
import { SectionTitle, SettingGroup, SettingRow, Toggle } from './SettingRow'
import {
  CURSOR_CHOICES,
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  SCROLLBACK_CHOICES,
  setTerminalCursor,
  setTerminalFontSize,
  setTerminalScreenReader,
  setTerminalScrollback,
  useTerminalPrefs,
  zoomedFontSize,
  type CursorChoice,
  type ScrollbackChoice,
} from '@/features/terminal/prefs'
import { useSettings } from './SettingsProvider'
import type { TerminalEncoding, TerminalProfile } from '../../../../shared/types/terminal'
import { isDemo } from '@/data'
import { tr, translateMessage } from '@/i18n/core'
import { useMachines } from '@/features/machines/store'
import { useUnsavedCheck } from './unsavedEdits'

/** 没单独设字号时，终端跟着界面字号（终端区域是 text-list，变量是 calc，要量一个元素才拿得到像素），从这里起加减 */
function uiFontSize(): number {
  const probe = document.createElement('span')
  probe.className = 'text-list'
  document.body.append(probe)
  const size = parseFloat(getComputedStyle(probe).fontSize)
  probe.remove()
  return Math.round(size) || 13
}

/** 光标样式、字号、回滚行数、读屏支持（本机设置，SSH 机器上的终端也用） */
function TerminalViewPrefs() {
  const { t } = useI18n()
  const prefs = useTerminalPrefs()
  const step = (by: 1 | -1): void => setTerminalFontSize(zoomedFontSize(prefs.fontSize ?? uiFontSize(), by))
  const stepButton =
    'flex size-7 items-center justify-center text-fg-muted hover:bg-hover hover:text-fg disabled:opacity-40 disabled:hover:bg-transparent'
  return (
    <>
      <SettingRow
        title={t('terminal.cursor')}
        description={t('terminal.cursorHint')}
        control={
          <Segmented<CursorChoice>
            label={t('terminal.cursor')}
            value={prefs.cursor}
            options={CURSOR_CHOICES.map(value => ({ value, label: t(`terminal.cursor.${value}`) }))}
            onChange={setTerminalCursor}
          />
        }
      />
      <SettingRow
        title={t('terminal.fontSize')}
        description={t('terminal.fontSizeHint')}
        control={
          <span className="flex items-center gap-2">
            <span className="flex items-center overflow-hidden rounded-md border border-line">
              <button
                type="button"
                aria-label={t('terminal.fontSmaller')}
                title={t('terminal.fontSmaller')}
                disabled={(prefs.fontSize ?? FONT_SIZE_MAX) <= FONT_SIZE_MIN}
                onClick={() => step(-1)}
                className={stepButton}
              >
                <Minus size={14} strokeWidth={1.75} />
              </button>
              <output
                aria-live="polite"
                className="min-w-[5.5em] border-x border-line px-2 text-center text-meta leading-7 tabular-nums"
              >
                {prefs.fontSize ? t('terminal.fontSizePx', { n: prefs.fontSize }) : t('terminal.fontFollow')}
              </output>
              <button
                type="button"
                aria-label={t('terminal.fontLarger')}
                title={t('terminal.fontLarger')}
                disabled={(prefs.fontSize ?? FONT_SIZE_MIN) >= FONT_SIZE_MAX}
                onClick={() => step(1)}
                className={stepButton}
              >
                <Plus size={14} strokeWidth={1.75} />
              </button>
            </span>
            {prefs.fontSize !== null && (
              <Button className="h-7 px-2.5 text-meta" onClick={() => setTerminalFontSize(null)}>
                {t('terminal.fontFollow')}
              </Button>
            )}
          </span>
        }
      />
      <SettingRow
        title={t('terminal.scrollback')}
        description={t('terminal.scrollbackHint')}
        control={
          <Select<ScrollbackChoice>
            label={t('terminal.scrollback')}
            value={prefs.scrollback}
            fitContent
            options={SCROLLBACK_CHOICES.map(n => ({ value: n, label: t('terminal.scrollbackLines', { n }) }))}
            onChange={setTerminalScrollback}
          />
        }
      />
      <SettingRow
        title={t('terminal.screenReader')}
        description={t('terminal.screenReaderHint')}
        control={
          <Toggle label={t('terminal.screenReader')} checked={prefs.screenReader} onChange={setTerminalScreenReader} />
        }
      />
    </>
  )
}

export function TerminalSection() {
  const machines = useMachines()
  const { t } = useI18n(),
    state = useTerminalStore(),
    settings = useSettings()
  const [editing, setEditing] = useState<{ id?: string; label: string; command: string; args: string } | null>(null)
  const [confirm, setConfirm] = useState<string | 'reset' | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<string | null>(null)
  const run = async (fn: () => Promise<unknown>, done?: () => void): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await fn()
      done?.()
    } catch (cause) {
      setError(translateMessage(cause instanceof Error ? cause.message : String(cause)))
    } finally {
      setBusy(false)
    }
  }
  const origin = useRef('')
  useUnsavedCheck(() => editing !== null && JSON.stringify(editing) !== origin.current)
  const edit = (p?: TerminalProfile): void => {
    setError(null)
    const next = p
      ? { id: p.id, label: p.label, command: p.command, args: JSON.stringify(p.args) }
      : { label: '', command: '', args: '[]' }
    origin.current = JSON.stringify(next)
    setEditing(next)
  }
  const save = (): void => {
    if (!editing) return
    void run(
      async () => {
        let args: unknown
        try {
          args = JSON.parse(editing.args)
        } catch {
          throw new Error(t('terminal.profileArgsError'))
        }
        if (!Array.isArray(args) || args.some(a => typeof a !== 'string'))
          throw new Error(t('terminal.profileArgsError'))
        await terminalProfile({ ...editing, args })
      },
      () => setEditing(null),
    )
  }
  if (machines.currentId !== 'local')
    return (
      <section>
        <SectionTitle>{t('settingsNav.terminal')}</SectionTitle>
        <p className="mb-4 text-meta text-fg-muted">{t('SSH_SHELL_MANAGED_REMOTELY')}</p>
        <SettingGroup title={tr('settingsLayout.terminal.behavior')}>
          <TerminalViewPrefs />
        </SettingGroup>
      </section>
    )
  const shell = (
    <>
      <SettingGroup
        title={tr('settingsLayout.terminal.behavior')}
        action={
          <Button
            icon={RefreshCw}
            className="h-7 px-2.5 text-meta"
            disabled={busy}
            onClick={() => void run(() => refreshTerminals(true))}
          >
            {t('terminal.detect')}
          </Button>
        }
      >
        <SettingRow
          title={t('terminal.defaultShell')}
          description={t('terminal.directoryHint')}
          control={
            <Select
              label={t('terminal.defaultShell')}
              value={state.defaultProfileId}
              fitContent
              options={state.profiles.map(p => ({
                value: p.id,
                label: p.label,
                disabled: !p.available,
                description: p.available ? undefined : t('terminal.notDetected'),
              }))}
              disabled={busy}
              onChange={id => void run(() => terminalSetDefault(id))}
            />
          }
        />
        {state.encoding && (
          <SettingRow
            title={t('terminal.encoding')}
            description={t('terminal.encodingHint')}
            control={
              <Select<TerminalEncoding>
                label={t('terminal.encoding')}
                value={state.encoding}
                fitContent
                options={[
                  { value: 'utf8', label: t('terminal.encodingUtf8') },
                  {
                    value: 'system',
                    label: t('terminal.encodingSystem'),
                    description: t('terminal.encodingSystemHint'),
                  },
                ]}
                disabled={busy}
                onChange={encoding => void run(() => terminalSetEncoding(encoding))}
              />
            }
          />
        )}
      </SettingGroup>

      <SettingGroup
        title={tr('settingsLayout.terminal.profiles')}
        action={
          <div className="flex flex-wrap items-center gap-1.5">
            <Button icon={Plus} className="h-7 px-2.5 text-meta" disabled={busy} onClick={() => edit()}>
              {t('terminal.custom')}
            </Button>
            <Button className="h-7 px-2.5 text-meta" disabled={busy} onClick={() => setConfirm('reset')}>
              {t('terminal.reset')}
            </Button>
          </div>
        }
      >
        {state.profiles.map(p => (
          <div
            key={p.id}
            className={cn('relative px-5 py-3.5 first:[&>.terminal-row-divider]:hidden', !p.available && 'opacity-70')}
          >
            <span
              aria-hidden
              className="terminal-row-divider pointer-events-none absolute top-0 right-5 left-5 h-px bg-line-subtle/55"
            />
            <div className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate text-ui font-medium text-fg">{p.label}</span>
              {p.id === state.defaultProfileId && (
                <span className="rounded-full bg-accent-soft px-2 py-0.5 text-label font-medium text-accent-fg">
                  {tr('openWith.default')}
                </span>
              )}
              {!p.available && <span className="text-label text-warn">{t('terminal.unavailable')}</span>}
              {p.custom && (
                <>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => edit(p)}
                    className="text-meta text-accent-fg hover:underline"
                  >
                    {t('terminal.edit')}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setConfirm(p.id)
                      setError(null)
                    }}
                    className="text-meta text-danger hover:underline"
                  >
                    {t('terminal.remove')}
                  </button>
                </>
              )}
            </div>
            <p title={p.command} className="mt-0.5 truncate font-mono text-meta text-fg-muted">
              {p.command} {p.args.join(' ')}
            </p>
          </div>
        ))}
      </SettingGroup>
    </>
  )
  const view = (
    <SettingGroup
      title={t('terminal.settings')}
      action={
        <Button
          className="h-7 px-2.5 text-meta"
          onClick={() => {
            requestSettingsRow(t('settings.FontSettings.codeFont'))
            settings.openSettings('appearance')
          }}
        >
          {t('terminal.fonts')}
        </Button>
      }
    >
      <TerminalViewPrefs />
    </SettingGroup>
  )
  return (
    <section>
      <SectionTitle>{t('settingsNav.terminal')}</SectionTitle>
      {error && !editing && !confirm && (
        <p role="alert" className="mb-6 text-meta text-danger">
          {error}
        </p>
      )}
      <SettingsPanels
        items={[
          { id: 'settingsLayout.shell', icon: Terminal, content: shell },
          { id: 'settingsLayout.terminal.view', icon: TextCursor, content: view },
        ]}
      />
      {editing && (
        <ConfirmDialog
          title={t('terminal.custom')}
          confirmLabel={t('terminal.save')}
          cancelLabel={t('terminal.cancel')}
          busy={busy}
          error={error}
          focusInput
          dirty={JSON.stringify(editing) !== origin.current}
          onConfirm={save}
          onCancel={() => setEditing(null)}
          description={
            <div className="space-y-3">
              {(['label', 'command', 'args'] as const).map(field => (
                <label key={field} className="block text-meta">
                  {t(
                    field === 'label'
                      ? 'terminal.profileName'
                      : field === 'command'
                        ? 'terminal.profileCommand'
                        : 'terminal.profileArgs',
                  )}
                  <input
                    value={editing[field]}
                    onChange={e => setEditing({ ...editing, [field]: e.target.value })}
                    className="mt-1 w-full rounded-md border border-line bg-surface px-2 py-2 text-ui text-fg outline-none focus:border-accent"
                  />
                </label>
              ))}
              {!isDemo && (
                <Button
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      const path = await window.pixelsky!.terminal.chooseProgram()
                      if (path) setEditing(v => (v ? { ...v, command: path } : v))
                    })
                  }
                >
                  {t('terminal.profileChoose')}
                </Button>
              )}
            </div>
          }
        />
      )}
      {confirm && (
        <ConfirmDialog
          title={t(confirm === 'reset' ? 'terminal.reset' : 'terminal.remove')}
          description={t('terminal.resetHint')}
          confirmLabel={t('terminal.remove')}
          cancelLabel={t('terminal.cancel')}
          busy={busy}
          error={error}
          danger
          onConfirm={() =>
            void run(
              () => removeTerminalProfile(confirm === 'reset' ? undefined : confirm),
              () => setConfirm(null),
            )
          }
          onCancel={() => setConfirm(null)}
        />
      )}
    </section>
  )
}
