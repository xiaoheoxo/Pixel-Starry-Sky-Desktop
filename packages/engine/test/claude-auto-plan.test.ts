// 追加给 Claude Code 的说明（图片直接显示 docs/ui/chat-images.md §5、自动列计划 docs/ui/progress-card.md §10）：
// 写进文件，界面模式启动时 --append-system-prompt-file 带上
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AUTO_PLAN_PROMPT, appPrompt, appPromptFile } from '../src/claude/auto-plan'
import { desktopResponsePrompt, IMAGES_PROMPT } from '../src/visualAnswers'
import { claudeArgs } from '../src/claude/session'

const dirs: string[] = []
const dir = () => {
  const d = mkdtempSync(join(tmpdir(), 'auto-plan-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('appPromptFile', () => {
  it('桌面回复格式与列计划开关独立，不同偏好的进程不会覆盖彼此的说明文件', () => {
    const d = dir()
    const file = appPromptFile(true, { CLAUDE_CODE_ENABLE_TODO_TOOLS: '1' }, d)
    expect(file).toBe(join(d, 'claude-app-prompt-plan.md'))
    const planned = `${desktopResponsePrompt()}\n${AUTO_PLAN_PROMPT}`
    expect(readFileSync(file!, 'utf8')).toBe(planned)
    writeFileSync(file!, '旧的')
    appPromptFile(true, {}, d)
    const manual = appPromptFile(true, {}, d, false)
    expect(readFileSync(manual!, 'utf8')).toBe(`${desktopResponsePrompt(false)}\n${AUTO_PLAN_PROMPT}`)
    expect(readFileSync(file!, 'utf8')).toBe(planned)
    const images = appPromptFile(false, {}, d)
    expect(images).toBe(join(d, 'claude-app-prompt.md'))
    expect(readFileSync(images!, 'utf8')).toBe(desktopResponsePrompt())
  })

  it('关闭列计划或任务工具后保留桌面回复格式', () => {
    const prompt = desktopResponsePrompt()
    expect(appPrompt(false, {})).toBe(prompt)
    for (const v of ['0', 'false', 'off', ''])
      expect(appPrompt(true, { CLAUDE_CODE_ENABLE_TODO_TOOLS: v })).toBe(prompt)
    expect(appPrompt(true, { CLAUDE_CODE_ENABLE_TODO_TOOLS: '1', CLAUDE_CODE_ENABLE_TASKS: '0' })).toBe(prompt)
    expect(appPrompt(true, { CLAUDE_CODE_ENABLE_TODO_TOOLS: 'yes', CLAUDE_CODE_ENABLE_TASKS: '1' })).toContain(
      AUTO_PLAN_PROMPT,
    )
  })

  it('图片那段要模型用 Markdown 图片语法、几张放一行', () => {
    expect(IMAGES_PROMPT).toContain('![short name](path/to/file.png)')
    expect(IMAGES_PROMPT).toMatch(/one line/)
  })

  it('写不了文件：返回 null，照常启动', () => {
    const d = dir()
    const blocker = join(d, 'file')
    writeFileSync(blocker, '')
    // 目录位置是个文件：mkdir 失败
    expect(appPromptFile(true, {}, join(blocker, 'sub'))).toBeNull()
  })
})

describe('claudeArgs', () => {
  const settings = { permissionMode: 'edits', model: null, effort: null } as unknown as Parameters<typeof claudeArgs>[0]
  it('有说明文件时带上 --append-system-prompt-file，没有时不带', () => {
    const on = claudeArgs(settings, 's', false, { outputStyle: null, askQuestions: true, promptFile: 'D:/x/p.md' })
    expect(on.slice(on.indexOf('--append-system-prompt-file'), on.indexOf('--append-system-prompt-file') + 2)).toEqual([
      '--append-system-prompt-file',
      'D:/x/p.md',
    ])
    const off = claudeArgs(settings, 's', false, { outputStyle: null, askQuestions: true, promptFile: null })
    expect(off).not.toContain('--append-system-prompt-file')
  })
})
