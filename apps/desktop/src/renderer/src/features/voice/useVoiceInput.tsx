// 语音输入（docs/ui/voice-input.md）：点一下开始录，再点结束并识别，Esc 取消；识别在主进程里发到设置里填的地址
import { useEffect, useRef, useState } from 'react'
import { Mic } from 'lucide-react'
import { Spinner, cn } from '@/ui'
import { tr } from '@/i18n/core'
import { useI18n } from '@/i18n/I18nProvider'
import { TOGGLE_VOICE, withShortcut } from '@/features/layout/shortcuts'
import { VOICE_MAX_SECONDS, VOICE_SAMPLE_RATE, encodeWav, useVoiceSettings, voiceClock, voiceLevel } from './model'
import { useVoiceConfig } from './voiceConfig'

/** 浏览器录的是 webm，有的接口（小米 MiMo）只收 wav：解码成 16 kHz，多声道取平均 */
async function toWav(blob: Blob): Promise<ArrayBuffer> {
  const audio = await new OfflineAudioContext(1, 1, VOICE_SAMPLE_RATE).decodeAudioData(await blob.arrayBuffer())
  const mono = new Float32Array(audio.length)
  for (let c = 0; c < audio.numberOfChannels; c++)
    audio.getChannelData(c).forEach((v, i) => (mono[i] += v / audio.numberOfChannels))
  return encodeWav(mono, VOICE_SAMPLE_RATE)
}

export type VoiceState = 'idle' | 'recording' | 'transcribing'

interface Handlers {
  /** 识别出的文字（不为空） */
  onText(text: string): void
  /** 出错的说明；开始新的一次时传 null 清掉 */
  onError(message: string | null): void
  /** 还没有填识别用的接口地址 */
  onSetup(): void
}

interface Recording {
  recorder: MediaRecorder
  /** 结束后不识别（取消、组件卸载） */
  discard: boolean
  /** 读音量用的分析器（输入框上方的音量条）；开不成是 null，录音照常 */
  meter: { ctx: AudioContext; analyser: AnalyserNode; samples: Float32Array<ArrayBuffer> } | null
}

/** 同一路麦克风声音接一个分析器读音量：不用再要权限，也不影响录音 */
function openMeter(stream: MediaStream): Recording['meter'] {
  try {
    const ctx = new AudioContext()
    const analyser = ctx.createAnalyser()
    analyser.fftSize = 1024
    ctx.createMediaStreamSource(stream).connect(analyser)
    return { ctx, analyser, samples: new Float32Array(analyser.fftSize) }
  } catch {
    return null
  }
}

