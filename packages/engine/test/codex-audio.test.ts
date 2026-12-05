import { describe, expect, it } from 'vitest'
import { audioFiles, messageWithFiles, validateFiles, type FileAttachment } from '@pixelsky/protocol'
import { parseCodexInput } from '../src/codex/context-config'
import { catalogWith } from '../src/codex/model-catalog'

// docs/ui/codex-audio-input.md
const clip = (patch: Partial<FileAttachment> = {}): FileAttachment => ({
  id: 'a1',
  name: 'test.wav',
  bytes: 96_000,
  lines: 0,
  encoding: 'utf-8',
  text: '',
  path: '/tmp/test.wav',
  pathOnly: true,
  audio: { durationMs: 3000, peaks: [0.2, 1] },
  ...patch,
})
const note = clip({ id: 'n1', name: 'notes.bin', path: '/tmp/notes.bin', audio: undefined })

describe('Codex 发音频', () => {
  it('能听音频的引擎：音频不写进正文、单独交给会话；别的引擎照普通路径引用写', () => {
    expect(audioFiles([clip(), note]).map(f => f.id)).toEqual(['a1'])
    const forCodex = messageWithFiles('听一下', [clip(), note], true)
    expect(forCodex).not.toContain('test.wav')
    expect(forCodex).toContain('notes.bin')
    expect(messageWithFiles('听一下', [clip()], false)).toContain('path="/tmp/test.wav"')
    expect(messageWithFiles('听一下', [clip()], true)).toBe('听一下')
  })

  it('校验：带 audio 的只能是路径引用、不超过 20 MB、波形在 0–1；合法的原样留下', () => {
    expect(validateFiles([clip()])[0]!.audio).toEqual({ durationMs: 3000, peaks: [0.2, 1] })
    expect(() => validateFiles([clip({ pathOnly: undefined })])).toThrow()
    expect(() => validateFiles([clip({ bytes: 21 * 1024 * 1024 })])).toThrow()
    expect(() => validateFiles([clip({ audio: { durationMs: 1, peaks: [2] } })])).toThrow()
  })

  it('模型目录：能听音频时 input_modalities 加 audio，自带目录里有的也复制一项', () => {
    const bundled = [{ slug: 'gpt-5', context_window: 272_000, input_modalities: ['text', 'image'] }]
    expect(catalogWith(bundled, 'gpt-5', null, null, 'P', { audio: false })).toBeNull()
    expect(catalogWith(bundled, 'gpt-5', null, null, 'P', { audio: true })!.models[0]!.input_modalities).toEqual([
      'text',
      'image',
      'audio',
    ])
    // 没资料的模型：看图没说按能看
    expect(
      catalogWith(bundled, 'gemini-2.5-pro', null, null, 'P', { audio: true })!.models[1]!.input_modalities,
    ).toEqual(['text', 'image', 'audio'])
    // 子智能体模型不跟着主模型能听
    const sub = catalogWith(bundled, 'gemini-2.5-pro', null, null, 'P', { audio: true, extraModels: ['glm-5'] })!
    expect(sub.models[2]).not.toHaveProperty('input_modalities')
  })

  it('宿主带来的 PIXELSKY_CODEX_INPUT：只认布尔值，格式不对当没有', () => {
    expect(parseCodexInput('{"audio":true}')).toEqual({ audio: true })
    expect(parseCodexInput('{"audio":"yes"}')).toEqual({})
    expect(parseCodexInput('oops')).toEqual({})
    expect(parseCodexInput(undefined)).toEqual({})
  })
})
