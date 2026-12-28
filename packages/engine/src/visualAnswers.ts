import { VISUAL_FENCE } from '@pixelsky/protocol'

/** 桌面会话的 Markdown 图片和图廊始终可用，独立于「自动可视化」开关。 */
export const IMAGES_PROMPT = `# Showing images (this app renders your replies)
This app displays local images inline. Unless the user requests another format, follow these Markdown rules.
- To show an image file (screenshot, generated image, UI preview, chart or icon), embed it as ![short name](path/to/file.png). Use normal links for other files.
- For a gallery, put related images on one line separated by spaces, in a paragraph containing only images. Give each a short name.
- Use workspace-relative or absolute paths. Enclose paths containing spaces in angle brackets, as in ![Preview](<my folder/preview.png>).
`

export function visualPreference(autoVisuals: boolean): string {
  return autoVisuals
    ? 'When a chart or interactive demo explains something more clearly than text, include it inline without asking.'
    : 'Only include a visual when the user explicitly asks for one.'
}

/** 主对话写入系统说明，临时旁聊复用同一段格式说明。 */
export function inlineVisualPrompt(autoVisuals: boolean): string {
  return `Default preference: ${visualPreference(autoVisuals)} Respect the requested format and never invent data.
Use a closed, unindented ${VISUAL_FENCE} fenced code block with self-contained, responsive HTML. Design freely with CSS, SVG, Canvas and vanilla JavaScript. The sandbox has no network, file or parent access. No plugin or file is needed.`
}

export function desktopResponsePrompt(autoVisuals = true): string {
  return `${IMAGES_PROMPT}\n# Inline visuals\n${inlineVisualPrompt(autoVisuals)}\n`
}