export function useVoiceInput(handlers: Handlers) {
  const settings = useVoiceSettings()
  /** 填了识别用的接口地址 */
  const target = !!useVoiceConfig().baseUrl
  const [state, setState] = useState<VoiceState>('idle')
  const [seconds, setSeconds] = useState(0)
  const recording = useRef<Recording | null>(null)
  /** 在等麦克风权限：这期间再点不重复开 */
  const starting = useRef(false)
  /** 正在等的那次识别；取消就换号，晚到的结果不认 */
  const job = useRef(0)
  const alive = useRef(true)
  const latest = useRef({ handlers, target, settings })
  latest.current = { handlers, target, settings }

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      job.current++
      const r = recording.current
      if (r) {
        r.discard = true
        r.recorder.stop()
      }
    }
  }, [])

  const transcribe = async (blob: Blob): Promise<void> => {
    const { target: ready, settings: s } = latest.current
    if (!ready) return setState('idle')
    // 点了马上又点：一点声音都没录到，解码会报看不懂的错
    if (!blob.size) {
      latest.current.handlers.onError(tr('voice.empty'))
      return setState('idle')
    }
    const id = ++job.current
    setState('transcribing')
    try {
      const text = await window.pixelsky!.voice.transcribe({
        model: s.model,
        mime: 'audio/wav',
        audio: await toWav(blob),
        language: s.language === 'auto' ? null : s.language,
      })
      if (job.current !== id) return
      // 回调等结果回来再取：识别期间在输入框里打的字在新的那份回调里，用发请求前的那份会把它冲掉
      const h = latest.current.handlers
      if (text) h.onText(text)
      else h.onError(tr('voice.empty'))
    } catch (e) {
      if (job.current === id)
        latest.current.handlers.onError(tr('voice.failed', { error: (e as Error)?.message ?? '' }))
    } finally {
      if (job.current === id && alive.current) setState('idle')
    }
  }

  const start = async (): Promise<void> => {
    if (starting.current) return
    starting.current = true
    const { handlers: h } = latest.current
    h.onError(null)
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    } catch (e) {
      starting.current = false
      const name = (e as Error)?.name
      h.onError(
        name === 'NotFoundError' ? tr('voice.noMic') : tr('voice.denied', { error: (e as Error)?.message ?? name }),
      )
      return
    }
    starting.current = false
    const release = (): void => stream.getTracks().forEach(track => track.stop())
    if (!alive.current) return release()
    const recorder = new MediaRecorder(stream)
    const chunks: Blob[] = []
    const current: Recording = { recorder, discard: false, meter: openMeter(stream) }
    const began = Date.now()
    const timer = window.setInterval(() => {
      const elapsed = Math.floor((Date.now() - began) / 1000)
      setSeconds(elapsed)
      if (elapsed >= VOICE_MAX_SECONDS && recorder.state === 'recording') recorder.stop()
    }, 250)
    recorder.ondataavailable = event => {
      if (event.data.size) chunks.push(event.data)
    }
    recorder.onstop = () => {
      window.clearInterval(timer)
      void current.meter?.ctx.close().catch(() => undefined)
      release()
      if (recording.current === current) recording.current = null
      if (current.discard) {
        if (alive.current) setState('idle')
        return
      }
      void transcribe(new Blob(chunks, { type: recorder.mimeType }))
    }
    recorder.start()
    recording.current = current
    setSeconds(0)
    setState('recording')
  }

  /** 录音中：丢掉不识别；识别中：不等结果了 */
  const cancel = (): void => {
    const r = recording.current
    if (r) {
      r.discard = true
      r.recorder.stop()
    } else if (state === 'transcribing') {
      job.current++
      setState('idle')
    }
  }

  // 录音或识别期间 Esc 取消，焦点在哪都算：用鼠标点了麦克风以后焦点在按钮上，输入框收不到这次按键。
  // 在捕获阶段拦下，不让同一次 Esc 再去停掉正在跑的回复
  const cancelRef = useRef(cancel)
  cancelRef.current = cancel
  useEffect(() => {
    if (state === 'idle') return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.isComposing) return
      event.preventDefault()
      event.stopPropagation()
      cancelRef.current()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [state])

  /** 麦克风按钮：没录就开始，录着就结束并识别，识别中就取消 */
  const toggle = (): void => {
    if (state === 'recording') recording.current?.recorder.stop()
    else if (state === 'transcribing') cancel()
    else if (!latest.current.target) latest.current.handlers.onSetup()
    else void start()
  }

  /** 录音中的音量 0–1，音量条每格读一次；没在录、分析器没开成是 0 */
  const level = (): number => {
    const m = recording.current?.meter
    if (!m) return 0
    m.analyser.getFloatTimeDomainData(m.samples)
    return voiceLevel(m.samples)
  }

  return { state, seconds, toggle, cancel, level }
}

export type VoiceInput = ReturnType<typeof useVoiceInput>

/** 麦克风按钮：录音中是红点 + 时长，识别中转圈；`stopOnly`：上方有胶囊（VoiceBars）显示时长，录音中只剩红色停止方块；
 * `shortcut`：终端模式用另一个快捷键 */
export function VoiceButton({
  voice,
  size = 32,
  stopOnly,
  shortcut = TOGGLE_VOICE,
}: {
  voice: VoiceInput
  size?: number
  stopOnly?: boolean
  shortcut?: { readonly label: string }
}) {
  useI18n()
  const { state } = voice
  const label =
    state === 'recording'
      ? tr('voice.stop', { key: shortcut.label })
      : state === 'transcribing'
        ? tr('voice.cancel')
        : withShortcut(tr('voice.start'), shortcut)
  return (
    <button
      type="button"
      data-voice={state}
      aria-label={label}
      aria-pressed={state === 'recording'}
      title={label}
      onClick={voice.toggle}
      style={{ height: size, minWidth: size }}
      className={cn(
        'press no-drag inline-flex shrink-0 items-center justify-center gap-1.5 rounded-md text-fg-muted hover:bg-hover hover:text-fg',
        state === 'recording' && !stopOnly && 'px-1.5 text-danger hover:text-danger',
      )}
    >
      {state === 'recording' && stopOnly ? (
        <span className="size-2.5 rounded-[3px] bg-danger" />
      ) : state === 'recording' ? (
        <>
          <span className="size-2 animate-pulse rounded-full bg-danger" />
          <span className="text-meta tabular-nums">{voiceClock(voice.seconds)}</span>
        </>
      ) : state === 'transcribing' ? (
        <Spinner size={14} />
      ) : (
        <Mic size={16} strokeWidth={1.5} />
      )}
    </button>
  )
}
