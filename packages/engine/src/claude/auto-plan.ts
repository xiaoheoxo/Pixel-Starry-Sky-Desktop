// 界面模式启动时用 --append-system-prompt-file 追加给 Claude Code 的说明（一个文件，两段）：
// - 图片直接显示（docs/ui/chat-images.md §5）：对话把本地图片按 Markdown 图片画出来、几张排成图廊，链接要点开才看得到，
//   让模型给用户看图时默认写成 ![名字](路径)。
// - 多步任务自动列计划（docs/ui/progress-card.md §10）：-p 模式下任务工具要先 ToolSearch，模型几乎不主动用，
//   进度卡片只在用户点名「任务清单」时才出现。措辞照 2026-11-04 实测（2.1.317）：温和的说法 Sonnet 0/4 不列，
//   这版 2/2 列、简单问答和一步的活不列
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const IMAGES_PROMPT = `# Showing images (this app renders your replies)
This app renders your replies as Markdown and displays local image files inline; several images on one line become a gallery.
- When you want the user to see an image file (a screenshot, generated asset, UI preview, chart, icon), embed it with image syntax: ![short name](path/to/file.png). Do not only link to it or print its path.
- For several related images, put them on one line separated by spaces, each with a short name as alt text.
- Use paths relative to the working directory, or absolute paths. Keep normal links for files that are not images.
`

export const AUTO_PLAN_PROMPT = `# Progress list (required by this app)
This app shows your task list to the user as a live progress card; it is the only way they can see where you are.
- If the request involves 3 or more distinct actions (for example: write code, write tests, run them, fix failures), your FIRST tool call must create the list: one TaskCreate per step. Do this even if each step is quick.
- Set a task to in_progress right before you start it and to completed right after it is done.
- Do not create a list for questions, explanations, or one- or two-action requests.
`

/** 说明文件的内容：图片那段总在；列计划那段在开着、任务工具没被关时才加 */
export function appPrompt(autoPlan: boolean, env: Record<string, string | undefined>): string {
  const flag = (name: string) => env[name]?.trim().toLowerCase()
  const tools = flag('CLAUDE_CODE_ENABLE_TODO_TOOLS')
  const tasks = flag('CLAUDE_CODE_ENABLE_TASKS')
  const plan =
    autoPlan &&
    (tools === undefined || ['1', 'true', 'yes', 'on'].includes(tools)) &&
    !(tasks !== undefined && ['0', 'false', 'no', 'off'].includes(tasks))
  return plan
    ? `${IMAGES_PROMPT}
${AUTO_PLAN_PROMPT}`
    : IMAGES_PROMPT
}

/**
 * 说明文件的路径（用文件不用命令行字符串：Windows 的 .cmd 启动器处理换行和引号不可靠）。
 * 写不了文件返回 null，照常启动。
 * 照 Claude Code 自己的读法：CLAUDE_CODE_ENABLE_TODO_TOOLS 只有 1/true/yes/on 算开（没设时启动环境会补成 1），
 * CLAUDE_CODE_ENABLE_TASKS 是 0/false/no/off 时任务工具也关
 * shortcut: settings.json 里的 env 不看，只看启动环境；有人在那里关了再补
 */
export function appPromptFile(autoPlan: boolean, env: Record<string, string | undefined>, dir?: string): string | null {
  const text = appPrompt(autoPlan, env)
  const base = dir ?? tmpdir()
  // 列不列计划内容不同：分两个文件，同时开着的会话互不覆盖
  const file = join(base, text === IMAGES_PROMPT ? 'claude-app-prompt.md' : 'claude-app-prompt-plan.md')
  try {
    let current: string | null = null
    try {
      current = readFileSync(file, 'utf8')
    } catch {
      // 还没写过
    }
    if (current !== text) {
      mkdirSync(base, { recursive: true })
      writeFileSync(file, text)
    }
    return file
  } catch {
    return null
  }
}
