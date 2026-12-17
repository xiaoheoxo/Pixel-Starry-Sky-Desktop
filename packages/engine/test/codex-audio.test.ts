import { describe, expect, it } from 'vitest'
import { audioFiles, messageWithFiles, validateFiles, type FileAttachment } from '@pixelsky/protocol'
import type { SessionRecord } from '@pixelsky/protocol'
import { CODEX_INPUT_ENV, parseCodexInput } from '../src/codex/context-config'
import { CodexSession, codexLaunchConfig } from '../src/codex/session'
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
    // 自带目录本来就写了 audio：也生成（返回 null 时宿主当听不了）
    const hearing = [{ slug: 'gpt-6.3-astra', input_modalities: ['text', 'image', 'audio'] }]
    expect(
      catalogWith(hearing, 'gpt-6.3-astra', null, null, 'P', { audio: true })!.models[0]!.input_modalities,
    ).toEqual(['text', 'image', 'audio'])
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

  it('目录写了能听音频才直接发：自定义接口开了「听音频」、平台线路的分组勾了「能听音频」；没开的都不算', async () => {
    const env = { PIXELSKY_CODEX_BASE_URL: 'http://127.0.0.1:1/v1', PIXELSKY_CODEX_TOKEN: 't' }
    const options = { modelCatalog: async () => '/tmp/catalog.json' }
    const launch = (record: object, input?: string) =>
      codexLaunchConfig(
        {
          id: 's1',
          engine: 'codex',
          cwd: '/tmp',
          projectId: 'p',
          model: 'gemini-2.5-pro',
          ...record,
        } as unknown as SessionRecord,
        input ? { ...env, [CODEX_INPUT_ENV]: input } : env,
        { maxRetries: null },
        options,
        false,
      )
    expect((await launch({ provider: { id: 'p1' } }, '{"audio":true}')).audio).toBe(true)
    expect((await launch({ provider: { id: 'p1' } }, '{"audio":false}')).audio).toBe(false)
    // 平台线路：宿主只在分组勾了 audio_input 时带 {audio:true}（docs/ui/codex-audio-input.md §5）
    const platform = { platform: { groupId: '35', account: 'a' } }
    expect((await launch(platform, '{"audio":true}')).audio).toBe(true)
    expect((await launch(platform)).audio).toBe(false)
    expect((await launch(platform, '{"audio":false}')).audio).toBe(false)
    // 自己登录：按模型名，GPT-6.3+ 能听
    const own = (model: string) =>
      codexLaunchConfig(
        { id: 's1', engine: 'codex', cwd: '/tmp', projectId: 'p', model } as unknown as SessionRecord,
        {},
        { maxRetries: null },
        options,
        false,
      )
    expect((await own('gpt-6.3-astra')).audio).toBe(true)
    expect((await own('gpt-5')).audio).toBe(false)
  })

  it('听不了时音频按路径引用写进正文，不发 localAudio', () => {
    type Input = (text: string, images: [], audio: FileAttachment[]) => { type: string; text?: string }[]
    const input = (CodexSession.prototype as unknown as { input: Input }).input
    const deaf = input.call({ hearsAudio: null, skills: [] }, '听一下', [], [clip()])
    expect(deaf.map(m => m.type)).toEqual(['text'])
    expect(deaf[0]!.text).toContain('path="/tmp/test.wav"')
    // 启动时的模型换成了别的：按路径
    const switched = input.call(
      { hearsAudio: 'gpt-6.3-astra', settings: { model: 'gpt-5.5' }, skills: [] },
      '听一下',
      [],
      [clip()],
    )
    expect(switched.map(m => m.type)).toEqual(['text'])
    const hears = input.call(
      { hearsAudio: 'gpt-6.3-astra', settings: { model: 'gpt-6.3-astra' }, skills: [] },
      '听一下',
      [],
      [clip()],
    )
    expect(hears).toEqual([
      { type: 'text', text: '听一下', text_elements: [] },
      { type: 'localAudio', path: '/tmp/test.wav' },
    ])
  })
})
