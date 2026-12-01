import { describe, expect, it } from 'vitest'
import { expandTemplate, reviewSkippable } from './flowTemplate'

const fill = {
  research: [
    { title: '调研入口', goal: '入口挂哪', memberId: 'main' },
    { title: '调研服务', goal: '怎么调', memberId: 'b' },
  ],
  changes: [
    { title: '页面', goal: '做页面', memberId: 'c' },
    { title: '服务层', goal: '封装调用', memberId: 'd' },
  ],
  reviewer: 'main',
  planner: 'main',
}

describe('流程模板', () => {
  it('简单：只有修改步，没有调研；有审核人时每步后面挂可选审查', () => {
    const steps = expandTemplate('small', fill)
    expect(steps.map(s => [s.role ?? s.kind, s.deps])).toEqual([
      ['change', []],
      ['change', []],
      ['review', ['s1']],
      ['review', ['s2']],
    ])
    expect(steps[2]).toMatchObject({ target: 's1', optional: true })
  })
  it('标准：只用第一个调研，结论直接交给修改，不写改动说明', () => {
    const steps = expandTemplate('std', { ...fill, reviewer: null })
    expect(steps.map(s => [s.role, s.deps])).toEqual([
      ['research', []],
      ['change', ['s1']],
      ['change', ['s1']],
    ])
  })
  it('复杂：并行调研 → 主 Agent 写改动说明 → 修改', () => {
    const steps = expandTemplate('big', { ...fill, reviewer: null })
    expect(steps.map(s => [s.role, s.memberId, s.deps])).toEqual([
      ['research', 'main', []],
      ['research', 'b', []],
      ['brief', 'main', ['s1', 's2']],
      ['change', 'c', ['s3']],
      ['change', 'd', ['s3']],
    ])
  })
  it('没有修改步、步数超上限都拒绝', () => {
    expect(() => expandTemplate('small', { ...fill, changes: [] })).toThrow('修改')
    const many = Array.from({ length: 9 }, (_, i) => ({ title: `${i}`, goal: '', memberId: 'c' }))
    expect(() => expandTemplate('small', { ...fill, changes: many })).toThrow('最多')
  })
})

describe('审查能不能跳过', () => {
  it('检查通过、改动小、不碰配置和公共接口才跳', () => {
    const base = { diff: { added: 20, removed: 5 }, files: ['src/a.tsx'], checks: 'pass' as const }
    expect(reviewSkippable(base)).toBe(true)
    expect(reviewSkippable({ ...base, diff: { added: 40, removed: 10 } })).toBe(false)
    expect(reviewSkippable({ ...base, files: ['package.json'] })).toBe(false)
    expect(reviewSkippable({ ...base, files: ['src/shared/types/x.ts'] })).toBe(false)
    expect(reviewSkippable({ ...base, checks: 'fail' })).toBe(false)
    expect(reviewSkippable({ ...base, checks: 'none' })).toBe(false)
    expect(reviewSkippable({ ...base, checks: 'running' })).toBe('wait')
  })
  it('什么都没改：不用审', () => {
    expect(reviewSkippable({ diff: null, files: [], checks: 'none' })).toBe(true)
  })
})
