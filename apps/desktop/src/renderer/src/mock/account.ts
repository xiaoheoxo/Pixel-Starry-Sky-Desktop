// 演示模式下的账号数据（--demo）。用户名与演示数据保持一致
import type { AccountInfo } from '../../../shared/types/account'

export const demoAccount: AccountInfo = {
  name: '林夏',
  email: 'linxia@example.com',
  balance: 12.34,
  currency: 'USD',
  group: { name: 'pixelsky-pro', billingSource: 'subscription' },
  plan: {
    name: 'Pro 月卡',
    expiresAt: new Date(Date.now() + 20.5 * 86_400_000).toISOString(), // 总在 20 天后，概览能看到「还有 20 天」
    daily: { used: 1.2, limit: 10 },
    weekly: { used: 46.5, limit: 50 }, // 超过 90%，用来检查 danger 色
    monthly: { used: 88.9, limit: 150 },
  },
  rateLimits: [{ window: '5h', used: 0.5, limit: 2 }],
  updatedAt: Date.now() - 2 * 60_000,
}
