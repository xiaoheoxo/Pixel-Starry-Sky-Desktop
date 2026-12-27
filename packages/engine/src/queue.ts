import type { MessageInput, QueuedMessage, QueueSettings, SendReceipt, SessionRecord } from '@pixelsky/protocol'
import { EFFORTS, ENGINES, PROVIDER_ID, validateFiles, validateImages } from '@pixelsky/protocol'

export interface QueueFile {
  items: QueuedMessage[]
  paused: boolean
  receipts: SendReceipt[]
}

export const queueSettings = (r: SessionRecord): QueueSettings => ({
  ...(r.subscription ? { subscription: { ...r.subscription } } : r.subscription === null ? { subscription: null } : {}),
  model: r.model,
  effort: r.effort,
  platform: r.platform ? { ...r.platform } : null,
  provider: r.provider ? { id: r.provider.id } : null,
  // 选了别的引擎还没生效时（运行中改的），新消息按新引擎算
  engine: r.nextEngine ?? r.engine,
})
export { sameQueueSettings } from '@pixelsky/protocol'

/** 没有可用的可视化技能时，按桌面端支持的格式回答。仅用于派发，不写进队列和用户消息。 */
export const VISUAL_ANSWERS = [
  '仅本轮的排版偏好，语言和格式以用户要求为准，简单回答无需配图。解释流程或结构时按需用 mermaid 或 svg 代码块。',
  '展示对比或趋势时优先用 Markdown 表格，客户端可生成交互图表。首列是唯一类别或等间隔横轴，后面 1–3 列是同单位的纯数值，单位写在表头括号内，2–48 行。不同单位分表，不编造数据。',
  '需要分步演示或切换状态时可用自包含的 html 代码块，用 details、单选框和 CSS :checked 实现交互。预览不执行脚本、不加载外部资源。',
].join('')

/** 引擎重发所需的上下文只留在宿主和本机队列文件，不随快照或队列更新广播。 */
export function visibleQueue(items: QueuedMessage[]): QueuedMessage[] {
  if (!items.some(item => item.channelPrompt !== undefined)) return items
  return items.map(item => {
    if (item.channelPrompt === undefined) return item
    const visible = { ...item }
    delete visible.channelPrompt
    return visible
  })
}

export function messageInput(
  input: string | MessageInput,
  record: SessionRecord,
  newId: () => string,
): MessageInput & { settings: QueueSettings } {
  const v = typeof input === 'string' ? { text: input, clientMessageId: newId() } : input
  const attachments = validateImages(v?.attachments)
  const files = validateFiles(v?.files)
  if (!v || typeof v.text !== 'string' || (!v.text.trim() && attachments.length === 0 && files.length === 0))
    throw new Error('消息不能为空')
  if (v.text.length > 1_000_000) throw new Error('消息过长，请拆分后发送')
  if (typeof v.clientMessageId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(v.clientMessageId))
    throw new Error('消息 ID 无效')
  if (v.origin || v.channelPrompt !== undefined) {
    const origin = v.origin
    if (
      origin?.kind !== 'channel' ||
      v.clientMessageId !== `ch-${origin.taskId}-${origin.round}` ||
      !origin.sources?.length ||
      origin.sources.at(-1)?.end !== v.text.length ||
      typeof v.channelPrompt !== 'string' ||
      !v.channelPrompt.trim() ||
      v.channelPrompt.length > 1_000_000
    )
      throw new Error('频道消息无效')
  }
  const s = v.settings ?? queueSettings(record)
  if (
    !s ||
    (s.model !== null && (typeof s.model !== 'string' || !s.model.trim())) ||
    (s.effort !== null && !EFFORTS.includes(s.effort))
  )
    throw new Error('排队消息的模型或强度无效')
  const p = s.platform
  if (
    p !== null &&
    (!p || typeof p.groupId !== 'string' || !/^\d+$/.test(p.groupId) || typeof p.account !== 'string' || !p.account)
  )
    throw new Error('排队消息的额度来源无效')
  const c = s.provider ?? null
  if (c !== null && (typeof c !== 'object' || typeof c.id !== 'string' || !PROVIDER_ID.test(c.id) || p !== null))
    throw new Error('排队消息的额度来源无效')
  if (s.engine !== undefined && !(typeof s.engine === 'string' && Object.hasOwn(ENGINES, s.engine)))
    throw new Error('排队消息的引擎无效')
  const engine = s.engine ?? record.nextEngine ?? record.engine
  const subscription = s.subscription === undefined ? record.subscription : s.subscription
  if (
    subscription != null &&
    ((subscription.engine !== 'codex' && subscription.engine !== 'claude') ||
      typeof subscription.id !== 'string' ||
      !subscription.id)
  )
    throw new Error('排队消息的订阅账号无效')
  return {
    text: v.origin ? v.text : v.text.trim(),
    ...(v.origin ? { origin: v.origin, channelPrompt: v.channelPrompt } : {}),
    clientMessageId: v.clientMessageId,
    ...(attachments.length ? { attachments } : {}),
    ...(files.length ? { files } : {}),
    settings: {
      ...(subscription
        ? { subscription: { engine: subscription.engine, id: subscription.id } }
        : subscription === null
          ? { subscription: null }
          : {}),
      model: s.model,
      effort: s.effort,
      platform: p ? { groupId: p.groupId, account: p.account } : null,
      provider: c ? { id: c.id } : null,
      ...(engine ? { engine } : {}),
    },
  }
}
