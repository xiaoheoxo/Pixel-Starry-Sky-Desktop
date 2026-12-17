import { describe, expect, it } from 'vitest'
import { audioDuration, hearsAudio, peaksOf } from './audio'

describe('输入框音频（docs/ui/codex-audio-input.md）', () => {
  it('波形：每段取最大振幅，按最大的归一', () => {
    expect(peaksOf(new Float32Array([0.1, -0.5, 0.2, 0.25]), 2)).toEqual([1, 0.5])
    expect(peaksOf(new Float32Array(4), 2)).toEqual([0, 0])
  })

  it('时长显示', () => {
    expect(audioDuration(3000)).toBe('0:03')
    expect(audioDuration(85_400)).toBe('1:25')
  })

  it('能不能直接发：要 Codex；平台线路不行；自定义接口按设置，没设按名字', () => {
    const base = { engineAudio: true, source: 'custom' as const, model: 'gemini-2.5-pro' }
    expect(hearsAudio(base)).toBe(true)
    expect(hearsAudio({ ...base, explicit: false })).toBe(false)
    expect(hearsAudio({ ...base, model: 'deepseek-v4-pro', explicit: true })).toBe(true)
    expect(hearsAudio({ ...base, source: 'platform' })).toBe(false)
    // 平台线路按分组：勾了「能听音频」才算，模型名、自定义设置都不管（docs/ui/codex-audio-input.md §5）
    expect(hearsAudio({ ...base, source: 'platform', groupAudio: true })).toBe(true)
    expect(hearsAudio({ ...base, source: 'platform', groupAudio: false, explicit: true })).toBe(false)
    expect(hearsAudio({ ...base, source: 'platform', groupAudio: true, engineAudio: false })).toBe(false)
    expect(hearsAudio({ ...base, engineAudio: false })).toBe(false)
    expect(hearsAudio({ ...base, source: 'self', model: null })).toBe(false)
    // GPT-6.3+：自己登录、自定义接口都算能听
    expect(hearsAudio({ ...base, source: 'self', model: 'gpt-6.3-astra' })).toBe(true)
    expect(hearsAudio({ ...base, source: 'custom', model: 'gpt-6.3-astra' })).toBe(true)
  })
})
