// 改动里标出 AI 写的行（docs/orca-learn.md ⑫）：按内容认，不记行号。
// 从会话里已完成的文件改动取 AI 加的行（同一行文本写过几次记几次），对比时新版本里改过的行能对上的算 AI 写的；
// 之后自己在编辑器里改过的行文本变了，就对不上、算自己的
import type { Item, SessionSnapshot } from '@pixelsky/protocol'

/** 行文本（去掉首尾空白）→ 出现次数 */
export type LineBag = Map<string, number>

interface Written {
  path: string
  lines: string[]
}

const key = (line: string): string => line.trim()

/** 一条文件改动里 AI 加的行：diff 里 + 开头的；没有 diff 时用新内容 */
function addedLines(change: { diff: string; newText?: string }): string[] {
  if (change.diff)
    return change.diff
      .split('\n')
      .filter(l => l.startsWith('+') && !l.startsWith('+++'))
      .map(l => l.slice(1))
  return change.newText ? change.newText.split('\n') : []
}

// 按 items 数组缓存：引擎每来一个事件只换动过的那个会话的 items
const cache = new WeakMap<readonly Item[], Written[]>()
function written(items: readonly Item[]): Written[] {
  let list = cache.get(items)
  if (!list) {
    list = []
    for (const item of items)
      if (item.kind === 'file_change' && item.status === 'completed')
        for (const change of item.changes)
          if (change.kind !== 'delete')
            list.push({ path: change.path.replaceAll('\\', '/'), lines: addedLines(change) })
    cache.set(items, list)
  }
  return list
}

/**
 * 这个项目打开过的会话里，AI 往这个文件（相对仓库根，/ 分隔）写过的行。
 * 改动记录里的路径可能是绝对路径或相对会话目录的，按结尾对上就算
 * shortcut: 只看这次打开过的会话（快照在内存里的），没打开过的会话里写的认不出；要全认得在主进程按项目存一份
 */
export function aiWrittenLines(
  snapshots: readonly SessionSnapshot[],
  file: string,
  projectId: string | null,
  caseInsensitive: boolean,
): LineBag {
  const bag: LineBag = new Map()
  const norm = (p: string) => (caseInsensitive ? p.toLowerCase() : p)
  const want = norm(file)
  for (const snap of snapshots) {
    if (projectId && snap.record.projectId !== projectId) continue
    for (const w of written(snap.items)) {
      const path = norm(w.path).replace(/^\.\//, '')
      if (path !== want && !path.endsWith('/' + want)) continue
      for (const line of w.lines) {
        const k = key(line)
        if (k) bag.set(k, (bag.get(k) ?? 0) + 1)
      }
    }
  }
  return bag
}

/** 两份内容一样（引擎每个事件都换快照，内容没变时沿用上一份，对比编辑器就不用重配） */
export function sameBag(a: LineBag, b: LineBag): boolean {
  if (a.size !== b.size) return false
  for (const [k, n] of a) if (b.get(k) !== n) return false
  return true
}

/**
 * 新版本里改过的行逐行对：能从 AI 写过的行里取到一份就算 AI 写的（取走一份，同样的行 AI 只写过一次就只认一行）。
 * 空行不算谁的（null）
 * shortcut: 「}」这种很短的行 AI 写过一次就会被认成 AI 的，可能多认；真有人在意再按长度或上下文收紧
 */
export function markAiLines(changed: readonly string[], bag: LineBag): Array<boolean | null> {
  const left = new Map(bag)
  return changed.map(line => {
    const k = key(line)
    if (!k) return null
    const n = left.get(k) ?? 0
    if (n <= 0) return false
    left.set(k, n - 1)
    return true
  })
}
