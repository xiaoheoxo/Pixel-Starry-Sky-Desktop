import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { CallToolRequestSchema, ListToolsRequestSchema, type Tool } from '@modelcontextprotocol/sdk/types.js'
import type { EngineHost } from '@pixelsky/engine'
import {
  CHAT_PROJECT_ID,
  supportsSessionTools,
  type ExtPackInfo,
  type ExtSessionToolSettings,
  type ExtSessionToolOperation,
  type SessionRecord,
} from '@pixelsky/protocol'
import { machineOf } from '../machines/identity'
import { ExtensionSessionReceipts } from './extension-session-receipts'
import { createExtensionSession, creationReceipt, sessionCreationFields } from './extension-session-create'
import { parseCreationRequest, type RequestedSession, type ResolvedSession } from './extension-session-selection'
import { integer, localMcpHttp, READ_ONLY, toolText, type LocalMcpEntry, type ToolArgs } from './local-mcp'
import { LIST_DEFAULT, LIST_MAX, listThreads, readThread } from './threads-mcp'

export const EXT_SESSION_SERVER_NAME = 'pixelsky_extension_sessions'

interface Context {
  engine(): EngineHost | null
  packs(): ExtPackInfo[]
  restricted(sourceId: string): boolean
  resolveCreation?(engine: EngineHost, input: RequestedSession): Promise<ResolvedSession>
}

export interface ExtensionSessionServer {
  entry(record: SessionRecord): Promise<LocalMcpEntry | null>
  close(): void
}

function enabledSettings(pack: ExtPackInfo, op: ExtSessionToolOperation): ExtSessionToolSettings | undefined {
  const settings = pack.options.sessionTools
  const declaration = pack.manifest?.contributes.sessionTools?.[0]
  if (
    pack.live &&
    pack.enabled &&
    supportsSessionTools(pack.source, pack.id, pack.key) &&
    settings &&
    settings.packId === pack.id &&
    settings.apiVersion === declaration?.apiVersion &&
    declaration.operations.includes(op) &&
    (op === 'read' ? settings.allowRead : settings.allowSend)
  )
    return settings
  return undefined
}

function string(args: ToolArgs, name: string, max = 128): string {
  const raw = args[name]
  if (typeof raw !== 'string' || !raw.trim() || raw.length > max) throw new Error(`参数 ${name} 无效`)
  return raw.trim()
}

const discoveryFields = { query: { type: 'string' }, limit: { type: 'integer' }, offset: { type: 'integer' } }

function discover<T>(entries: T[], args: ToolArgs, text: (entry: T) => string) {
  const query = args.query === undefined ? '' : string(args, 'query').toLowerCase()
  const limit = Math.min(Math.max(integer(args, 'limit') ?? LIST_DEFAULT, 1), LIST_MAX)
  const offset = Math.max(integer(args, 'offset') ?? 0, 0)
  const matches = entries.filter(entry => !query || text(entry).toLowerCase().includes(query))
  return {
    items: matches.slice(offset, offset + limit),
    next_offset: offset + limit < matches.length ? offset + limit : null,
  }
}

interface Descriptor {
  name: string
  op: ExtSessionToolOperation
  description: string
  properties: NonNullable<Tool['inputSchema']['properties']>
  required: string[]
}

const descriptors: Descriptor[] = [
  {
    name: 'list_sessions',
    op: 'read',
    description: '列出本机其他可互联的会话。',
    properties: { query: { type: 'string' }, limit: { type: 'integer' } },
    required: [],
  },
  {
    name: 'read_session',
    op: 'read',
    description: '只读查询原会话最近数轮历史，供参考。读取历史不会向当前会话或目标会话派发新任务。',
    properties: { id: { type: 'string' }, turn: { type: 'integer' }, count: { type: 'integer' } },
    required: ['id'],
  },
  {
    name: 'list_targets',
    op: 'send',
    description: '查找可以发送的目标会话。只返回会话标题、ID 和所属项目，不返回消息、回复或历史。',
    properties: discoveryFields,
    required: [],
  },
  {
    name: 'send_session',
    op: 'send',
    description:
      '向指定原会话派活，进入目标会话的原生队列，按目标会话现有规则执行。paused 表示等待恢复队列。查询进度用 session_receipt；同一次投递重试用原 request_id 和原参数。',
    properties: { id: { type: 'string' }, request_id: { type: 'string' }, text: { type: 'string' } },
    required: ['id', 'request_id', 'text'],
  },
  {
    name: 'session_receipt',
    op: 'send',
    description: '用同一扩展和调用会话下的原 request_id 查询投递回执；不重发。',
    properties: { request_id: { type: 'string' } },
    required: ['request_id'],
  },
  {
    name: 'list_projects',
    op: 'create',
    description: '查找可以新建会话的本机项目（含普通对话）。返回名称和项目 ID，不返回目录路径。',
    properties: discoveryFields,
    required: [],
  },
  {
    name: 'create_session',
    op: 'create',
    description:
      '新建会话，可用 first_message 给新会话派发首个任务。不传 project_id 时使用当前会话所属项目或普通对话；跨项目通过 list_projects 查找 ID。引擎、来源、模型和思考等级可用设置中的默认值。重试用原 request_id 和原参数。',
    properties: sessionCreationFields,
    required: ['title', 'request_id'],
  },
  {
    name: 'creation_receipt',
    op: 'create',
    description: '查询原请求的会话创建及首条投递回执，不重新执行。',
    properties: { request_id: { type: 'string' } },
    required: ['request_id'],
  },
]

