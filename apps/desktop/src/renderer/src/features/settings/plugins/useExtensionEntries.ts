import { useState, useEffect, useRef, useCallback } from 'react'
import type { ExtensionState, ExtensionEntry, ExtensionKind, McpConfig } from '@pixelsky/protocol'
import type { ActiveWorkspace } from '@/features/editor/target'

export interface Row {
  key: string
  entry: ExtensionEntry
  name: string
  description: string
  component: boolean
  mcp?: McpConfig
}

export const extensionRows = (entries: ExtensionEntry[], kind: ExtensionKind): Row[] =>
  entries.flatMap(e => {
    const own =
      e.kind === kind
        ? [{ key: e.id, entry: e, name: e.name, description: e.description, component: false, mcp: e.mcp }]
        : []
    return [
      ...own,
      ...(e.kind === 'plugin'
        ? e.components
            .filter(c => c.kind === kind)
            .map((c, i) => ({
              key: e.id + ':' + i,
              entry: e,
              name: e.name + ' / ' + c.name,
              description: c.description,
              component: true,
              mcp: c.mcp,
            }))
        : []),
    ]
  })

export function useExtensionEntries(workspace: ActiveWorkspace) {
  const bridge = window.pixelsky?.extensions
  const [state, setState] = useState<ExtensionState | null>(null)
  const [error, setError] = useState<string | null>(null)
  const generation = useRef(0)
  const refresh = useCallback(async (): Promise<void> => {
    const n = ++generation.current
    try {
      const next = await bridge?.state(workspace.ref)
      if (n === generation.current && next) {
        setState(next)
        setError(null)
      }
    } catch (error) {
      if (n === generation.current) setError((error as Error).message)
    }
  }, [bridge, workspace.ref])
  useEffect(() => {
    void refresh()
    return bridge?.onChange(() => void refresh())
  }, [bridge, refresh])

  return { state, error, setError, refresh }
}
