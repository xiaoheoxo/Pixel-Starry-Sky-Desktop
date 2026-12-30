import type { Item, QueuedMessage } from '@pixelsky/protocol'

/** 当前正在处理的用户消息也在队列中，只有后续排队和自动重连需要阻止预测。 */
export const predictionQueueReady = (queue: ReadonlyArray<Pick<QueuedMessage, 'status' | 'reconnect'>>) =>
  queue.every(q => q.status === 'running' && !q.reconnect)

export function predictionModel(choice: string, current: string | null, available: string[], small?: string | null) {
  if (choice === 'same') return current ?? ''
  if (choice) return available.includes(choice) || choice === current ? choice : null
  return (
    (small && available.includes(small) ? small : available.find(m => /mini|nano|(?:^|-)sol(?:-|$)/i.test(m))) ??
    current ??
    ''
  )
}

/** 只截取最近的对话正文。大对话从尾部读，不复制整段历史、文件或工具输出。 */
export function predictionContext(items: readonly Item[], turn?: string): string {
  const lines: string[] = []
  let completed = !turn
  let user = false
  for (let i = items.length - 1; i >= 0 && (lines.length < 4 || (!!turn && !user)); i--) {
    const item = items[i]
    if (item.kind === 'turn_stats' && item.turnId === turn) completed = item.outcome === 'completed'
    if (item.kind !== 'user' && item.kind !== 'assistant') continue
    if (item.kind === 'user') {
      if (!user && turn && (item.reconnect || item.dismissed || item.turnId !== turn)) return ''
      user = true
      if (item.reconnect || item.dismissed) continue
    }
    if (lines.length === 4) continue
    const text = item.text.slice(-600).trim()
    if (text) lines.push(item.kind + ': ' + text)
  }
  return completed && (!turn || user) ? lines.reverse().join('\n') : ''
}

export function canComplete(text: string, minimum: number) {
  return text.length <= 2000 && !/^\s*[/$]/u.test(text) && Array.from(text.trim()).length >= minimum
}

export function firstCharacter(text: string): string {
  return new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text).containing(0)?.segment ?? ''
}
