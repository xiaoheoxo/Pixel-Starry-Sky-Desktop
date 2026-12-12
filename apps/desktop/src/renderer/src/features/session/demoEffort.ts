import { useState } from 'react'
import { EFFORT_PANEL_FACTORY, type Effort } from '@pixelsky/protocol'
import { useEngineCatalog } from '@/features/engine/catalog'
import type { SourceMenuController } from '@/features/engine'
import type { EffortMenuController } from './ComposerMenus'

const FALLBACK: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max']

/**
 * 演示模式的推理强度菜单：档位取演示目录里当前模型报的（GPT-6.3 Astra 有 Persistent），
 * 选择只改内存，「设为默认」什么也不做
 */
export function useDemoEffortController(source: SourceMenuController): EffortMenuController {
  const engineId = source.engine?.id ?? 'claude'
  const model = useEngineCatalog(engineId)?.models?.find(m => m.id === source.model)
  const efforts = model?.efforts?.length ? model.efforts : FALLBACK
  const fallback = model?.defaultEffort ?? EFFORT_PANEL_FACTORY.effort
  const [s, setS] = useState({
    effort: null as Effort | null,
    ultracode: false,
    fast: false,
    thinkingSummaries: true,
    longCache: false,
    autoCheck: false,
  })
  const set = (patch: Partial<typeof s>): void => setS(v => ({ ...v, ...patch }))
  return {
    engine: source.engine,
    effortEngine: engineId,
    effort: s.effort && efforts.includes(s.effort) ? s.effort : fallback,
    efforts,
    setEffort: effort => set({ effort }),
    effortDefaults: { ...EFFORT_PANEL_FACTORY, effort: fallback },
    saveEffortDefaults: async () => undefined,
    ultracodeSupported: engineId === 'claude',
    ultracodeAvailable: true,
    ultracode: s.ultracode,
    setUltracode: ultracode => set({ ultracode }),
    fastSupported: engineId === 'codex',
    fastAvailable: true,
    fastBlocked: null,
    fastHint: null,
    fastPending: false,
    fast: s.fast,
    setFast: fast => set({ fast }),
    ultrafastAvailable: false,
    ultrafastCost: null,
    ultrafast: false,
    setUltrafast: () => undefined,
    thinkingSupported: true,
    thinkingSummaries: s.thinkingSummaries,
    setThinkingSummaries: thinkingSummaries => set({ thinkingSummaries }),
    longCacheSupported: engineId === 'claude',
    longCache: s.longCache,
    longCacheDefault: false,
    setLongCache: longCache => set({ longCache }),
    running: false,
    sessionId: null,
    draftAutoCheck: s.autoCheck,
    setDraftAutoCheck: autoCheck => set({ autoCheck }),
  }
}
