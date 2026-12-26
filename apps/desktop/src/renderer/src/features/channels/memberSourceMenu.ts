// 添加 AI 成员里的模型选择（docs/ui/channel-workspace.md §4）：复用输入框的模型菜单（session/ModelSourceMenu），
// 选的结果只写进对话框自己的 engine / source / model，不碰新对话的默认
import type { EngineId } from '@pixelsky/protocol'
import type { SourceMenuController } from '@/features/engine'
import { channelOf, type ChannelChoice } from '@/features/model-channels/channelModel'
import type { SourceKey } from './agentSource'

/** 对话框里的成员选择 → 菜单要的当前选中 */
export function choiceOfMember(engine: EngineId, source: SourceKey, model: string): ChannelChoice {
  const providerId = source.startsWith('custom:') ? source.slice('custom:'.length) : null
  const credit = source === 'platform' ? 'platform' : providerId ? 'custom' : 'self'
  return { engine, channel: channelOf(engine, credit), model: model || null, providerId }
}

/** 菜单里选的 → 成员的执行者、额度来源、模型 */
export function memberOfChoice(c: ChannelChoice): { engine: EngineId; source: SourceKey; model: string } {
  const source: SourceKey =
    c.channel === 'platform' ? 'platform' : c.channel === 'custom' && c.providerId ? `custom:${c.providerId}` : 'self'
  return { engine: c.engine, source, model: c.model ?? '' }
}

/**
 * 给菜单的控制器：没开始的「对话」，换通道、换执行者都直接生效（不用确认）；
 * 线路（平台分组）由对话框自己管，setGroup 交给 onGroup
 */
export function memberSourceController(input: {
  engine: EngineId
  source: SourceKey
  model: string
  groupId: string | null
  engines: SourceMenuController['engines']
  subscription?: SourceMenuController['subscription']
  onChoice: (c: ChannelChoice) => void
  onGroup: (id: string) => void
}): SourceMenuController {
  const current = choiceOfMember(input.engine, input.source, input.model)
  const credit = input.source === 'platform' ? 'platform' : current.providerId ? 'custom' : 'self'
  const engine = input.engines.find(e => e.id === input.engine) ?? null
  const apply = async (c: ChannelChoice): Promise<void> => input.onChoice(c)
  return {
    started: false,
    subscription: input.subscription,
    source: credit,
    channel: current.channel,
    groupId: input.groupId,
    providerId: current.providerId,
    model: current.model,
    isDefault: false,
    platformAvailable: true,
    blocker: null,
    engines: input.engines,
    engine,
    canSwitchEngine: true,
    selectEngine: id => input.onChoice({ ...current, engine: id }),
    redetect: () => undefined,
    setSource: async () => undefined,
    setGroup: async id => input.onGroup(id),
    setProvider: async id => input.onChoice({ ...current, channel: 'custom', providerId: id, model: null }),
    setModel: async m => input.onChoice({ ...current, model: m }),
    applyChoice: apply,
    saveAsDefault: () => undefined,
  }
}
