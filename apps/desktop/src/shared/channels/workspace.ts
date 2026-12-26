// 频道的工作区（docs/ui/channel-workspace.md）：AI 成员能进的文件夹，每个带一句用途、可以只读；第一个是主目录。
// 还有成员在这个频道里负责什么（不改成员自己的职责）。主进程存和拼提示词、界面显示都用这里
import type { ChannelFolder, ChannelRole } from '../types/channels'

/** 一个频道最多这么多个文件夹 */
export const FOLDERS_MAX = 12
/** 用途、职责最多这么多字 */
export const FOLDER_NOTE_MAX = 200
export const DUTY_MAX = 500

/** 路径比较：Windows 不分大小写、斜杠方向，去掉结尾的斜杠 */
export const samePath = (a: string, b: string): boolean => {
  const norm = (p: string) =>
    p
      .trim()
      .replace(/[\\/]+$/, '')
      .replace(/\\/g, '/')
      .toLowerCase()
  return norm(a) === norm(b)
}

/** 文件夹的显示名：路径最后一段 */
export const folderName = (path: string): string =>
  path
    .replace(/[\\/]+$/, '')
    .split(/[\\/]/)
    .pop() || path

/** 把一个文件夹设为主目录：已经在列表里的挪到最前、改成可改，用途留着；原来的主目录留在列表里 */
export const withMainFolder = (folders: readonly ChannelFolder[], path: string): ChannelFolder[] => [
  { ...(folders.find(f => samePath(f.path, path)) ?? { path }), readOnly: false },
  ...folders.filter(f => !samePath(f.path, path)),
]

/** 存之前清一遍：去掉空路径和重复的，用途截断，最多 FOLDERS_MAX 个 */
export function cleanFolders(raw: unknown): ChannelFolder[] {
  if (!Array.isArray(raw)) return []
  const out: ChannelFolder[] = []
  for (const item of raw) {
    const f = item as Partial<ChannelFolder> | null
    const path = typeof f?.path === 'string' ? f.path.trim() : ''
    if (!path || out.some(x => samePath(x.path, path))) continue
    const note = typeof f?.note === 'string' ? f.note.trim().slice(0, FOLDER_NOTE_MAX) : ''
    out.push({ path, ...(note ? { note } : {}), ...(f?.readOnly === true ? { readOnly: true } : {}) })
    if (out.length >= FOLDERS_MAX) break
  }
  return out
}

/** 成员职责：只留频道里的成员，空的不存 */
export function cleanRoles(raw: unknown, memberIds: readonly string[]): Record<string, ChannelRole> {
  const out: Record<string, ChannelRole> = {}
  if (!raw || typeof raw !== 'object') return out
  for (const [id, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!memberIds.includes(id)) continue
    const duty = typeof (v as ChannelRole | null)?.duty === 'string' ? (v as ChannelRole).duty!.trim() : ''
    if (duty) out[id] = { duty: duty.slice(0, DUTY_MAX) }
  }
  return out
}

/**
 * 派活提示词里的「工作区」一段：主目录、每个文件夹的用途和能不能改、这个成员在哪个文件夹干活（here）。
 * 没有文件夹时空字符串
 */
export function workspaceText(
  folders: readonly ChannelFolder[],
  here: string | null,
  en: boolean,
  omitCurrent = false,
): string {
  if (!folders.length) return ''
  const main = folders[0]
  // 会话已设置工作目录。只读限制、目录用途、额外目录都必须保留。
  if (omitCurrent && folders.length === 1 && here && samePath(main.path, here) && !main.note && !main.readOnly)
    return ''
  const lines = folders.map((f, i) => {
    const tags = [
      i === 0 ? (en ? 'main folder' : '主目录') : '',
      f.readOnly ? (en ? 'read-only: do not change anything here' : '只读，不要改这里的任何文件') : '',
      here && samePath(here, f.path) ? (en ? 'you work here' : '你在这里干活') : '',
    ].filter(Boolean)
    const note = f.note?.trim()
    return `- ${f.path}${tags.length ? (en ? ` (${tags.join('; ')})` : `（${tags.join('；')}）`) : ''}${note ? (en ? `: ${note}` : `：${note}`) : ''}`
  })
  return en
    ? `Folders this channel works in (look in them when the task needs it; stay out of read-only ones when changing files):\n${lines.join('\n')}`
    : `这个频道涉及的文件夹（活需要时去里面找；只读的只看不改）：\n${lines.join('\n')}`
}
