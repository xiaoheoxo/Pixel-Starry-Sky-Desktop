// 侧栏会话行时间前面的短模型名（设置 › 外观 › 侧边栏「会话行显示模型」，docs/orca-learn.md 第四轮 16）
import type { EngineId } from '@pixelsky/protocol'
import { selfModelLabel } from '@/features/engine/labels'
import { shortModel } from '@/features/session/live/agentTrace'

/** 跟随引擎默认（model 为空）时不写；内置的简称（Opus、GPT-5.5…）用简称，其余（平台、自定义接口的完整 id）去掉厂商前缀和 claude- */
export function sessionModelText(engine: EngineId, model: string | null | undefined): string | null {
  const id = model?.trim()
  if (!id) return null
  const label = selfModelLabel(engine, id)
  return label !== id ? label : shortModel(id)
}
