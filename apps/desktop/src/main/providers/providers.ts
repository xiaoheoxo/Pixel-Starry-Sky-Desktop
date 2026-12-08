// 自定义 API（docs/ui/custom-api.md §4.4）：接口配置的 IPC。Key 只在主进程里，设置页拿到的都打了码
import { join } from 'node:path'
import { app } from 'electron'
import type { CloudModelReference } from '@pixelsky/protocol'
import type { ModelInfo, ProviderInput } from '../../shared/types/providers'
import type { AppContext } from '../app/context'
import { systemCipher } from '../app/system-cipher'
import { parseModelInfo, ProviderStore } from '../core/providers/store'
import { importCcSwitch, scanCcSwitch } from '../core/providers/cc-switch'
import { relayBilling } from '../core/providers/relay'
import { fetchModels, testProvider } from '../core/providers/upstream'
import * as ipc from '../ipc/guard'

const providerId = (id: unknown): string => {
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw new Error('无效的接口')
  return id
}

/**
 * 给自定义接口的模型补资料（docs/magpie-learn.md 第 1 条）：按模型名查公开模型目录，有变化才写盘。
 * 查询失败、联网目录关着（返回空）时什么都不改
 */
export async function fillModelInfo(
  store: ProviderStore,
  lookup: (ids: readonly string[]) => Promise<Record<string, CloudModelReference>>,
): Promise<boolean> {
  const ids = store.modelIds()
  if (!ids.length) return false
  const refs = await lookup(ids).catch(() => ({}) as Record<string, CloudModelReference>)
  const found: Record<string, ModelInfo> = {}
  for (const [id, ref] of Object.entries(refs)) {
    const info = parseModelInfo({ context: ref.context, images: ref.input?.image, audio: ref.input?.audio })
    if (info) found[id] = info
  }
  return store.setModelInfo(found)
}

/** 引擎宿主起来后、每次保存接口后调用；宿主还没起来就跳过 */
export function refreshModelInfo(ctx: AppContext): void {
  const store = ctx.providers
  const engine = ctx.engine
  if (!store || !engine) return
  void fillModelInfo(store, ids => engine.modelDisplayReferences(ids)).then(changed => {
    if (changed) ctx.events.broadcast('providers:changed', store.state())
  })
}

export function initProviders(ctx: AppContext): ProviderStore {
  const store = new ProviderStore(join(app.getPath('userData'), 'providers'), systemCipher)
  const changed = (): void => ctx.events.broadcast('providers:changed', store.state())
  const upstream = (url: string, init: RequestInit): Promise<Response> => fetch(url, init)

  ipc.handle('providers:list', () => store.state())
  ipc.handle('providers:save', (_e, input: unknown) => {
    const view = store.save(input as ProviderInput)
    changed()
    refreshModelInfo(ctx)
    return view
  })
  ipc.handle('providers:remove', (_e, id: unknown) => {
    store.remove(providerId(id))
    changed()
  })
  // 测试连接、读取模型都收对话框里的配置（可能还没保存）；Key 留空时沿用已保存的
  ipc.handle('providers:test', (_e, input: unknown) => testProvider(store.draft(input as ProviderInput), upstream))
  ipc.handle('providers:models', (_e, input: unknown) => fetchModels(store.draft(input as ProviderInput), upstream))
  ipc.handle('providers:ccSwitch', () => scanCcSwitch(store))
  ipc.handle('providers:ccSwitchImport', (_e, refs: unknown) => {
    if (!Array.isArray(refs) || refs.length > 200 || refs.some(r => typeof r !== 'string' || r.length > 300))
      throw new Error('参数不对')
    const count = importCcSwitch(store, refs as string[])
    if (count) {
      changed()
      refreshModelInfo(ctx)
    }
    return count
  })
  ipc.handle('providers:billing', (_e, input: unknown) => relayBilling(store.draft(input as ProviderInput), upstream))
  return store
}
