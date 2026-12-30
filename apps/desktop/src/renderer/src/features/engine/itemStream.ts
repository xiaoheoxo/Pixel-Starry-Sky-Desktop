import { reduce, type EngineEvent, type Item, type SessionSnapshot } from '@pixelsky/protocol'

// 只有经 reduce 确认过的增量能沿用版本。弱键的值是空标记，不能从新版一路引用回首份历史。
const histories = new WeakMap<readonly Item[], object>()
const textRuns = new WeakMap<SessionSnapshot, object>()

function version<T extends object>(versions: WeakMap<T, object>, key: T): object {
  let token = versions.get(key)
  if (!token) {
    token = {}
    versions.set(key, token)
  }
  return token
}

export const historyVersion = (items: readonly Item[]): object => version(histories, items)

export function reduceSession(snapshot: SessionSnapshot, event: EngineEvent): SessionSnapshot {
  const next = reduce(snapshot, event)
  if (next.items === snapshot.items) return next
  if (event.type === 'item_delta') {
    histories.set(next.items, historyVersion(snapshot.items))
    // 命令输出可能让后台的端口发现产生结果，只有纯文字的连续增量对隐藏标签合并。
    if (event.field === 'text') textRuns.set(next, version(textRuns, snapshot))
  } else if (
    (event.type === 'item_started' || event.type === 'item_completed') &&
    next.items.length > snapshot.items.length &&
    event.item.kind !== 'user' &&
    event.item.kind !== 'turn_stats' &&
    event.item.kind !== 'file_change'
  ) {
    // 末尾新加普通行不影响已经完成的轮次，替换（即使等长）、截断和重置仍重建。
    histories.set(next.items, historyVersion(snapshot.items))
  }
  return next
}

/** 一个订阅一份。切回前台会创建新选择器，首读就是最新快照。 */
export function snapshotSelector(id: string | null, visible: boolean) {
  let previous: SessionSnapshot | null = null
  return (state: { snapshots: Record<string, SessionSnapshot> }): SessionSnapshot | null => {
    const snapshot = id ? (state.snapshots[id] ?? null) : null
    if (visible || snapshot === previous) return snapshot
    if (snapshot && previous && textRuns.has(snapshot) && textRuns.get(snapshot) === textRuns.get(previous))
      return previous
    previous = snapshot
    return snapshot
  }
}
