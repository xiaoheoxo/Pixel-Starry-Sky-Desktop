import { randomUUID } from 'node:crypto'
import type { EngineHost } from '@pixelsky/engine'
import {
  withCreationDefaults,
  type parseCreationRequest,
  type ResolvedSession,
  type RequestedSession,
} from './extension-session-selection'
import type { ExtSessionCreationDefaults } from '@pixelsky/protocol'
import type { ExtensionSessionReceipts, SessionRequestKey } from './extension-session-receipts'

export const sessionCreationFields = {
  project_id: { type: 'string', description: '可选；省略时与当前会话同项目。用 list_projects 查找其他项目。' },
  title: { type: 'string' },
  engine: { type: 'string' },
  source: { type: 'string', enum: ['native', 'provider', 'platform'] },
  source_id: { type: 'string', description: '当前订阅账号 ID、自定义接口 ID 或平台线路 ID，按来源指定' },
  model: { type: 'string' },
  effort: { type: 'string' },
  first_message: { type: 'string', description: '可选；经原生队列发送' },
  request_id: { type: 'string' },
}

export function creationReceipt(
  engine: EngineHost,
  receipts: ExtensionSessionReceipts,
  key: SessionRequestKey,
  authorize: () => void,
) {
  const stored = receipts.readCreation(key)
  if (!stored || !stored.progress.targetId) throw new Error('没有这个创建回执')
  authorize()
  const { progress } = stored
  const targetId = progress.targetId!
  const target = engine.record(targetId)
  const creation =
    progress.phase !== 'prepared' || target?.projectId === stored.projectId ? 'created' : 'needs_confirmation'
  const queueId = receipts.id(key)
  const status = !stored.hasFirstMessage
    ? 'not_requested'
    : ((target ? engine.sessionDeliveryStatus(targetId, queueId) : null) ??
      (progress.phase === 'finished' && progress.delivered
        ? 'enqueued'
        : progress.phase === 'created'
          ? 'not_enqueued'
          : 'needs_confirmation'))
  return {
    request_id: key.requestId,
    session_id: targetId,
    creation,
    first_delivery: { queue_id: stored.hasFirstMessage ? queueId : null, status },
  }
}

export async function createExtensionSession(
  engine: EngineHost,
  receipts: ExtensionSessionReceipts,
  key: SessionRequestKey,
  requestInput: ReturnType<typeof parseCreationRequest>,
  defaults: ExtSessionCreationDefaults | null,
  validate: (input: RequestedSession) => Promise<ResolvedSession>,
  authorize: (firstMessage: boolean) => void,
) {
  const hasFirstMessage = requestInput.firstMessage !== null
  const meta = { projectId: requestInput.projectId, hasFirstMessage }
  const explicit =
    requestInput.engine && requestInput.kind && requestInput.id && requestInput.model && requestInput.effort
      ? withCreationDefaults(requestInput, null)
      : null
  const canonical = JSON.stringify(explicit ? ['create', explicit] : ['create-with-defaults', requestInput])
  const report = () => creationReceipt(engine, receipts, key, () => authorize(false))
  authorize(hasFirstMessage)
  if (receipts.readCreation(key) || receipts.read(key)) {
    receipts.begin(key, canonical, null, meta)
    return report()
  }
  const input = explicit ?? withCreationDefaults(requestInput, defaults)
  const { nativeAccount, ...settings } = await validate(input)
  authorize(hasFirstMessage)
  const request = receipts.begin(key, canonical, randomUUID(), meta)
  if (!request.isNew) return report()
  const targetId = request.progress.targetId!
  engine.createSessionWithExactRoute(settings, { id: targetId, title: input.title, nativeAccount })
  const created = { phase: 'created', targetId } as const
  receipts.advance(key, request.progress, created)
  if (input.firstMessage === null) {
    receipts.advance(key, created, { phase: 'finished', targetId, delivered: false })
  } else {
    authorize(true)
    const delivering = { phase: 'delivering', targetId } as const
    receipts.advance(key, created, delivering)
    await engine.sendFromSession(key.sourceId, targetId, { text: input.firstMessage, clientMessageId: request.id })
    receipts.advance(key, delivering, { phase: 'finished', targetId, delivered: true })
  }
  return report()
}
