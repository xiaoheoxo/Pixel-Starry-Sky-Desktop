import { describe, expect, it } from 'vitest'
import {
  addFlowReviewer,
  clearFlowReviewer,
  removeFlowStep,
  removePlan,
  setFlowReviewer,
  type EditableStep,
} from './flowEdit'

const s = (id: string, deps: string[] = [], extra: Partial<EditableStep> = {}): EditableStep => ({
  id,
  deps,
  kind: 'work',
  ...extra,
})
const deps = (steps: EditableStep[]) => Object.fromEntries(steps.map(x => [x.id, x.deps]))

// T1 → (T2 ∥ T3) → (T4 ∥ T5) → T6 → T7
const seven = () => [
  s('t1'),
  s('t2', ['t1']),
  s('t3', ['t1']),
  s('t4', ['t2', 't3']),
  s('t5', ['t2', 't3']),
  s('t6', ['t4', 't5']),
  s('t7', ['t6']),
]

describe('删流程里的一步', () => {
  it('末端的一步：直接删，没有要改接的', () => {
    const plan = removePlan(seven(), 't7')
    expect(plan).toEqual({ removed: ['t7'], rewire: [] })
    expect(removeFlowStep(seven(), 't7').map(x => x.id)).toEqual(['t1', 't2', 't3', 't4', 't5', 't6'])
  })

  it('中间一步：下游改接它的上游', () => {
    expect(deps(removeFlowStep(seven(), 't6')).t7).toEqual(['t4', 't5'])
    expect(removePlan(seven(), 't6').rewire).toEqual([{ id: 't7', deps: ['t4', 't5'], added: ['t4', 't5'] }])
  })

  it('能从别的上游间接拿到的不重复连：删 T4，T6 只留 T5', () => {
    expect(deps(removeFlowStep(seven(), 't4')).t6).toEqual(['t5'])
    expect(removePlan(seven(), 't4').rewire).toEqual([{ id: 't6', deps: ['t5'], added: [] }])
  })

  it('第一步：下游没有上游了，改为直接读需求', () => {
    const out = deps(removeFlowStep(seven(), 't1'))
    expect(out.t2).toEqual([])
    expect(out.t3).toEqual([])
  })

  it('审它的步骤一起删；依赖审查的步骤改接被审那步的上游', () => {
    const steps = [s('a'), s('b', ['a']), s('r', ['b'], { kind: 'review', target: 'b' }), s('c', ['r'])]
    expect(removePlan(steps, 'b').removed).toEqual(['b', 'r'])
    expect(deps(removeFlowStep(steps, 'b'))).toEqual({ a: [], c: ['a'] })
  })

  it('删审查那一步：依赖它的改接被审的那步', () => {
    const steps = [s('a'), s('r', ['a'], { kind: 'review', target: 'a' }), s('c', ['r'])]
    expect(deps(removeFlowStep(steps, 'r'))).toEqual({ a: [], c: ['a'] })
  })

  it('不认识的 id：原样返回', () => {
    expect(removeFlowStep(seven(), 'x')).toEqual(seven())
  })
})

describe('审核槽', () => {
  type S = EditableStep & { memberId: string; title: string }
  const w = (id: string, d: string[] = []): S => ({ id, deps: d, kind: 'work', memberId: 'm', title: id })
  const make = (target: string): S => ({
    id: 'r',
    deps: [target],
    kind: 'review',
    target,
    memberId: 'rev',
    title: '审',
  })

  it('设审核：加一步审查，原来依赖它的改成等审查；再设一次只换成员', () => {
    const once = setFlowReviewer([w('a'), w('b', ['a'])], 'a', 'rev', make)
    expect(once.map(x => [x.id, x.deps])).toEqual([
      ['a', []],
      ['r', ['a']],
      ['b', ['r']],
    ])
    const twice = setFlowReviewer(once, 'a', 'other', make)
    expect(twice.find(x => x.id === 'r')?.memberId).toBe('other')
    expect(twice).toHaveLength(3)
  })

  it('再加一个审核人：排在已有审查后面，下游两个都等；删掉其中一个，下游只等剩下的', () => {
    const once = setFlowReviewer([w('a'), w('b', ['a'])], 'a', 'rev', make)
    const two = addFlowReviewer(once, 'a', 'rev', () => ({ ...make('a'), id: 'r2' }))
    expect(two.map(x => [x.id, x.deps])).toEqual([
      ['a', []],
      ['r', ['a']],
      ['r2', ['a']],
      ['b', ['r', 'r2']],
    ])
    expect(removeFlowStep(two, 'r').map(x => [x.id, x.deps])).toEqual([
      ['a', []],
      ['r2', ['a']],
      ['b', ['r2']],
    ])
  })

  it('留空：审查删掉，依赖它的改回等被审的那步', () => {
    const steps = setFlowReviewer([w('a'), w('b', ['a'])], 'a', 'rev', make)
    expect(clearFlowReviewer(steps, 'a').map(x => [x.id, x.deps])).toEqual([
      ['a', []],
      ['b', ['a']],
    ])
  })
})
