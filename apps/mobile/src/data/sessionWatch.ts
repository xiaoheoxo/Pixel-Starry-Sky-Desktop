import type { DesktopLink } from '@/connection'

// 同一条连接的同一个会话在网关只有一份订阅，最后一个读者退出才取消。
const readers = new WeakMap<DesktopLink, Map<string, number>>()

export function retainSession(link: DesktopLink, id: string): () => void {
  let counts = readers.get(link)
  if (!counts) readers.set(link, (counts = new Map()))
  counts.set(id, (counts.get(id) ?? 0) + 1)
  return () => {
    const n = counts.get(id)! - 1
    if (n > 0) counts.set(id, n)
    else {
      counts.delete(id)
      if (link.state === 'ready') link.call('unwatch', id).catch(() => undefined)
    }
  }
}
