import { describe, expect, it } from 'vitest'
import { modelAlias, pickedModel } from './index'
import { claudeTuiArgs, TO_CLAUDE_MODE } from './session'
import type { SessionSettings } from '@pixelsky/protocol'

const base: SessionSettings = {
  permissionMode: 'ask',
  model: 'claude-sonnet-4-5',
  effort: 'high',
  ultracode: false,
  fast: false,
  thinkingSummaries: false,
}

/** 与 ClaudeAdapter.tuiLaunch 里拼 --plugin-dir / --mcp-config 同一套规则 */
function appendTuiExtensions(
  args: string[],
  extensions?: { pluginDirs?: string[]; mcpFile?: string | null },
): string[] {
  const out = [...args]
  for (const path of extensions?.pluginDirs ?? []) out.push('--plugin-dir', path)
  if (extensions?.mcpFile) out.push('--mcp-config', extensions.mcpFile)
  return out
}

describe('claudeTuiArgs', () => {
  it('resumes with --resume when continuing', () => {
    const args = claudeTuiArgs(base, 'sid-1', true)
    expect(args).toContain('--resume')
    expect(args).toContain('sid-1')
    expect(args).not.toContain('-p')
    expect(args).not.toContain('--input-format')
    expect(args).not.toContain('--disallowedTools')
  })

  it('opens new session with --session-id', () => {
    const args = claudeTuiArgs({ ...base, permissionMode: 'full' }, 'new-sid', false)
    expect(args).toEqual(
      expect.arrayContaining([
        '--permission-mode',
        TO_CLAUDE_MODE.full,
        '--session-id',
        'new-sid',
        '--model',
        base.model!,
        '--effort',
        'high',
      ]),
    )
    expect(args).not.toContain('--resume')
  })

  it('appends user launch args last', () => {
    const args = claudeTuiArgs(base, 'sid', true, { args: ['--verbose'] })
    expect(args.at(-1)).toBe('--verbose')
  })

  it('tuiLaunch appends --plugin-dir and --mcp-config like headless claudeArgs', () => {
    const args = appendTuiExtensions(claudeTuiArgs(base, 'sid', true), {
      pluginDirs: ['/plugins/a', '/plugins/b'],
      mcpFile: '/tmp/mcp.json',
    })
    expect(args).toEqual(
      expect.arrayContaining([
        '--plugin-dir',
        '/plugins/a',
        '--plugin-dir',
        '/plugins/b',
        '--mcp-config',
        '/tmp/mcp.json',
      ]),
    )
  })
})

describe('NATIVE_TEXT.tuiSynced', () => {
  it('matches systemMessages template placeholders', async () => {
    const { NATIVE_TEXT } = await import('../native/text')
    expect(NATIVE_TEXT.tuiSynced(3)).toBe('在终端里聊了 3 轮 · 已补上')
    expect(NATIVE_TEXT.tuiSynced(1)).toMatch(/在终端里聊了 1 轮/)
  })
})

describe('modelAlias（终端里改的模型换回别名，docs/ui/tui-toggle.md §13）', () => {
  const models = [
    { id: 'default', resolved: 'claude-opus-5-5' },
    { id: 'opus', resolved: 'claude-opus-5-5' },
    { id: 'sonnet', resolved: 'claude-sonnet-5-5' },
  ]
  it('有具体别名用具体的，只有 default 指向它才用 default，目录里没有的原样用', () => {
    expect(modelAlias(models, 'claude-opus-5-5')).toBe('opus')
    expect(modelAlias(models, 'claude-sonnet-5-5')).toBe('sonnet')
    expect(modelAlias([{ id: 'default', resolved: 'claude-haiku-5-5' }], 'claude-haiku-5-5')).toBe('default')
    expect(modelAlias(models, 'my-gateway-model')).toBe('my-gateway-model')
  })
  it('/model 结果里的显示名、别名、完整名都认得出；认不出是 null', () => {
    expect(pickedModel(models, 'Opus 5.5')).toBe('opus')
    expect(pickedModel(models, 'Sonnet 5.5 (default)')).toBe('sonnet')
    expect(pickedModel(models, 'opus (claude-opus-5-6)')).toBe('opus')
    expect(pickedModel(models, 'claude-sonnet-5-5')).toBe('sonnet')
    expect(pickedModel(models, 'Mythos 5.2')).toBeNull()
    expect(pickedModel(models, 'opusplan (claude-sonnet-5-5)')).toBe('opusplan')
    expect(pickedModel(models, 'haiku (deepseek-flash)')).toBe('deepseek-flash')
    // 1M 版本不认成普通版
    expect(pickedModel(models, 'Opus 5.5 (1M context)')).toBeNull()
    expect(pickedModel([...models, { id: 'opus[1m]' }], 'Opus 5.5 (1M context)')).toBe('opus[1m]')
  })
})
