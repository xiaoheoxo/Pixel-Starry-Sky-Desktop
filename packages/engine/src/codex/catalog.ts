import {
  EFFORTS,
  autoImageInput,
  isSessionOnlyEffort,
  type EngineCatalog,
  type EngineModel,
  type Effort,
} from '@pixelsky/protocol'
import { describeError, logger } from '../log'
import { CodexProcess, array, object, string, type Message } from './process'

const log = logger('engine.codex')

export async function codexCatalog(
  proc: CodexProcess,
  subscription = false,
  cwd?: string,
): Promise<{ catalog: EngineCatalog; auth: Message | null; config: Message }> {
  const models: EngineModel[] = []
  let cursor: string | null = null
  const seen = new Set<string>()
  do {
    const page = await proc.request('model/list', { cursor, limit: 100, includeHidden: false })
    for (const raw of array(page.data)) {
      const model = object(raw),
        rawId = string(model.model || model.id)
      // Magpie 可能只对 model/list 暴露 codex/ 前缀的别名；直连 ChatGPT 要交给引擎原始模型名。
      const id = subscription ? rawId.replace(/^codex\//, '') : rawId
      if (!id || (subscription && (id.includes('/') || models.some(m => m.id === id)))) continue
      const efforts = array(model.supportedReasoningEfforts)
        .map(e => string(object(e).reasoningEffort))
        .filter((e): e is Effort => EFFORTS.includes(e as Effort))
      // Fast：新版在 serviceTiers 里列 priority（名字叫 Fast），老版只有 additionalSpeedTiers: ['fast']
      const tiers = array(model.serviceTiers).map(t => string(object(t).id))
      const fastTier = tiers.includes('priority')
        ? 'priority'
        : array(model.additionalSpeedTiers).map(string).includes('fast')
          ? 'fast'
          : undefined
      // Persistent（GPT-6.3 Astra 起）照模型报的列出来；它只对一个会话，不当模型默认（docs/ui/persistent-effort.md）
      const defaultEffort =
        EFFORTS.includes(model.defaultReasoningEffort as Effort) &&
        !isSessionOnlyEffort(model.defaultReasoningEffort as Effort)
          ? (model.defaultReasoningEffort as Effort)
          : null
      models.push({
        id,
        label: string(model.displayName) || id,
        efforts,
        defaultEffort,
        inputModalities: array(model.inputModalities ?? ['text', 'image']).map(string),
        isDefault: model.isDefault === true,
        ...(fastTier ? { fastTier } : {}),
        ...(tiers.includes('ultrafast') ? { ultrafast: true } : {}),
      })
    }
    cursor = string(page.nextCursor) || null
    if (cursor && seen.has(cursor)) throw new Error('Codex model pagination repeated')
    if (cursor) seen.add(cursor)
  } while (cursor && seen.size < 20)
  const [auth, settings] = await Promise.all([
    // 读账号要连 ChatGPT，网络慢时会超时（workspace routing discovery）；发消息不靠它，不能拖垮启动
    proc.request('account/read', { refreshToken: false }).catch(error => {
      log.warn('读不到 Codex 账号，账号类型暂时未知', { error: describeError(error) })
      return null
    }),
    proc.request('config/read', { includeLayers: false, cwd }),
  ])
  const config = object(settings.config)
  // undefined 是没读到，null 是读到了但没登录
  const authType = auth ? string(object(auth.account).type) || null : undefined
  // 额度由 HostQuota 按需取。检测和每次启动会话都等一次额度，会在网络慢时拖住发消息。
  const catalog: EngineCatalog = {
    outputStyles: [],
    currentOutputStyle: null,
    models,
    currentModel: string(config.model) || null,
    currentProvider: string(config.model_provider) || 'openai',
    authType,
  }
  return { catalog, auth, config }
}

/**
 * 当前模型能不能看图（发图片前拦不能看的）：
 * - 平台会话按平台的模型资料（autoImageInput：内置模型表、名字、Responses 协议默认能看）；线路里的模型不一定在 Codex 目录里；
 * - 其余按 Codex 的模型目录；目录里没有这个模型（本机 Codex 版本旧、自定义接口的模型）不拦，交给服务端判断
 */
export function codexModelSees(catalog: EngineCatalog | null, model: string | null, platform: boolean): boolean {
  if (platform && model) return autoImageInput(model, 'responses').images
  const found = model ? catalog?.models?.find(m => m.id === model) : undefined
  return found ? found.inputModalities.includes('image') : true
}
