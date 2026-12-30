import type { OpenedSession } from '@pixelsky/protocol'
import type { EngineBridge } from '../../../../preload/engine'
import { tr } from '../../i18n/core'

/** 在页面里拼好再交给 store。若在 preload 重组，跨 contextBridge 时仍会整份同步复制。 */
export async function readSession(
  bridge: Pick<EngineBridge, 'openSession' | 'sessionPage'>,
  id: string,
  current: () => boolean,
): Promise<OpenedSession | undefined> {
  const first = await bridge.openSession(id, true)
  const { snapshot, seq, transfer } = first
  if (!transfer) return first
  const { token, total } = transfer
  const items = snapshot.items.slice()
  const size = items.length
  const get = (offset: number) => bridge.sessionPage({ token, offset }).catch(() => null)
  let complete = false
  try {
    if (!current()) return
    if (!size || !Number.isSafeInteger(total) || total <= size) throw new Error(tr('session.loadInterrupted'))
    let pending = get(size)
    while (items.length < total) {
      // 只提前请求一批，主进程和窗口可以交错处理，始终按 offset 合并。
      const offset = items.length
      const next = offset + size < total ? get(offset + size) : undefined
      const page = await pending
      if (!current()) return
      if (!page || page.seq !== seq || page.offset !== offset || page.items.length !== Math.min(size, total - offset))
        throw new Error(tr('session.loadInterrupted'))
      items.push(...page.items)
      if (next) pending = next
    }
    complete = true
    return { seq, snapshot: { ...snapshot, items } }
  } finally {
    if (!complete) void bridge.sessionPage({ token, offset: null }).catch(() => {})
  }
}
