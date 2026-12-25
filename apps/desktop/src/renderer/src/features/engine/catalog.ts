import { useEffect, useSyncExternalStore } from 'react'
import type { EngineCatalog, EngineId } from '@pixelsky/protocol'
import { bridge } from './store'
import { useEngineState } from './store'
import { getMachines, useMachines } from '@/features/machines/store'
import { isDemo } from '@/data'
import { demo } from '@/data/demo'
import { catalogSignature } from './catalogSignature'

const catalogs: Record<string, EngineCatalog> = {}
const pending = new Set<string>(),
  // 请求还没回来时签名又变了（例如刚打开菜单就点了重新检测）：回来后再取一次，别留着按旧参数取到的
  dirty = new Set<string>(),
  listeners = new Set<() => void>()
function load(engine: EngineId, key: string, machine: string, account?: string): void {
  if (!bridge) return
  if (pending.has(key)) {
    if (!account) dirty.add(key)
    return
  }
  pending.add(key)
  void bridge
    .catalog(engine, false, account)
    .then(value => {
      if (getMachines().currentId === machine) catalogs[key] = value
      listeners.forEach(fn => fn())
    })
    .catch(() => {})
    .finally(() => {
      pending.delete(key)
      if (dirty.delete(key)) load(engine, key, machine, account)
    })
}
/**
 * 只读已经取到的目录，不触发读取（侧栏每一行都用，免得每行发一次请求）。
 * shortcut: 还没有哪个界面取过时是 null，输入框一出现就会取；要一启动就有时在侧栏顶上取一次
 */
export function useLoadedCatalog(engine: EngineId): EngineCatalog | null {
  const key = useMachines().currentId + ':' + engine
  return useSyncExternalStore(
    fn => {
      listeners.add(fn)
      return () => {
        listeners.delete(fn)
      }
    },
    () => catalogs[key] ?? null,
    // 测试里用服务端渲染
    () => null,
  )
}
/** enabled 为假时不取（hook 不能按条件调用，调用方用它关掉） */
export function useEngineCatalog(engine: EngineId, enabled = true, account?: string): EngineCatalog | null {
  const { currentId } = useMachines(),
    key = currentId + ':' + engine + (account ? ':' + account : '')
  const signature = useEngineState(state =>
    catalogSignature(
      state.engines.find(value => value.id === engine),
      state.config?.[engine],
      state.detectGen,
    ),
  )
  useEffect(() => {
    if (enabled) load(engine, key, currentId, account)
  }, [engine, signature, key, currentId, enabled, account])
  return useSyncExternalStore(
    fn => {
      listeners.add(fn)
      return () => {
        listeners.delete(fn)
      }
    },
    // 演示模式没有引擎进程：Codex / Antigravity 用演示目录（③ ChatGPT / ④ Google 授权要列模型），其它照旧没有
    () =>
      enabled
        ? (catalogs[key] ??
          (isDemo && engine === 'codex'
            ? demo().engines.codexCatalog
            : isDemo && engine === 'antigravity'
              ? (demo().engines.agyCatalog ?? null)
              : null))
        : null,
  )
}
