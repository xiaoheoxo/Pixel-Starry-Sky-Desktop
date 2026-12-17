// 输入框里的音频（docs/ui/codex-audio-input.md）：WAV、MP3 解码出时长和波形；试听用的本地地址只在内存里
import { MAX_AUDIO_BYTES, autoAudioInput, type FileAttachment } from '@pixelsky/protocol'

const AUDIO_TYPES = ['audio/wav', 'audio/x-wav', 'audio/wave', 'audio/mpeg', 'audio/mp3']
const AUDIO_EXT = /\.(wav|mp3)$/i
const BARS = 24

/** 能直接发的音频格式（Responses 的 input_audio 只收 WAV、MP3） */
export const isAudioFile = (file: File): boolean =>
  (AUDIO_TYPES.includes(file.type) || AUDIO_EXT.test(file.name)) && file.size <= MAX_AUDIO_BYTES

/** 每段取最大振幅，再按最大的一段归一到 0–1 */
export function peaksOf(samples: Float32Array, bars = BARS): number[] {
  const size = Math.max(1, Math.floor(samples.length / bars))
  const raw = Array.from({ length: bars }, (_, i) => {
    let max = 0
    for (let j = i * size; j < Math.min(samples.length, (i + 1) * size); j++) max = Math.max(max, Math.abs(samples[j]!))
    return max
  })
  const top = Math.max(...raw) || 1
  return raw.map(v => Math.round((v / top) * 100) / 100)
}

/** 解码失败（坏文件、不支持的编码）抛错，调用方当普通文件处理 */
export async function audioInfo(file: File): Promise<NonNullable<FileAttachment['audio']>> {
  const context = new OfflineAudioContext(1, 1, 44100)
  const buffer = await context.decodeAudioData(await file.arrayBuffer())
  return { durationMs: Math.round(buffer.duration * 1000), peaks: peaksOf(buffer.getChannelData(0)) }
}

/** 试听地址：附件 id → blob URL；发出去或去掉后不再用，页面关掉自然释放 */
export const audioUrls = new Map<string, string>()

/** 0:03、1:25 */
export const audioDuration = (ms: number): string => {
  const s = Math.round(ms / 1000)
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/**
 * 当前会话能不能把音频直接发给模型：引擎要能发（Codex）；平台线路按分组（管理员实测后勾的 audio_input，
 * 有的渠道会拒绝或丢掉音频块，docs/ui/codex-audio-input.md §5）；自定义接口按「听音频」设置，否则按模型名（§2）
 */
export function hearsAudio(options: {
  engineAudio: boolean
  source: 'platform' | 'custom' | 'self'
  model: string | null
  /** 自定义接口里这个模型的「听音频」设置 */
  explicit?: boolean | null
  /** 平台线路：当前分组勾了「能听音频」 */
  groupAudio?: boolean
}): boolean {
  if (!options.engineAudio || !options.model) return false
  if (options.source === 'platform') return options.groupAudio === true
  return options.explicit ?? autoAudioInput(options.model)
}
