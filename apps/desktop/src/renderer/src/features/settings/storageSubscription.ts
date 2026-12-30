/** 各项设置自己处理读写、默认值和跨窗口事件。只有第一个订阅者挂全局监听，最后一个离开时解除。 */
export function storageSubscription(onStorage: (event: StorageEvent) => void) {
  const listeners = new Set<() => void>()
  const subscribe = (listener: () => void): (() => void) => {
    if (!listeners.size) window.addEventListener('storage', onStorage)
    listeners.add(listener)
    return () => {
      if (listeners.delete(listener) && !listeners.size) window.removeEventListener('storage', onStorage)
    }
  }
  return { subscribe, notify: () => listeners.forEach(listener => listener()) }
}
