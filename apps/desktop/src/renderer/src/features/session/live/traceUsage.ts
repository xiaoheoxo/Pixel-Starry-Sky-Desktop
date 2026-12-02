// 追踪面板里子智能体的花费（docs/ui/agent-trace-usage.md）：按官方单价估算，认不出模型时只有 token
import { estimateCost, officialPrice, type SubagentUsage } from '@pixelsky/protocol'

export type UsagePart = 'cacheRead' | 'output' | 'cacheWrite' | 'input'
const PARTS: readonly UsagePart[] = ['cacheRead', 'output', 'cacheWrite', 'input']

export interface AgentCost {
  /** 美元；认不出单价时 null */
  usd: number | null
  /** 花费里各项占多少，大的在前；不到 0.5% 的不列 */
  parts: { key: UsagePart; usd: number; share: number }[]
  /** 缓存读 / 全部输入；没有输入时 null */
  hitRate: number | null
}

export function agentCost(u: SubagentUsage): AgentCost {
  const price = officialPrice(u.model)
  const usd = estimateCost(u, price)
  const totalInput = u.input + u.cacheRead + u.cacheWrite
  const parts =
    price && usd
      ? PARTS.map(key => ({ key, usd: (u[key] * price[key]) / 1e6 }))
          .map(p => ({ ...p, share: p.usd / usd }))
          .filter(p => p.share >= 0.005)
          .sort((a, b) => b.usd - a.usd)
      : []
  return { usd, parts, hitRate: totalInput > 0 ? u.cacheRead / totalInput : null }
}

/** 几个子智能体的花费相加；一个都算不出时 null */
export function sumCost(ids: readonly string[], usage: Readonly<Record<string, SubagentUsage>>): number | null {
  let total: number | null = null
  for (const id of ids) {
    const u = usage[id]
    const usd = u ? agentCost(u).usd : null
    if (usd !== null) total = (total ?? 0) + usd
  }
  return total
}

/** 和回复统计行同一个写法：不到一分钱写 <$0.01；不知道写「—」 */
export const costText = (usd: number | null): string =>
  usd === null ? '—' : usd > 0 && usd < 0.01 ? '<$0.01' : `$${usd.toFixed(2)}`
