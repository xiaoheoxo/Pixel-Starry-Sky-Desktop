import { useEffect, useRef, useState, type RefObject } from 'react'
import { EyeOff, ShieldCheck } from 'lucide-react'
import type { Terminal } from '@xterm/xterm'
import { useI18n } from '@/i18n/I18nProvider'
import { Button } from '@/ui/Button'
import { PrivacyBlur } from '@/ui/privacy/PrivacyCover'
import { usePrivacy } from '@/ui/privacy/store'
import { setTuiHidden, useTuiHidden } from './store'
import { tuiPrivacyMode } from './tuiPrivacy'
import { mountTuiMirror, type TuiStatus } from './tuiMirror'

export function useTuiPrivacy(id: string, session: boolean, remote: boolean, instance: RefObject<Terminal | null>) {
  const { t } = useI18n()
  const privacy = usePrivacy()
  const manual = useTuiHidden(id)
  const mode = session ? tuiPrivacyMode(privacy, remote) : 'open'
  const mirror = useRef<HTMLDivElement>(null)
  const [status, setStatus] = useState<TuiStatus>('unsafe')
  const masked = mode === 'masked' && !manual
  const fileLabel = t('privacy.tui.file')
  useEffect(() => {
    if (!masked || !instance.current || !mirror.current) return
    return mountTuiMirror(instance.current, mirror.current, fileLabel, setStatus)
  }, [masked, instance, id, fileLabel])

  if (mode === 'open') return null
  const showing = masked && typeof status === 'number'
  const restore = mode === 'masked' && manual
  const explanation =
    mode === 'covered'
      ? 'privacy.tui.covered'
      : manual
        ? 'privacy.cover.terminalDesc'
        : status === 'code'
          ? 'privacy.tui.code'
          : 'privacy.tui.unsafe'
  return {
    banner: (
      <div className="flex min-w-0 flex-1 items-center gap-1.5 text-accent-fg" title={t('privacy.tui.hint')}>
        {showing ? (
          <ShieldCheck className="shrink-0" size={15} strokeWidth={1.5} />
        ) : (
          <EyeOff className="shrink-0" size={15} strokeWidth={1.5} />
        )}
        <span className="min-w-0 flex-1 truncate">
          {showing ? t('privacy.tui.count', { n: status }) : t('privacy.cover.terminal')}
        </span>
        {showing && (
          <button
            type="button"
            className="press flex shrink-0 items-center gap-1 rounded px-1.5 text-fg-secondary hover:bg-hover hover:text-fg"
            onClick={() => setTuiHidden(id, true)}
          >
            <EyeOff size={14} strokeWidth={1.5} />
            {t('privacy.tui.hide')}
          </button>
        )}
      </div>
    ),
    layer: (
      <>
        {masked && <div ref={mirror} aria-hidden data-tui-mirror="" />}
        {!showing && (
          <PrivacyBlur>
            <EyeOff size={20} strokeWidth={1.5} className="text-fg-secondary" />
            <p className="text-ui font-medium text-fg">{t('privacy.cover.terminal')}</p>
            <p className="text-meta text-fg-secondary">{t(explanation)}</p>
            {restore && (
              <Button
                className="mt-1.5"
                onClick={() => {
                  setTuiHidden(id, false)
                  instance.current?.focus()
                }}
              >
                {t('privacy.tui.restore')}
              </Button>
            )}
          </PrivacyBlur>
        )}
      </>
    ),
  }
}