export function extensionSessionServer(ctx: Context, receipts: ExtensionSessionReceipts): ExtensionSessionServer {
  const eligible = (record: SessionRecord): boolean =>
    !record.archivedAt &&
    machineOf(record.id) === 'local' &&
    machineOf(record.projectId) === 'local' &&
    record.engine !== 'dot' &&
    !ctx.restricted(record.id)
  const source = (engine: EngineHost, id: string): SessionRecord | undefined => {
    const record = engine.sessions().find(session => session.record.id === id)?.record
    return record && eligible(record) ? record : undefined
  }
  const canSendTo = (record: SessionRecord, sourceId: string): boolean =>
    record.id !== sourceId && eligible(record) && (record.nextEngine ?? record.engine) !== 'dot'
  const allowedPacks = (op: ExtSessionToolOperation) => ctx.packs().filter(pack => enabledSettings(pack, op))

  const http = localMcpHttp(sourceId => {
    const server = new Server({ name: EXT_SESSION_SERVER_NAME, version: '1.0.0' }, { capabilities: { tools: {} } })
    server.setRequestHandler(ListToolsRequestSchema, async () => {
      const engine = ctx.engine()
      const caller = engine && source(engine, sourceId)
      if (!caller) return { tools: [] }
      const tools: Tool[] = descriptors.flatMap(descriptor => {
        if (descriptor.op === 'create' && !ctx.resolveCreation) return []
        const packs = allowedPacks(descriptor.op)
        if (!packs.length) return []
        return [
          {
            name: descriptor.name,
            description: descriptor.description,
            inputSchema: {
              type: 'object',
              properties: { ...descriptor.properties, pack_id: { type: 'string', enum: packs.map(pack => pack.id) } },
              required: ['pack_id', ...descriptor.required],
              additionalProperties: false,
            },
            annotations:
              descriptor.name === 'send_session' || descriptor.name === 'create_session'
                ? { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false }
                : READ_ONLY,
          },
        ]
      })
      return { tools }
    })

    server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
      try {
        const engine = ctx.engine()
        const caller = engine && source(engine, sourceId)
        if (!caller) throw new Error('调用会话不可用')
        const descriptor = descriptors.find(tool => tool.name === params.name)
        if (!descriptor) throw new Error('未知工具')
        const args = params.arguments ?? {}
        if (Object.keys(args).some(name => name !== 'pack_id' && !Object.hasOwn(descriptor.properties, name)))
          throw new Error('请求包含不支持的参数')
        const packId = string(args, 'pack_id')
        const pack = ctx.packs().find(candidate => candidate.id === packId)
        const settings = pack && enabledSettings(pack, descriptor.op)
        if (!settings) throw new Error('会话互联未启用或相关开关已关闭')
        if (descriptor.op === 'read') {
          const reader = { record: caller, scope: 'all' as const, allow: eligible }
          return toolText(
            params.name === 'list_sessions'
              ? listThreads(engine, reader, args, Date.now())
              : await readThread(engine, reader, args, Date.now()),
          )
        }

        if (params.name === 'list_projects') {
          const projects = [
            { id: CHAT_PROJECT_ID, name: '对话' },
            ...engine.projects().filter(p => machineOf(p.id) === 'local'),
          ].map(project => ({ project_id: project.id, name: project.name, current: project.id === caller.projectId }))
          return toolText(JSON.stringify(discover(projects, args, project => project.name)))
        }
        if (params.name === 'list_targets') {
          const names = new Map(engine.projects().map(project => [project.id, project.name]))
          const targets = engine
            .sessions()
            .map(session => session.record)
            .filter(record => canSendTo(record, sourceId))
            .sort((left, right) => right.updatedAt - left.updatedAt || left.id.localeCompare(right.id))
            .map(record => ({
              session_id: record.id,
              title: record.title,
              project_id: record.projectId,
              project: record.projectId === CHAT_PROJECT_ID ? '对话' : (names.get(record.projectId) ?? ''),
            }))
          return toolText(JSON.stringify(discover(targets, args, target => `${target.title}\n${target.project}`)))
        }

        const key = { packId, sourceId, requestId: string(args, 'request_id') }
        if (descriptor.op === 'create') {
          const resolve = ctx.resolveCreation
          if (!resolve) throw new Error('宿主没有可用的会话创建接口')
          const authorize = (firstMessage: boolean): void => {
            const latestPack = ctx.packs().find(candidate => candidate.id === packId)
            if (!source(engine, sourceId) || !latestPack || !enabledSettings(latestPack, 'create'))
              throw new Error('新建会话需要开启允许发送')
            if (firstMessage && !enabledSettings(latestPack, 'send')) throw new Error('此扩展不支持发送首条消息')
          }
          const result =
            params.name === 'creation_receipt'
              ? creationReceipt(engine, receipts, key, () => authorize(false))
              : await createExtensionSession(
                  engine,
                  receipts,
                  key,
                  parseCreationRequest(args, caller.projectId),
                  settings.creationDefaults,
                  input => resolve(engine, input),
                  authorize,
                )
          return toolText(JSON.stringify(result))
        }

        const authorizeTarget = (targetId: string): SessionRecord => {
          const target = engine.sessions().find(session => session.record.id === targetId)?.record
          if (!target || target.id === sourceId || !eligible(target)) throw new Error('目标会话不可互联')
          return target
        }
        const receipt = (targetId: string, queueId: string, status: string) =>
          toolText(
            JSON.stringify({
              request_id: key.requestId,
              session_id: targetId,
              queue_id: queueId,
              status,
            }),
          )
        if (params.name === 'session_receipt') {
          const prior = receipts.read(key)
          if (!prior?.targetId) throw new Error('没有这个投递回执')
          authorizeTarget(prior.targetId)
          const queueId = receipts.id(key)
          return receipt(
            prior.targetId,
            queueId,
            engine.sessionDeliveryStatus(prior.targetId, queueId) ??
              (prior.phase === 'finished' && prior.delivered ? 'enqueued' : 'needs_confirmation'),
          )
        }
        const target = authorizeTarget(string(args, 'id'))
        if ((target.nextEngine ?? target.engine) === 'dot') throw new Error('Dot 不支持会话来源投递')
        const text = string(args, 'text', 32_768)
        if (text.startsWith('/')) throw new Error('会话消息不能直接运行斜杠命令')
        const request = receipts.begin(key, JSON.stringify(['send', target.id, text]), target.id)
        if (!request.isNew)
          return receipt(
            target.id,
            request.id,
            engine.sessionDeliveryStatus(target.id, request.id) ??
              (request.progress.phase === 'finished' && request.progress.delivered ? 'enqueued' : 'needs_confirmation'),
          )
        const delivering = { phase: 'delivering', targetId: target.id } as const
        receipts.advance(key, request.progress, delivering)
        const result = await engine.sendFromSession(sourceId, target.id, { text, clientMessageId: request.id })
        receipts.advance(key, delivering, { phase: 'finished', targetId: target.id, delivered: true })
        const status = engine.sessionDeliveryStatus(target.id, result.queueId) === 'paused' ? 'paused' : result.status
        return receipt(target.id, result.queueId, status)
      } catch (error) {
        return toolText(error instanceof Error ? error.message : String(error), true)
      }
    })
    return server
  })
  return {
    async entry(record) {
      const engine = ctx.engine()
      if (!engine || !source(engine, record.id)) return null
      return allowedPacks('read').length > 0 ||
        allowedPacks('send').length > 0 ||
        (ctx.resolveCreation && allowedPacks('create').length > 0)
        ? http.entry(record.id)
        : null
    },
    close: () => http.close(),
  }
}
