import type { AccountInfo } from '../../../../../shared/types/account'
import type { PlanLimit } from './quotaModel'
export { platformQuota, windowMinutes } from '../../../../../shared/platformQuota'

/** 套餐的每天 / 每周 / 每月额度（limit 大于 0 的），进弹窗的「其它」小列表 */
export function platformPlanLimits(account: AccountInfo | null): PlanLimit[] {
  const plan = account?.plan
  if (!account || !plan) return []
  const out: PlanLimit[] = []
  for (const id of ['daily', 'weekly', 'monthly'] as const) {
    const q = plan[id]
    if (q && q.limit > 0) out.push({ id, used: q.used, limit: q.limit, currency: account.currency })
  }
  return out
}
