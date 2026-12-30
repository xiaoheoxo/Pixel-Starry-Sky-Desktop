import { useEffect, useMemo, useRef, useState } from 'react'
import type { ComposerController } from '@/features/engine'
import { usePlatform } from '@/features/account/platform'
import { useProviders } from '@/features/account/providers'
import { useEngineCatalog } from '@/features/engine/catalog'
import { getEngineState } from '@/features/engine/store'
import { predictionSettings, usePredictionSettings } from '@/features/settings/prediction'
import { predictionContext, predictionModel } from './prediction'

export interface Completion {
  delay: number
  minimum: number
  ask: (draft: string, signal: AbortSignal, turn?: string) => Promise<string>
}

export function usePrediction(live: ComposerController | undefined, enabled: boolean, empty: boolean) {
  const settings = usePredictionSettings()
  const platform = usePlatform('codex')
  const providers = useProviders()
  const subscription = live?.subscription?.engine === 'codex' ? live.subscription.id : undefined
  const catalog = useEngineCatalog(
    'codex',
    settings.inline && live?.source === 'self' && live.engine?.id === 'codex',
    subscription,
  )
  const { sessionId = null, source, providerId, groupId, model, turnId, state } = live ?? {}
  const active =
    enabled && live?.engine?.id === 'codex' && !live.pendingEngine && !live.pendingSource && !live.pendingAccount
  const completion = useMemo<Completion | null>(() => {
    if (!active || !source || (!settings.inline && !settings.next)) return null
    const api = window.pixelsky?.ai
    if (!api) return null
    const provider = source === 'custom' ? providers.providers.find(p => p.id === providerId) : null
    const group = source === 'platform' ? platform.groups.find(g => g.id === groupId) : null
    if ((source === 'custom' && !provider) || (source === 'platform' && (!group || !platform.email))) return null
    const available = group?.models ?? (provider?.models ?? catalog?.models ?? []).map(m => m.id)
    const selected = predictionModel(settings.model, model ?? null, available, provider?.smallModel)
    if (selected === null || (!selected && source !== 'self')) return null
    return {
      minimum: settings.minimum,
      delay: settings.delay,
      async ask(text, signal, turn) {
        const snap = sessionId ? getEngineState().snapshots[sessionId] : null
        if (signal.aborted || snap?.turnId || (sessionId && !snap) || predictionSettings() !== settings) return ''
        const context = predictionContext(snap?.items ?? [], turn)
        if (turn && !context) return ''
        const requestId = crypto.randomUUID()
        const stop = () => {
          void api.cancel(requestId).catch(() => {})
        }
        signal.addEventListener('abort', stop, { once: true })
        try {
          const result = await api.optimizePrompt({
            requestId,
            source: source === 'self' ? 'codex' : source,
            groups: group ? [group.id] : [],
            providerId: provider?.id ?? null,
            model: selected,
            text,
            context,
            prediction: {
              kind: turn ? 'next' : 'inline',
              turnId: turn,
              sessionId,
              perMinute: settings.perMinute,
              account: group ? platform.email : source === 'self' ? (subscription ?? null) : null,
            },
          })
          return !signal.aborted && predictionSettings() === settings && result.ok ? result.message : ''
        } catch {
          return ''
        } finally {
          signal.removeEventListener('abort', stop)
        }
      },
    }
  }, [
    active,
    source,
    groupId,
    providerId,
    model,
    settings,
    platform.groups,
    platform.email,
    providers.providers,
    catalog,
    sessionId,
    subscription,
  ])

  // 只预测在当前输入框中看到结束的那一轮，不给打开的旧对话补发请求。
  const pending = useRef<{ sessionId: string; turn: string } | null>(null)
  const [suggestion, setSuggestion] = useState<{ owner: Completion; text: string } | null>(null)
  const next = settings.next && source !== 'self' && empty ? completion : null
  useEffect(() => {
    setSuggestion(null)
    if (!next || !sessionId) {
      pending.current = null
      return
    }
    if (turnId) {
      pending.current = { sessionId, turn: turnId }
      return
    }
    if (state !== 'idle' || pending.current?.sessionId !== sessionId) return
    const { turn } = pending.current
    pending.current = null
    const abort = new AbortController()
    void next.ask('', abort.signal, turn).then(s => {
      if (!abort.signal.aborted && s) setSuggestion({ owner: next, text: s })
    })
    return () => abort.abort()
  }, [next, sessionId, turnId, state])
  return {
    suggestion: next && suggestion?.owner === next && state === 'idle' ? suggestion.text : '',
    dismiss: () => setSuggestion(null),
    inline: settings.inline && state === 'idle' && !turnId ? completion : null,
  }
}
