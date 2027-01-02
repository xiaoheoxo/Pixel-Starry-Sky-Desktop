// oh-my-pi 的终端模式。切回时沿 parentId 补轮次。
import { statSync } from 'node:fs'
import type { Item, TuiMark } from '@pixelsky/protocol'
import type { NewerTurns } from '../native/types'
import { entries } from './agents'
import { string, type Message } from './process'
import { messageItems } from './transcript'

/**
 * 会话文件当前的叶子：Pi 只追加写，重新打开时叶子就是最后一条带 id 的条目。
 * 开头的 session 头也有 id（是会话 id，不在 parentId 链上），不算
 */
export function leafOf(list: readonly Message[]): string {
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i]!.type === 'session') continue
    const id = string(list[i]!.id)
    if (id) return id
  }
  return ''
}

/**
 * 切回时补上终端里新聊的：从当前叶子沿 parentId 往回走到切过去时的叶子，中间的消息翻成条目。
 * 走不到（终端里 /tree 换了分支、文件被换掉）返回 null，按「对不上了」处理；mark 不是 Pi 的也返回 null。
 * tail：list 只是切过去之后追加的那段（readSinceMark），一条都没有＝终端里没说话
 */
export function sinceLeaf(list: readonly Message[], mark: TuiMark, cwd: string, tail = false): NewerTurns | null {
  if (!('leaf' in mark)) return null
  const byId = new Map<string, Message>()
  for (const e of list) if (string(e.id)) byId.set(string(e.id), e)
  const path: Message[] = []
  let at = leafOf(list) || (tail ? mark.leaf : '')
  const seen = new Set<string>()
  while (at && at !== mark.leaf) {
    const e = byId.get(at)
    if (!e || seen.has(at)) return null
    seen.add(at)
    path.push(e)
    at = string(e.parentId)
  }
  // 走到了根还没碰到记下的叶子：不在这条分支上
  if (at !== mark.leaf) return null
  const items: Item[] = messageItems(path.reverse(), cwd, 'px-tui')
  const turns = items.filter(i => i.kind === 'user').length
  return { items, turns, shown: turns, gap: 0, leafUuid: null, at: null, base: '' }
}

const fileSize = (file: string): number => {
  try {
    return statSync(file).size
  } catch {
    return 0
  }
}

/** 找叶子只读文件末尾这么多（主会话文件可能有几百 MB，主进程里整份解析会卡住界面） */
const LEAF_WINDOW = 4 * 1024 * 1024

/** 切到终端时的位置：叶子 + 文件大小；末尾一段里找不到带 id 的条目（最后一行特别大）才整份读 */
export function markOfFile(file: string): TuiMark {
  const size = fileSize(file)
  const leaf =
    leafOf(entries(file, undefined, Math.max(0, size - LEAF_WINDOW))) ||
    (size > LEAF_WINDOW ? leafOf(entries(file)) : '')
  return { leaf, size }
}

/** 切回时：Pi 只追加写，只读切过去之后的那段；文件变小了（被重写过）整份读 */
export function readSinceMark(file: string, mark: TuiMark, cwd: string): NewerTurns | null {
  if (!('leaf' in mark)) return null
  const from = mark.size !== undefined && mark.size <= fileSize(file) ? mark.size : 0
  return sinceLeaf(entries(file, undefined, from), mark, cwd, from > 0)
}
