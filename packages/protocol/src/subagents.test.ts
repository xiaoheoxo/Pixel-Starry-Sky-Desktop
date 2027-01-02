import { describe, expect, it } from 'vitest'
import { subagentEffort } from './subagents'

describe('subagent effort', () => {
  it('accepts supported effort levels only', () => {
    expect(subagentEffort('max')).toBe('max')
    expect(subagentEffort('ultra')).toBeNull()
  })
})
