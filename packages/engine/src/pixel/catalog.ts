// 像素星空命令行报上来的模型和思考强度（get_available_models / get_state）
import type { Effort, EngineCatalog, EngineModel } from '@pixelsky/protocol'
import { pixelSpeedCapability } from '@pixelsky/protocol'
import { array, object, string, type Message, type PixelProcess } from './process'

/** 模型引用：provider/id（同一个 id 可能出现在多个 provider 下） */
export const modelRef = (model: Message): string => `${string(model.provider)}/${string(model.id)}`

/**
 * 按 provider/id 找；只给 id 时取第一个同名的。
 * provider：只在这个 provider 下找（经网关的会话只能用网关注册的模型：Pi 把内置 provider 排在前面，
 * 按 id 找会拿到同名的内置模型，用用户自己的密钥直连厂商，绕过网关）；ref 可以带也可以不带「provider/」
 */
export function findModel(models: Message[], ref: string, provider?: string): Message | undefined {
  if (provider) {
    const id = ref.startsWith(`${provider}/`) ? ref.slice(provider.length + 1) : ref
    return models.find(m => string(m.provider) === provider && string(m.id) === id)
  }
  return models.find(m => modelRef(m) === ref) ?? models.find(m => string(m.id) === ref)
}

// persistent：oh-my-pi 19.6 起报了的 Codex 模型（GPT-6.3 Astra 等）才有，只对本会话（docs/ui/persistent-effort.md §7）
const LEVELS: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max', 'persistent']

/** Pi 的思考级别（get_available_thinking_levels）→ 我们的强度；off / minimal 没有对应 */
export function effortsFromLevels(levels: readonly string[]): Effort[] {
  return LEVELS.filter(level => levels.includes(level))
}

/** Pi 实际用的思考级别 → 我们的强度；off / minimal 等没有对应时为 null */
export function effortOfLevel(level: string): Effort | null {
  return LEVELS.find(l => l === level) ?? null
}

/**
 * 模型支持的强度，规则同 Pi 的 getSupportedThinkingLevels：不支持推理为空；xhigh / max / persistent 要模型明确映射才算支持。
 * 旧版命令行没有 get_available_thinking_levels 时用它。
 * oh-my-pi 的模型把档位写在 thinking.efforts，没有 thinking 的推理模型不能调档（docs/omp-engine.md §16）
 */
export function modelEfforts(model: Message, omp = false): Effort[] {
  if (model.reasoning !== true) return []
  const own = object(model.thinking).efforts
  if (Array.isArray(own)) return effortsFromLevels(own.map(string))
  if (omp) return []
  const map = object(model.thinkingLevelMap)
  return LEVELS.filter(level => {
    const mapped = map[level]
    if (mapped === null) return false
    return level === 'low' || level === 'medium' || level === 'high' ? true : mapped !== undefined
  })
}

/** 我们的强度 → Pi 的思考级别（ultra 没有对应，按最高档） */
export const piThinkingLevel = (effort: Effort): string => (effort === 'ultra' ? 'max' : effort)

export function engineModel(model: Message, current: string | null, omp = false): EngineModel {
  const ref = modelRef(model)
  const speed = pixelSpeedCapability(model)
  return {
    id: ref,
    label: string(model.name) || string(model.id),
    efforts: modelEfforts(model, omp),
    defaultEffort: null,
    inputModalities: array(model.input).map(string).filter(Boolean),
    isDefault: ref === current,
    ...(speed.fast ? { fastTier: 'priority' } : {}),
    ...(speed.ultrafast ? { ultrafast: true } : {}),
  }
}

/** 拉模型列表和当前模型；进程要已经启动 */
export async function pixelCatalog(
  proc: PixelProcess,
  omp = false,
): Promise<{ catalog: EngineCatalog; raw: Message[] }> {
  const [list, state] = await Promise.all([proc.request('get_available_models'), proc.request('get_state')])
  const raw = array(list.data.models).map(object)
  const model = object(state.data.model)
  const current = string(model.id) ? modelRef(model) : null
  return {
    raw,
    catalog: {
      models: raw.map(m => engineModel(m, current, omp)),
      currentModel: current,
      currentProvider: string(model.provider) || null,
      outputStyles: [],
      currentOutputStyle: null,
    },
  }
}
