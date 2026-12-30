import { expect, it } from 'vitest'
import type { AiPromptRequest } from '../../shared/types/ai'
import type { SessionRecord } from '@pixelsky/protocol'
import { predictionLimiter, predictionOptions, predictionRoute, predictionRow } from './prediction'
import { predictionText } from '../core/ai/prompt-optimize'

const req: AiPromptRequest = {
  requestId: 'r',
  model: 'gpt-test',
  groups: ['7'],
  providerId: null,
  source: 'platform',
  text: '改一下',
  context: '上下文',
}
const options = { kind: 'inline', perMinute: 10, sessionId: 'id', account: 'alice' } as const

it('自有账号使用发起预测时确定的用量名称', () => {
  const row = predictionRow(
    { ...req, prediction: options },
    { ok: false, problem: 'cancelled', detail: '' },
    1,
    null,
    undefined,
    'alice@example.com',
  )
  expect(row).toMatchObject({ route: 'cli', account: 'alice@example.com' })
})

it('账号或来源变化时不发送原会话内容，下一句需要完整轮次', () => {
  const next = { ...req, text: '' }
  const prediction = predictionOptions({ ...options, kind: 'next', turnId: 't' }, next)
  const input = { ...next, prediction }
  const record = {
    engine: 'codex',
    lastOutcome: 'completed',
    platform: { account: 'alice', groupId: '7' },
  } as SessionRecord
  expect(predictionRoute(input, record, 'alice')).toBe(true)
  expect(predictionRoute(input, record, 'bob')).toBe(false)
  expect(predictionRoute({ ...input, groups: ['8'] }, record, 'alice')).toBe(false)
  expect(predictionRoute(input, { ...record, lastOutcome: 'interrupted' }, 'alice')).toBe(false)
  const custom = { ...record, platform: null, provider: { id: 'a' } }
  expect(predictionRoute(input, custom, 'alice')).toBe(false)
  expect(predictionRoute({ ...input, source: 'custom', providerId: 'a' }, custom, null)).toBe(true)
  expect(predictionRoute({ ...input, source: 'custom', providerId: 'b' }, custom, null)).toBe(false)
})

it('只允许选定的一条线路、限制请求频率并拒绝空草稿', () => {
  expect(predictionOptions(options, req)).toEqual(options)
  expect(() => predictionOptions(options, { ...req, groups: ['7', '8'] })).toThrow()
  expect(() => predictionOptions(options, { ...req, text: '' })).toThrow()
  expect(() => predictionOptions({ ...options, perMinute: 31 }, req)).toThrow()
  expect(() => predictionOptions({ ...options, account: null }, req)).toThrow()
  const allow = predictionLimiter()
  expect([0, 1, 59999, 60000].map(now => allow(2, now))).toEqual([true, true, false, true])
})
it('去掉重复前缀和解释，保留英文需要的空格', () => {
  expect(predictionText('改一下配色\n解释', '改一下')).toBe('配色')
  expect(predictionText(' the tests', 'Run')).toBe(' the tests')
  expect(predictionText(' <none>', 'Run')).toBe('')
  expect(predictionText('「继续测试」', '')).toBe('继续测试')
})
it('取消后仍留原请求对应的独立记录，不写入草稿或对话内容', () => {
  const row = predictionRow({ ...req, prediction: options }, { ok: false, problem: 'cancelled', detail: '' }, 1, null, {
    account: 'alice',
    startedAt: 1,
    complete: false,
    requests: [{ id: 'bill', model: req.model, groupId: '7' }],
  })
  expect(row).toMatchObject({ turnId: 'prediction-r', route: 'pixelsky', account: 'alice', outcome: 'interrupted' })
  expect(JSON.stringify(row)).not.toMatch(/改一下|上下文/)
})
