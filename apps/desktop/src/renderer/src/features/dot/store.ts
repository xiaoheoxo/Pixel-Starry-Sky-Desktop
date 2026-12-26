import { dotError } from './errors'
import { useEffect, useSyncExternalStore } from 'react'
import { isDemo } from '@/data'
import { useMachines } from '@/features/machines/store'
import type { DotCatalogState } from '../../../../shared/types/dot-chat'
import { dotRoomKey, dotViewCache } from './viewCache'
import { dotImageCache } from './imageCache'

/**
 * 主进程按账号读取 Dot 目录，eligible 表示至少一个账号有权访问。
 * checked 用来避免启动时还没核对就关闭 Dot 标签。
 */
let state: DotCatalogState & { loading: boolean; checked: boolean } = {
  eligible: false,
  entries: [],
  errors: [],
  unread: [],
  loading: false,
  checked: false,
}
const listeners = new Set<() => void>()
let pending: Promise<void> | null = null
let started = false
let accountKey = ''
const publish = (): void => listeners.forEach(fn => fn())

export function refreshDots(): Promise<void> {
  if (pending) return pending
  const api = window.pixelsky?.dotChat
  if (!api) return Promise.resolve()
  state = { ...state, loading: true }
  publish()
  pending = api
    .catalog(true)
    .then(
      next => {
        const authorizedRooms = new Set(next.entries.map(dotRoomKey))
        dotViewCache.retain(authorizedRooms)
        dotImageCache.retain(authorizedRooms)
        state = { ...next, loading: false, checked: true }
      },
      error => {
        state = { ...state, loading: false, errors: [dotError(error)] }
      },
    )
    .finally(() => {
      pending = null
      publish()
    })
  return pending
}

export function useDots() {
  useEffect(() => {
    if (started) return
    started = true
    window.pixelsky?.engine.onEvent(event => {
      if (event.kind !== 'engine_accounts' || event.accounts.engine !== 'codex') return
      const key = JSON.stringify(event.accounts.accounts.map(a => [a.id, a.email, a.label, a.plan, a.status]))
      if (accountKey === key) return
      accountKey = key
      // 列表刷新本身也会广播账号；只在账号内容改变时触发，避免循环查询。
      window.setTimeout(async () => {
        // 多账号目录可能还在请求中，账号变更后要再用新列表核对一次。
        await pending
        if (accountKey !== key) return
        void refreshDots()
      }, 500)
    })
    // 未读变了（docs/ui/dot-optimize.md §7 #3）：主进程查到新消息、或用户看过了
    window.pixelsky?.dotChat?.onChange?.(change => {
      state = { ...state, unread: change.unread }
      publish()
    })
    void refreshDots()
  }, [])
  return useSyncExternalStore(
    fn => {
      listeners.add(fn)
      return () => {
        listeners.delete(fn)
      }
    },
    () => state,
    () => state,
  )
}

/** 模型菜单走当前 Codex 账号的主 Dot，不能借用侧栏里其它账号的权限。 */
export function useDotMenuAvailable(current: string | undefined): boolean {
  const machine = useMachines().currentId
  const { entries } = useDots()
  return isDemo || machine !== 'local' || entries.some(e => e.account === current && e.status === 'active')
}
