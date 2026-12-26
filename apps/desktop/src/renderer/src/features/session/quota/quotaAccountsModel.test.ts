import { describe, expect, it } from 'vitest'
import type { EngineAccount, EngineAccountQuota } from '@pixelsky/protocol'
import { accountQuotaRows } from './quotaAccountsModel'

const row = (id: string, email: string, status: EngineAccount['status'] = 'ok'): EngineAccount => ({
  id,
  email,
  plan: null,
  label: null,
  addedAt: 0,
  status,
})
const quota = (id: string, used: number, resetsAt: number | null = null): EngineAccountQuota => ({
  id,
  windows: [{ id: 'five_hour', durationMins: 300, usedPercent: used, resetsAt }],
  blocked: false,
  observedAt: 0,
})

describe('额度弹窗里每个账号一行（docs/ui/feature-gaps-batch3.md §1）', () => {
  it('固定会话用自己的最新读数标记当前账号，保留全局账号的一行', () => {
    const list = { current: 'a', accounts: [row('a', 'a@x'), row('b', 'b@x')] }
    const rows = accountQuotaRows(list, [quota('a', 33), quota('b', 7)], 0, {
      accountId: 'b',
      quota: {
        provider: 'chatgpt',
        account: 'b@x',
        accountId: 'b',
        status: 'ok',
        plan: 'team',
        windows: quota('b', 12).windows,
        extras: {},
        blocked: null,
        observedAt: 1,
        fetchedAt: 1,
        source: 'usage',
        refreshable: true,
        error: null,
      },
    })
    expect(rows.map(r => r.text)).toEqual(['33%', '12% · 当前'])
  })

  it('用完的写多久后恢复，当前的写「当前」，登出的写「已登出」，没读到的写出来', () => {
    const now = 1_000_000
    const rows = accountQuotaRows(
      {
        current: 'b',
        accounts: [row('a', 'work@x'), row('b', 'home@x'), row('c', 'personal@x', 'expired'), row('d', 'alt@x')],
      },
      [quota('a', 100, now + (2 * 60 + 13) * 60_000), quota('b', 38)],
      now,
    )
    expect(rows.map(r => [r.name, r.tone, r.text])).toEqual([
      ['work@x', 'used', '100% · 2 小时 13 分后恢复'],
      ['home@x', 'ok', '38% · 当前'],
      ['personal@x', 'off', '已登出'],
      ['alt@x', 'idle', '还没读到'],
    ])
  })
})
