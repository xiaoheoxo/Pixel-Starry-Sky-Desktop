// 排队的几条一起发（docs/orca-learn.md 第 1 条）：宿主合并、界面算按钮上的数共用这一份规则
import { MAX_FILE_COUNT } from './files'
import { MAX_IMAGE_COUNT, MAX_IMAGE_TOTAL } from './images'
import type { QueuedMessage, QueueSettings } from './types'

export const sameQueueSettings = (a: QueueSettings, b: QueueSettings): boolean =>
  a.subscription?.engine === b.subscription?.engine &&
  a.subscription?.id === b.subscription?.id &&
  a.model === b.model &&
  a.effort === b.effort &&
  a.platform?.groupId === b.platform?.groupId &&
  a.platform?.account === b.platform?.account &&
  (a.provider?.id ?? null) === (b.provider?.id ?? null) &&
  // 旧排队项没有引擎：按会话当前引擎算，和任何引擎都算相同
  (a.engine ?? b.engine) === (b.engine ?? a.engine)

/** 还没发过、普通的排队消息才能合；频道任务有独立回执，斜杠命令要原样单独发 */
const mergeable = (q: QueuedMessage): boolean =>
  q.status === 'queued' &&
  q.mode === 'normal' &&
  !q.origin &&
  !q.held &&
  !q.direct &&
  !q.reconnect &&
  !q.error &&
  !q.messageUuid &&
  !q.text.trimStart().startsWith('/')

/**
 * 能一起发的几条：从第一条等着发的开始，往后连着的、设置和它相同的；不到 2 条返回空。
 * 只取连着的一段，不跨过设置不同或发过的那条，合完顺序不变
 */
export function mergeableRun(queue: readonly QueuedMessage[]): string[] {
  const start = queue.findIndex(q => q.status === 'queued' && !q.held)
  const head = queue[start]
  if (!head || !mergeable(head)) return []
  const run = [head.id]
  let images = head.attachments?.length ?? 0,
    bytes = head.attachments?.reduce((sum, i) => sum + i.bytes, 0) ?? 0,
    files = head.files?.length ?? 0
  for (const q of queue.slice(start + 1)) {
    if (!mergeable(q) || !sameQueueSettings(q.settings, head.settings)) break
    // 合完仍要放得进一条消息：图片张数、总大小，文件个数
    // shortcut: 文本文件合计字数（MAX_FILE_TEXT_TOTAL）不算，排队里带一堆大文本文件再合并的少见，碰到再加
    images += q.attachments?.length ?? 0
    bytes += q.attachments?.reduce((sum, i) => sum + i.bytes, 0) ?? 0
    files += q.files?.length ?? 0
    if (images > MAX_IMAGE_COUNT || bytes > MAX_IMAGE_TOTAL || files > MAX_FILE_COUNT) break
    run.push(q.id)
  }
  return run.length >= 2 ? run : []
}

/** 合成一条：按顺序空一行拼起来，图片、文件都带上；id、时间、设置用第一条的 */
export function mergeQueuedMessages(items: readonly QueuedMessage[]): QueuedMessage {
  const [first] = items
  const attachments = items.flatMap(q => q.attachments ?? [])
  const files = items.flatMap(q => q.files ?? [])
  return {
    ...first!,
    text: items.map(q => q.text.trim()).join('\n\n'),
    attachments: attachments.length ? attachments : undefined,
    files: files.length ? files : undefined,
  }
}
