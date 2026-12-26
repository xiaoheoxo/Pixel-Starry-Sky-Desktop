import {
  ENGINES,
  MCP_ENGINES,
  supportsMcpTransport,
  type ExtensionEntry,
  type ExtensionEngine,
  type ExtPackInfo,
  type ExtMcpServer,
  type McpConfig,
  type McpServerTool,
  type EngineId,
  type McpReport,
} from '@pixelsky/protocol'
import { tr } from '@/i18n/core'
import { isContributionActive } from '@/features/extpacks/model'
import { buildConnectors, normalize, type Connector } from '@/features/panel/connectors/connectorsModel'
import { extensionRows } from '../plugins/useExtensionEntries'

export const statusKeys = {
  connected: 'connectors.statusConnected',
  passed: 'mcp.passed',
  idle: 'mcp.unchecked',
  configured: 'plugins.configured',
  pending: 'mcp.checking',
  failed: 'mcp.failed',
  auth: 'connectors.statusAuth',
  disabled: 'plugins.disabled',
  sessionOff: 'mcp.sessionOff',
  approval: 'mcp.approval',
} as const
export type Status = keyof typeof statusKeys
export type Range = 'all' | 'global' | 'project'
export interface Server {
  key: string
  name: string
  description: string
  config?: McpConfig
  scope: Exclude<Range, 'all'>
  engines: ExtensionEngine[]
  status: Status
  entry?: ExtensionEntry
  pack?: { source: ExtPackInfo; server: ExtMcpServer; active: boolean }
  live?: Connector
  tools: McpServerTool[]
}
export function engineName(id: ExtensionEngine) {
  return id === 'pixel' ? tr('engine.pixel.name') : ENGINES[id].name
}
export function managed(row: Server) {
  return row.entry?.origin === 'managed' && row.entry.kind === 'mcp' ? row.entry : null
}
export function serverRows(
  entries: ExtensionEntry[],
  packs: ExtPackInfo[],
  engine?: EngineId,
  report?: McpReport | null,
): Server[] {
  const rows: Server[] = extensionRows(entries, 'mcp').map(({ key, name, description, entry, mcp }) => {
    const check = entry.check?.status
    const status: Status = !entry.enabled
      ? 'disabled'
      : entry.error || check === 'error'
        ? 'failed'
        : check === 'auth'
          ? 'auth'
          : check === 'connected'
            ? 'passed'
            : entry.origin === 'native' || entry.kind === 'plugin'
              ? 'configured'
              : 'idle'
    return {
      key,
      name,
      description,
      config: mcp,
      scope: entry.scope.kind,
      engines: entry.engines ?? ['claude'],
      entry,
      status,
      tools: entry.check?.tools ?? [],
    }
  })
  for (const pack of packs) {
    if (pack.shadowedBy) continue
    pack.manifest?.contributes.mcpServers?.forEach((server, index) => {
      const permission = pack.mcp?.find(x => x.name === server.name)
      const active = isContributionActive(pack, 'mcpServers', index)
      const status: Status = !active
        ? 'disabled'
        : !permission?.approved
          ? 'approval'
          : permission.noProgram
            ? 'failed'
            : permission.missing.length
              ? 'auth'
              : 'configured'
      rows.push({
        key: `pack:${pack.key}:${index}`,
        name: server.name,
        description: pack.id ?? '',
        scope: 'global',
        engines: MCP_ENGINES.filter(e => supportsMcpTransport(e, server.type)),
        config: server,
        status,
        pack: { source: pack, server, active },
        tools: [],
      })
    })
  }
  if (!engine || !report?.live) return rows
  // 只把会话报告挂在唯一匹配的配置上。不同来源、项目与全局可以同名。
  const connectors = buildConnectors(engine, report, entries, {})
  for (const c of connectors) {
    const matches = rows.filter(row => {
      if (row.status === 'disabled' || row.status === 'approval' || !row.engines.some(e => e === engine)) return false
      if (row.entry?.kind === 'plugin')
        return (
          c.config?.entryId === row.entry.id && normalize(c.name).endsWith(normalize(row.name.split(' / ').at(-1)!))
        )
      return normalize(row.name) === normalize(c.name)
    })
    if (matches.length !== 1) continue
    const row = matches[0]
    row.live = c
    row.status = c.status === 'disabled' ? 'sessionOff' : c.status
    row.tools = c.tools
  }
  return rows
}
