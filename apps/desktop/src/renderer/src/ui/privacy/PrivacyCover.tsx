// 直播隐私模式的整块遮挡（docs/ui/stream-privacy.md）：盖住终端、网页、装着密钥的文件。底下是固定的假文字糊出来的，和原内容无关
import type { CSSProperties, ReactNode } from 'react'
import { EyeOff } from 'lucide-react'
import { useI18n } from '@/i18n/I18nProvider'
import type { TranslationKey } from '@/i18n/core'
import type { PrivacyAllow } from '../../../../shared/privacy'
import { Button } from '../Button'
import { cn } from '../cn'
import { setPrivacy, useHidden } from './store'

/** 假文字每行的宽度（%） */
const LINES = [42, 68, 25, 0, 57, 74, 38, 61, 0, 30, 66, 49, 72, 20, 0, 55, 44, 70, 33, 60, 0, 48, 64, 28]

/** 只有遮挡的样子；放在 relative 的容器里盖满，flow 时自己占地方 */
export function PrivacyBlur({
  children,
  flow,
  className,
}: {
  children: ReactNode
  flow?: boolean
  className?: string
}) {
  return (
    <div
      data-privacy-cover
      className={cn(
        'z-20 flex items-center justify-center overflow-hidden bg-surface p-3',
        flow ? 'relative min-h-36 flex-1' : 'absolute inset-0',
        className,
      )}
    >
      <div aria-hidden className="privacy-lines pointer-events-none absolute inset-0 flex flex-col gap-2 p-4">
        {LINES.map((w, i) => (
          <i key={i} style={{ '--w': `${w}%` } as CSSProperties} />
        ))}
      </div>
      <div className="relative flex max-w-72 flex-col items-center gap-1 rounded-xl bg-surface px-4 py-3 text-center">
        {children}
      </div>
    </div>
  )
}

/** 图里有要藏的文字（Mermaid、SVG）：整张盖住 */
export function ImageCover() {
  const { t } = useI18n()
  return (
    <PrivacyBlur>
      <p className="text-meta font-medium text-fg">{t('privacy.cover.image')}</p>
    </PrivacyBlur>
  )
}

const TEXT = {
  terminal: ['privacy.cover.terminal', 'privacy.cover.terminalDesc'],
  browser: ['privacy.cover.browser', 'privacy.cover.browserDesc'],
  secret: ['privacy.cover.file', 'privacy.cover.fileDesc'],
  computer: ['privacy.cover.computer', 'privacy.cover.terminalDesc'],
} as const satisfies Record<string, readonly [TranslationKey, TranslationKey]>

/** 这一项要藏时盖住外层容器（外层要 relative）；不藏时什么都不画 */
export function PrivacyCover({
  topic,
  text = topic,
  flow,
}: {
  topic: PrivacyAllow | 'secret'
  text?: keyof typeof TEXT
  flow?: boolean
}) {
  const { t } = useI18n()
  const hidden = useHidden(topic)
  if (!hidden) return null
  const [title, desc] = TEXT[text]
  return (
    <PrivacyBlur flow={flow}>
      <EyeOff size={20} strokeWidth={1.5} className="text-fg-secondary" />
      <p className="text-ui font-medium text-fg">{t(title)}</p>
      <p className="text-meta text-fg-secondary">{t(desc)}</p>
      {topic !== 'secret' && (
        <Button
          className="mt-1.5"
          onClick={() => setPrivacy({ allow: { [topic]: true } as Record<PrivacyAllow, true> })}
        >
          {t(topic === 'terminal' ? 'privacy.showShells' : 'privacy.showAll')}
        </Button>
      )}
    </PrivacyBlur>
  )
}
