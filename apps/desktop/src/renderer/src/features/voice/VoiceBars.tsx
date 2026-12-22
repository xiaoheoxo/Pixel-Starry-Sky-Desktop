// 语音输入时输入框上方的悬浮胶囊（docs/ui/voice-aura.md §6，用户选了 A）：红点 + 时长 | 音量条 | 提示 | ×。
// 音量条最新的在右边、往左渐隐，每格是 70ms 的音量；只改 transform 和 data 属性，不触发 React 重渲染。
// 识别中换成转圈 + 依次起伏的小点；结束后淡出
import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { X } from 'lucide-react'
import { Spinner, cn } from '@/ui'
import { tr } from '@/i18n/core'
import { useI18n } from '@/i18n/I18nProvider'
import { useReducedMotion } from '@/features/appearance/ThemeProvider'
import { TOGGLE_VOICE } from '@/features/layout/shortcuts'
import { VOICE_MAX_SECONDS, pushVoiceLevel, voiceClock } from './model'
import type { VoiceInput } from './useVoiceInput'

const BARS = 32
/** 每格多长时间：太短条子挤成一团，太长看不出一个字一个字的起伏 */
const STEP_MS = 70
/** 条子区的高度（像素）：没声音时贴成 1.5 像素的一条线 */
const BAR_HEIGHT = 18
const FLOOR = 1.5 / BAR_HEIGHT
/** 低于这个音量算没声音；连续这么久没声音就提示检查麦克风 */
const QUIET = 0.03
const QUIET_MS = 3000
/** 最后这么多秒变橙色，提示还剩几秒 */
const WARN_SECONDS = 10
/** 淡出时长，和 CSS 的 transition 一样 */
const FADE_MS = 350

const keyHint = 'rounded-sm border border-line px-1 font-mono text-label text-fg-muted'

export function VoiceBars({
  voice,
  shortcut = TOGGLE_VOICE,
  below,
}: {
  voice: Pick<VoiceInput, 'state' | 'level' | 'seconds' | 'cancel'>
  shortcut?: { readonly label: string }
  /** 挂在定位父元素的下面（终端模式的顶部横幅） */
  below?: boolean
}) {
  useI18n()
  const reduced = useReducedMotion()
  const { state, seconds } = voice
  // 停了以后再留一会儿，淡出完再卸掉；淡出期间保持最后的样子
  const [shown, setShown] = useState(state)
  if (state !== 'idle' && shown !== state) setShown(state)
  useEffect(() => {
    if (state !== 'idle') return
    const timer = window.setTimeout(() => setShown('idle'), FADE_MS)
    return () => window.clearTimeout(timer)
  }, [state])

  const box = useRef<HTMLDivElement>(null)
  const level = useRef(voice.level)
  level.current = voice.level
  useEffect(() => {
    const root = box.current
    const bars = root?.querySelector<HTMLElement>('[data-voice-level]')
    if (!root || state !== 'recording') return
    const items = bars ? ([...bars.children] as HTMLElement[]) : []
    const history = new Array<number>(BARS).fill(0)
    let smooth = 0
    let last = 0
    let quietSince = performance.now()
    let frame = 0
    const tick = (now: number): void => {
      frame = requestAnimationFrame(tick)
      // 窗口看不见、闲置（照 data-window-idle 暂停别的动画）时不读也不画
      if (now - last < STEP_MS) return
      // 没在看的这段（闲置；最小化时 rAF 整个停了，回来是一大段空档）不算「没声音」：回来时不该一上来就提示检查麦克风
      const away = document.hidden || document.documentElement.hasAttribute('data-window-idle')
      if (away || now - last > STEP_MS * 5) quietSince = now
      if (away) return
      last = now
      const raw = level.current()
      if (raw >= QUIET) quietSince = now
      root.toggleAttribute('data-silent', now - quietSince >= QUIET_MS)
      smooth = pushVoiceLevel(history, smooth, raw)
      // 开方：小声说话也看得出起伏，大声不会顶满一片
      items.forEach((bar, i) => (bar.style.transform = `scaleY(${Math.max(FLOOR, Math.sqrt(history[i]))})`))
    }
    frame = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(frame)
      root.removeAttribute('data-silent')
    }
  }, [state, shown, reduced])

  if (shown === 'idle') return null
  const recording = shown === 'recording'
  const left = VOICE_MAX_SECONDS - seconds
  const near = recording && left <= WARN_SECONDS
  return (
    <div
      ref={box}
      data-voice-capsule={shown}
      data-leaving={state === 'idle' || undefined}
      data-still={reduced || undefined}
      className={cn(
        'voice-capsule absolute left-1/2 z-10 flex h-[34px] items-center gap-2.5 whitespace-nowrap rounded-full border border-line bg-popover pr-1.5 pl-3 text-meta text-fg-faint shadow-popover',
        below ? 'top-full mt-2' : 'bottom-full mb-2',
      )}
    >
      <span
        data-near={near || undefined}
        className="inline-flex min-w-[52px] items-center gap-[7px] tabular-nums text-fg-muted data-[near]:text-warn-fg"
      >
        {recording ? <span className="voice-capsule-dot size-[7px] rounded-full bg-danger" /> : <Spinner size={12} />}
        {voiceClock(seconds)}
      </span>
      {!reduced && (
        <span data-voice-level aria-hidden className="voice-capsule-bars flex items-center gap-[2px]">
          {Array.from({ length: BARS }, (_, i) => (
            <span key={i} style={{ '--i': i } as CSSProperties} />
          ))}
        </span>
      )}
      {near ? (
        <span className="text-warn-fg">{tr('voice.capsule.left', { n: Math.max(0, left) })}</span>
      ) : recording ? (
        <>
          <span className="voice-capsule-keys inline-flex items-center gap-1">
            <kbd className={keyHint}>{shortcut.label}</kbd>
            {tr('voice.capsule.stop')}
            <span aria-hidden>·</span>
            <kbd className={keyHint}>Esc</kbd>
            {tr('voice.capsule.cancel')}
          </span>
          <span className="voice-capsule-silent text-warn-fg">{tr('voice.capsule.silent')}</span>
        </>
      ) : (
        <span className="inline-flex items-center gap-1">
          {tr('voice.capsule.transcribing')}
          <kbd className={keyHint}>Esc</kbd>
          {tr('voice.capsule.cancel')}
        </span>
      )}
      <button
        type="button"
        aria-label={recording ? tr('voice.capsule.discard') : tr('voice.cancel')}
        title={recording ? tr('voice.capsule.discard') : tr('voice.cancel')}
        onClick={voice.cancel}
        className="press inline-flex size-6 items-center justify-center rounded-full text-fg-muted hover:bg-hover hover:text-fg"
      >
        <X size={13} strokeWidth={1.75} />
      </button>
    </div>
  )
}
