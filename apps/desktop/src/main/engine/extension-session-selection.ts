import type { EngineHost } from '@pixelsky/engine'
import {
  EFFORTS,
  ENGINES,
  PROVIDER_ID,
  isChatProject,
  type Effort,
  type EngineId,
  type ExtSessionCreationDefaults,
  type SessionSettings,
} from '@pixelsky/protocol'
import type { ResolvedProvider } from '../core/providers/store'
import { machineOf } from '../machines/identity'

export interface RequestedSession extends ExtSessionCreationDefaults {
  projectId: string
  title: string
  firstMessage: string | null
}

export interface ResolvedSession {
  projectId: string
  engine: EngineId
  model: string
  effort: Effort
  provider: SessionSettings['provider']
  platform: SessionSettings['platform']
  nativeAccount: string | null
}

type RouteSettings = Pick<ResolvedSession, 'engine' | 'model' | 'provider' | 'platform'>

interface HostOptions {
  engine: Pick<EngineHost, 'accounts' | 'engineCatalog' | 'engines' | 'projects'>
  platformAccount(): string | null
  provider(id: string): Pick<ResolvedProvider, 'id' | 'models'> | null
  validateRoute(configuration: RouteSettings): Promise<void>
}

function field(value: unknown, key: string, maximum: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum) throw new Error(`参数 ${key} 无效`)
  return value.trim()
}

export function parseCreationDefaults(
  rawEngine: unknown,
  rawKind: unknown,
  rawId: unknown,
  rawModel: unknown,
  rawEffort: unknown,
): ExtSessionCreationDefaults {
  const engine = field(rawEngine, 'engine', 24) as EngineId
  const model = field(rawModel, 'model', 240)
  const effort = field(rawEffort, 'effort', 12) as Effort
  const kind = field(rawKind, 'source', 24)
  const id = field(rawId, 'source_id', 128)
  if (!Object.hasOwn(ENGINES, engine) || engine === 'dot') throw new Error('引擎不支持通过会话工具创建')
  if (!EFFORTS.includes(effort)) throw new Error('无效的思考强度')
  if (kind !== 'native' && kind !== 'provider' && kind !== 'platform') throw new Error('无效的额度来源')
  if (kind === 'provider' && !PROVIDER_ID.test(id)) throw new Error('无效的自定义接口 ID')
  if (kind === 'platform' && !/^\d+$/.test(id)) throw new Error('无效的平台线路 ID')
  if (kind === 'native' && engine !== 'claude' && engine !== 'codex' && id !== 'native')
    throw new Error('此引擎的原生来源 ID 为 native')
  return { engine, route: { kind, id }, model, effort }
}

export function parseCreationRequest(args: Record<string, unknown>, sourceProjectId?: string) {
  const projectId = field(args.project_id === undefined ? sourceProjectId : args.project_id, 'project_id', 128)
  const title = field(args.title, 'title', 120)
  const firstMessage = args.first_message === undefined ? null : field(args.first_message, 'first_message', 32_768)
  if (firstMessage?.startsWith('/')) throw new Error('首条会话消息不能直接运行斜杠命令')
  const optional = (key: string, maximum: number) =>
    args[key] === undefined ? undefined : field(args[key], key, maximum)
  const engine = optional('engine', 24)
  const kind = optional('source', 24)
  const id = optional('source_id', 128)
  const model = optional('model', 240)
  const effort = optional('effort', 12)
  if ((kind === undefined) !== (id === undefined)) throw new Error('source 和 source_id 必须同时指定')
  return { projectId, title, firstMessage, engine, kind, id, model, effort }
}

export function withCreationDefaults(
  input: ReturnType<typeof parseCreationRequest>,
  defaults: ExtSessionCreationDefaults | null,
): RequestedSession {
  const { projectId, title, firstMessage, ...overrides } = input
  const engine = overrides.engine ?? defaults?.engine
  const sameEngine = engine === defaults?.engine
  const kind = overrides.kind ?? (sameEngine ? defaults?.route.kind : undefined)
  const id = overrides.id ?? (sameEngine ? defaults?.route.id : undefined)
  const sameRoute = sameEngine && kind === defaults?.route.kind && id === defaults?.route.id
  if (!engine || !kind || !id || (!sameRoute && (overrides.model === undefined || overrides.effort === undefined)))
    throw new Error('请在会话互联设置中保存新建默认值，或明确指定引擎、来源、模型与思考等级')
  return {
    projectId,
    title,
    ...parseCreationDefaults(
      engine,
      kind,
      id,
      overrides.model ?? defaults?.model,
      overrides.effort ?? defaults?.effort,
    ),
    firstMessage,
  }
}

export const parseRequestedSession = (args: Record<string, unknown>): RequestedSession =>
  withCreationDefaults(parseCreationRequest(args), null)

export async function resolveRequestedSession(input: RequestedSession, host: HostOptions): Promise<ResolvedSession> {
  const { projectId, engine, route, model, effort } = input
  if (
    machineOf(projectId) !== 'local' ||
    (!isChatProject(projectId) && !host.engine.projects().some(project => project.id === projectId))
  )
    throw new Error('必须选择已登记的本机项目或普通对话')
  const info = (await host.engine.engines()).find(candidate => candidate.id === engine)
  if (!info || (info.status !== 'ready' && !(route.kind !== 'native' && info.status === 'unauthenticated')))
    throw new Error(info?.message ?? '所选引擎尚未配置或不可用')

  let nativeAccount: string | null = null
  let provider: SessionSettings['provider'] = null
  let platform: SessionSettings['platform'] = null
  if (route.kind === 'platform') {
    const account = host.platformAccount()
    if (!account) throw new Error('所选平台线路需要登录像素星空账号')
    platform = { groupId: route.id, account }
  } else if (route.kind === 'provider') {
    const found = host.provider(route.id)
    if (!found) throw new Error('指定自定义接口不存在')
    if (!found.models.some(candidate => candidate.id === model)) throw new Error('指定自定义接口没有这个模型')
    provider = { id: found.id }
  } else if (engine === 'claude' || engine === 'codex') {
    const accounts = await host.engine.accounts(engine)
    if (accounts.current !== route.id || !accounts.accounts.some(row => row.id === route.id && row.status === 'ok'))
      throw new Error('指定的订阅账号未登录或不是当前引擎账号；不会自动改用其他账号')
    nativeAccount = route.id
  } else if (route.id !== 'native') {
    throw new Error('此引擎的原生来源 ID 为 native')
  }
  await host.validateRoute({ engine, model, provider, platform })
  const catalog = await host.engine.engineCatalog(engine)
  const known = catalog.models?.find(candidate => candidate.id === model)
  if (!known && route.kind === 'native') throw new Error('所选原生来源未提供指定模型')
  if (!(known?.efforts ?? info.caps.efforts).includes(effort)) throw new Error('所选模型或引擎不支持指定思考强度')
  return { projectId, engine, model, effort, provider, platform, nativeAccount }
}
