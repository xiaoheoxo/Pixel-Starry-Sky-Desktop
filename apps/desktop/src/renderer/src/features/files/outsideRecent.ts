// 代码页文件栏「项目外的文件」（docs/ui/scratch-files.md §0）：每个本机项目记最近打开过的项目外文件的完整路径。
// 存在本机 localStorage，读写失败不影响使用；记的是路径，不是副本。
import { useSyncExternalStore } from 'react'
import { isDemo } from '@/data'

export const OUTSIDE_LIMIT = 20
const KEY = isDemo ? 'pixelsky.coding.outside-files.demo.v1' : 'pixelsky.coding.outside-files.v1'
/** 最多记多少个项目，旧的先丢 */
const PROJECT_LIMIT = 50

/** 项目根目录当键：统一斜杠、去掉结尾斜杠；Windows 盘符路径不分大小写 */
export function outsideKey(root: string): string {
  const path = root.replaceAll('\\', '/').replace(/\/+$/, '')
  return /^[a-z]:/i.test(path) ? path.toLowerCase() : path
}

/** 显示用：Windows 盘符路径换回反斜杠 */
export const nativePath = (path: string): string => (/^[a-z]:\//i.test(path) ? path.replaceAll('/', '\\') : path)

const same = (a: string, b: string): boolean => outsideKey(a) === outsideKey(b)

/** 读出保存的数据；坏数据丢掉，不抛错 */
export function parseOutside(raw: unknown): Record<string, string[]> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: Record<string, string[]> = {}
  for (const [key, list] of Object.entries(raw)) {
    if (!Array.isArray(list)) continue
    const items: string[] = []
    for (const item of list) if (typeof item === 'string' && item && !items.some(p => same(p, item))) items.push(item)
    if (items.length) out[key] = items.slice(0, OUTSIDE_LIMIT)
  }
  return out
}

/** 放到最前面：同一个文件去重，最多 OUTSIDE_LIMIT 个 */
export function pushOutside(list: readonly string[], path: string): string[] {
  return [path, ...list.filter(p => !same(p, path))].slice(0, OUTSIDE_LIMIT)
}

let saved: Record<string, string[]> = {}
try {
  saved = parseOutside(JSON.parse(localStorage.getItem(KEY) ?? '{}'))
} catch {
  /* 坏数据从空列表开始 */
}
const listeners = new Set<() => void>()
const EMPTY: string[] = []

function commit(next: Record<string, string[]>): void {
  saved = next
  try {
    localStorage.setItem(KEY, JSON.stringify(saved))
  } catch {
    /* 没有持久化也能用 */
  }
  listeners.forEach(fn => fn())
}

/** 记一条：root 是项目根目录，path 是项目外文件的完整路径 */
export function rememberOutside(root: string, path: string): void {
  if (!root || !path) return
  const key = outsideKey(root),
    list = saved[key] ?? EMPTY
  if (list[0] !== undefined && same(list[0], path)) return
  const rest = Object.entries(saved).filter(([k]) => k !== key)
  commit(Object.fromEntries([[key, pushOutside(list, path)], ...rest.slice(0, PROJECT_LIMIT - 1)]))
}

/** 从列表里去掉（不删文件） */
export function forgetOutside(root: string, path: string): void {
  const key = outsideKey(root),
    list = saved[key]
  if (!list?.some(p => same(p, path))) return
  const next = list.filter(p => !same(p, path))
  const rest = Object.fromEntries(Object.entries(saved).filter(([k]) => k !== key))
  commit(next.length ? { ...rest, [key]: next } : rest)
}

export function useOutsideFiles(root: string | null | undefined): string[] {
  return useSyncExternalStore(
    fn => {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    () => (root ? (saved[outsideKey(root)] ?? EMPTY) : EMPTY),
  )
}
