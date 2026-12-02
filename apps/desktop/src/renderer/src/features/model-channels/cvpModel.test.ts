import { describe, expect, it } from 'vitest'
import { offersMythos, usesClaudeAccount } from './cvpModel'

const model = (id: string, resolved?: string) => ({
  id,
  label: id,
  resolved,
  efforts: [],
  defaultEffort: null,
  inputModalities: [],
  isDefault: false,
})

describe('CVP 账号的认法', () => {
  it('模型表里有 Mythos 才算（别名指过去的也算）', () => {
    expect(offersMythos({ models: [model('fable'), model('claude-mythos-5-2')] })).toBe(true)
    expect(offersMythos({ models: [model('best', 'claude-mythos-5-2')] })).toBe(true)
    expect(offersMythos({ models: [model('fable', 'claude-fable-5-2'), model('opus')] })).toBe(false)
    expect(offersMythos(null)).toBe(false)
  })
  it('只算用自己订阅的 Claude 会话', () => {
    expect(usesClaudeAccount({ engine: 'claude', platform: null, provider: null })).toBe(true)
    expect(usesClaudeAccount({ engine: 'codex', platform: null, provider: null })).toBe(false)
    expect(usesClaudeAccount({ engine: 'claude', platform: null, provider: { id: 'p' } as never })).toBe(false)
  })
})
