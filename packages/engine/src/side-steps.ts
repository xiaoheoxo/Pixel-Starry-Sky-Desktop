// 旁聊查了什么：各引擎的工具调用 → 界面显示的一步（docs/ui/rewind-fork-sidechat.md §3）
import type { SideStep } from '@pixelsky/protocol'

/** Claude Code、像素星空、oh-my-pi 的工具（名字大小写不同）；认不出的不显示 */
export function sideToolStep(name: string, input: Record<string, unknown>): SideStep | null {
  const text = (...keys: string[]): string => {
    for (const key of keys) if (typeof input[key] === 'string' && input[key]) return input[key]
    return ''
  }
  switch (name.toLowerCase().replaceAll('_', '')) {
    case 'read': {
      const target = text('file_path', 'path')
      // oh-my-pi 的 read 也能读网址
      return { kind: /^https?:/i.test(target) ? 'web' : 'read', target }
    }
    case 'ls':
      return { kind: 'read', target: text('path') || '.' }
    case 'grep':
    case 'glob':
    case 'find':
      return { kind: 'search', target: text('pattern', 'path') }
    case 'websearch':
      return { kind: 'web', target: text('query') }
    case 'webfetch':
      return { kind: 'web', target: text('url') }
    default:
      return null
  }
}

/** Codex 的条目：读文件和搜索都是跑命令，按它自己认出的 commandActions 说；网页搜索开始时还没有搜索词，等完成 */
export function codexSideSteps(method: string, item: Record<string, unknown>): SideStep[] {
  const str = (value: unknown): string => (typeof value === 'string' ? value : '')
  if (method === 'item/completed') return item.type === 'webSearch' ? [{ kind: 'web', target: str(item.query) }] : []
  if (item.type === 'imageView') return [{ kind: 'read', target: str(item.path) }]
  if (item.type !== 'commandExecution') return []
  const actions = Array.isArray(item.commandActions) ? (item.commandActions as Record<string, unknown>[]) : []
  if (!actions.length) return [{ kind: 'run', target: str(item.command) }]
  return actions.map(a =>
    a.type === 'read'
      ? { kind: 'read', target: str(a.path) || str(a.name) }
      : a.type === 'listFiles'
        ? { kind: 'read', target: str(a.path) || '.' }
        : a.type === 'search'
          ? { kind: 'search', target: str(a.query) || str(a.path) }
          : { kind: 'run', target: str(a.command) },
  )
}
