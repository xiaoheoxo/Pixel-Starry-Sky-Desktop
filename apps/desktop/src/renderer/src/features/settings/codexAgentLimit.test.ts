import { describe, expect, it } from 'vitest'
import { codexAgentLimit, parseAgentLimit, withCodexAgentLimit } from './codexAgentLimit'

describe('Codex 子代理并发数', () => {
  it('兼容新旧参数、合并重复键，恢复默认时保留别的启动项', () => {
    const keep = ['--profile', 'work', '-c', 'agents.max_depth=2']
    const args = [...keep, '-c', 'agents.max_threads=3', '--config=agents.max_concurrent_threads_per_session=5']
    expect(codexAgentLimit(args).limit).toBe(5)
    expect(withCodexAgentLimit(args, 8)).toEqual([...keep, '-c', 'agents.max_threads=8'])
    expect(withCodexAgentLimit(args, null)).toEqual(keep)
    expect(codexAgentLimit(['-cagents.max_threads=12']).limit).toBe(12)
    expect(codexAgentLimit(keep).limit).toBeNull()
  })
  it('仅接受正整数', () => {
    for (const input of ['', '0', '-3', '1.5', '5x', '1e2', '9999999999999999999'])
      expect(parseAgentLimit(input)).toBeNull()
    expect(parseAgentLimit('15')).toBe(15)
  })
})
