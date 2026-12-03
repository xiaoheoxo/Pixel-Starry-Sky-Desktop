import { useRef, type ChangeEvent } from 'react'
import { Play, X } from 'lucide-react'
import { useI18n } from '@/i18n/I18nProvider'
import { IconButton, Select, Slider, useToast, type SelectOption } from '@/ui'
import { getNotificationPrefs, setNotificationPrefs } from './notifications'
import {
  BUILTIN_SOUNDS,
  MAX_CUSTOM_SOUNDS,
  SYSTEM_SOUND,
  type NotificationKind,
  type NotificationPrefs,
} from '../notifications/policy'
import { importSound, playSound, removeSound } from '../notifications/sounds'

const KINDS: NotificationKind[] = ['completed', 'failed', 'waiting']
/** 下拉最后一项：不是声音，选它打开文件选择 */
const IMPORT = 'import'

/** 设置 › 通知 ›「提示音」打开后的那几行：每种提醒各选一种声音、音量、导入的音频（docs/ui/notifications.md §2，D410） */
export function NotificationSounds({ prefs }: { prefs: NotificationPrefs }) {
  const { t } = useI18n()
  const toast = useToast()
  const file = useRef<HTMLInputElement>(null)
  const target = useRef<NotificationKind>('completed')
  const full = prefs.customSounds.length >= MAX_CUSTOM_SOUNDS
  const options: SelectOption<string>[] = [
    ...BUILTIN_SOUNDS.map(id => ({
      value: id as string,
      label: t(`notifications.sound.name.${id}`),
      hint: t(`notifications.sound.hint.${id}`),
    })),
    { value: SYSTEM_SOUND, label: t('notifications.sound.system'), hint: t('notifications.sound.systemHint') },
    ...prefs.customSounds.map(c => ({ value: c.id, label: c.name, hint: t('notifications.sound.imported') })),
    {
      value: IMPORT,
      label: t('notifications.sound.import'),
      hint: full ? t('notifications.sound.full', { max: MAX_CUSTOM_SOUNDS }) : undefined,
      disabled: full,
    },
  ]

  const pick = (kind: NotificationKind, id: string): void => {
    if (id === IMPORT) {
      target.current = kind
      file.current?.click()
      return
    }
    setNotificationPrefs({ sounds: { ...prefs.sounds, [kind]: id } })
    // 选一种就播放一次：当场听得出是哪种
    playSound(id, prefs.volume)
  }

  const onFile = async (e: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const picked = e.target.files?.[0]
    e.target.value = ''
    if (!picked) return
    const result = await importSound(picked).catch(() => 'notAudio' as const)
    if (typeof result === 'string') return toast(t(`notifications.sound.${result}`))
    // 导入要等一会儿：按现在的偏好接着改，别盖掉这期间的改动
    const latest = getNotificationPrefs()
    setNotificationPrefs({
      customSounds: [...latest.customSounds, result],
      sounds: { ...latest.sounds, [target.current]: result.id },
    })
    playSound(result.id, latest.volume)
  }

  const remove = (id: string): void => {
    // 正在用它的那几种提醒由偏好校验退回默认声音
    setNotificationPrefs({ customSounds: prefs.customSounds.filter(c => c.id !== id) })
    removeSound(id)
  }

  const row = 'flex flex-wrap items-center justify-end gap-2'
  const name = 'min-w-[6rem] flex-1 text-list text-fg-secondary'
  return (
    <div className="space-y-2" data-notification-sounds>
      {KINDS.map(kind => (
        <div key={kind} className={row}>
          <span className={name}>{t(`notifications.${kind}.title`)}</span>
          <IconButton
            icon={Play}
            iconSize={13}
            label={t('notifications.sound.preview')}
            onClick={() => playSound(prefs.sounds[kind], prefs.volume)}
          />
          <Select
            className="w-44"
            label={t('notifications.sound.of', { kind: t(`notifications.${kind}.title`) })}
            value={prefs.sounds[kind]}
            options={options}
            onChange={id => pick(kind, id)}
          />
        </div>
      ))}
      {/* 拖的时候不响，松手（或按完键）响一次 */}
      <div
        className={row}
        onPointerUp={() => playSound(prefs.sounds.completed, prefs.volume)}
        onKeyUp={() => playSound(prefs.sounds.completed, prefs.volume)}
      >
        <span className={name}>{t('notifications.sound.volume')}</span>
        <Slider
          label={t('notifications.sound.volume')}
          value={Math.round(prefs.volume * 100)}
          min={10}
          max={100}
          step={5}
          onChange={value => setNotificationPrefs({ volume: value / 100 })}
          display={`${Math.round(prefs.volume * 100)}%`}
        />
      </div>
      {prefs.customSounds.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          <span className="text-meta text-fg-faint">{t('notifications.sound.imported')}</span>
          {prefs.customSounds.map(c => (
            <span
              key={c.id}
              className="inline-flex max-w-[14rem] items-center gap-1 rounded-md border border-line py-0.5 pr-0.5 pl-2 text-meta text-fg-secondary"
            >
              <span className="truncate" title={c.name}>
                {c.name}
              </span>
              <IconButton
                icon={X}
                size={20}
                iconSize={12}
                label={t('notifications.sound.remove', { name: c.name })}
                onClick={() => remove(c.id)}
              />
            </span>
          ))}
        </div>
      )}
      <input ref={file} type="file" hidden accept="audio/*,.mp3,.wav,.ogg,.m4a,.flac" onChange={e => void onFile(e)} />
    </div>
  )
}
