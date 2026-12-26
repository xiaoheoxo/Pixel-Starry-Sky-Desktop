import { describe, expect, it } from 'vitest'
import type { ChannelFlow, ChannelStepBody, FlowStep } from '../../../../shared/types/channels'
import {
  byWireZ,
  canvasNodes,
  canvasStages,
  canvasWires,
  columnGaps,
  IN,
  neighbours,
  OUT,
  phaseOf,
  stepPhases,
} from './flowCanvasModel'

const step = (id: string, deps: string[] = [], extra: Partial<FlowStep> = {}): FlowStep => ({
  id,
  title: id,
  memberId: 'm',
  deps,
  kind: 'work',
  taskId: null,
  status: 'pending',
  rejects: 0,
  ...extra,
})
const flow = (steps: FlowStep[], status: ChannelFlow['status'] = 'running'): ChannelFlow => ({
  title: 't',
  status,
  steps,
  maxRejects: 2,
})

describe('流程画布：按依赖分阶段', () => {
  it('同一成员的第二步排队时不画执行动画，收到真正开工状态后再点亮连线', () => {
    const f = flow(['a', 'b'].map(id => step(id, [], { taskId: id, status: 'running' })))
    const nodes = canvasNodes(
      f,
      new Map([
        ['a', { status: 'running' }],
        ['b', { status: 'queued' }],
      ]),
    )
    expect(nodes.map(n => n.status)).toEqual(['running', 'queued'])
    expect(
      canvasWires(nodes, false)
        .filter(w => w.from === IN)
        .map(w => w.state),
    ).toEqual(['flow', 'ready'])
    expect(canvasNodes(f, new Map([['b', { status: 'running' }]]))[1].status).toBe('running')
  })

  it('T1 → (T2 ∥ T3) → T4 排成三列，同列保持原顺序', () => {
    const nodes = canvasNodes(flow([step('a'), step('b', ['a']), step('c', ['a']), step('d', ['b', 'c'])]))
    expect(canvasStages(nodes).map(col => col.map(n => n.step.id))).toEqual([['a'], ['b', 'c'], ['d']])
  })

  it('依赖成环也不卡死', () => {
    expect(canvasNodes(flow([step('a', ['b']), step('b', ['a'])])).map(n => n.stage)).toHaveLength(2)
  })
})

describe('审核：有审查步骤才审，没填就不审', () => {
  it('没有审查步骤：交付了直接算完成', () => {
    const [n] = canvasNodes(flow([step('a', [], { status: 'delivered' })]))
    expect(n.reviews).toEqual([])
    expect(n.status).toBe('delivered')
  })

  it('审查步骤并进被审的那一步，不单独成节点；依赖审查的改成依赖被审的', () => {
    const steps = [step('a'), step('r', ['a'], { kind: 'review', target: 'a', memberId: 'rev' }), step('b', ['r'])]
    const nodes = canvasNodes(flow(steps))
    expect(nodes.map(n => n.step.id)).toEqual(['a', 'b'])
    expect(nodes[0].reviews.map(r => r.memberId)).toEqual(['rev'])
    expect(nodes[1].step.deps).toEqual(['a'])
    expect(nodes[1].stage).toBe(1)
    expect(neighbours(steps, steps[2]).up).toEqual([steps[1]])
    expect(neighbours(steps, steps[1])).toEqual({ up: [steps[0]], down: [steps[2]] })
  })

  it('交付了、审查还没结论是审核中；通过才完成；打回回到干活那一步的状态', () => {
    const review = (extra: Partial<FlowStep>) => step('r', ['a'], { kind: 'review', target: 'a', ...extra })
    const status = (a: Partial<FlowStep>, r: Partial<FlowStep>) =>
      canvasNodes(flow([step('a', [], a), review(r)]))[0].status
    expect(status({ status: 'delivered' }, { status: 'running' })).toBe('reviewing')
    expect(status({ status: 'delivered' }, { status: 'pending' })).toBe('reviewing')
    expect(
      status({ status: 'delivered' }, { status: 'delivered', result: { summary: 'ok', files: [], verdict: 'pass' } }),
    ).toBe('delivered')
    expect(status({ status: 'pending', rejects: 1 }, { status: 'pending' })).toBe('pending')
    expect(status({ status: 'delivered' }, { status: 'failed' })).toBe('failed')
  })

  it('审查审的是另一步审查：不并，照常是节点', () => {
    const nodes = canvasNodes(
      flow([
        step('a'),
        step('r1', ['a'], { kind: 'review', target: 'a' }),
        step('r2', ['r1'], { kind: 'review', target: 'r1' }),
      ]),
    )
    expect(nodes.map(n => n.step.id)).toEqual(['a', 'r2'])
  })
})

describe('连线', () => {
  it('需求接起点，终点接交付；颜色看上下游状态', () => {
    const steps = [step('a', [], { status: 'delivered' }), step('b', ['a'], { status: 'running' }), step('c', ['a'])]
    const nodes = canvasNodes(flow(steps))
    const wires = canvasWires(nodes, false)
    expect(wires).toEqual([
      { from: IN, to: 'a', state: 'done' },
      { from: 'a', to: 'b', state: 'flow' },
      { from: 'a', to: 'c', state: 'ready' },
      { from: 'b', to: OUT, state: 'idle' },
      { from: 'c', to: OUT, state: 'idle' },
    ])
    expect(neighbours(steps, steps[0]).down.map(s => s.id)).toEqual(['b', 'c'])
  })

  it('流程完成：最后一段也是完成色', () => {
    const nodes = canvasNodes(flow([step('a', [], { status: 'delivered' })], 'done'))
    expect(canvasWires(nodes, true).at(-1)).toEqual({ from: 'a', to: OUT, state: 'done' })
  })
})

describe('连线：间距和叠放', () => {
  // T1 → (T2 ∥ T3) → (T4 ∥ T5) → T6
  const nodes = () =>
    canvasNodes(
      flow([
        step('t1'),
        step('t2', ['t1']),
        step('t3', ['t1']),
        step('t4', ['t2', 't3']),
        step('t5', ['t2', 't3']),
        step('t6', ['t4', 't5']),
      ]),
    )

  it('一根线窄，扇出 / 扇入中等，多对多最宽', () => {
    const n = nodes()
    // 需求→T1、T1→(T2,T3)、(T2,T3)→(T4,T5)、(T4,T5)→T6、T6→交付
    expect(columnGaps(canvasStages(n), canvasWires(n, false))).toEqual([30, 46, 76, 46, 30])
  })

  it('进行中、出错的线排在最后（画在最上面），没开始的在最前', () => {
    const wires = canvasWires(
      canvasNodes(
        flow([step('a', [], { status: 'delivered' }), step('b', ['a'], { status: 'running' }), step('c', ['b'])]),
      ),
      false,
    )
    expect([...wires].sort(byWireZ).map(w => w.state)).toEqual(['idle', 'idle', 'done', 'flow'])
  })
})

const cmd = (command: string) => ({ kind: 'command' as const, command, description: null })
const tool = (name: string) => ({ kind: 'tool', tool: 'mcp', name, title: '' }) as unknown as ChannelStepBody

describe('步骤阶段（按工具推断）', () => {
  it('读搜算调查，改文件算修改，跑检查算验证，task_done 算交付', () => {
    expect(phaseOf(cmd('rg foo src'))).toBe('look')
    expect(phaseOf({ kind: 'file_change', changes: [] })).toBe('edit')
    expect(phaseOf(cmd('pnpm typecheck'))).toBe('verify')
    expect(phaseOf(cmd('npx vitest run'))).toBe('verify')
    expect(phaseOf(tool('mcp__pixelsky_channel__task_done'))).toBe('deliver')
    expect(phaseOf(tool('Edit'))).toBe('edit')
  })
  it('现在在最近一步的阶段；调研跳过修改', () => {
    const p = stepPhases([cmd('cat a.ts'), { kind: 'file_change', changes: [] }], 'change')
    expect(p.now).toBe('edit')
    expect([...p.seen]).toEqual(['look', 'edit'])
    expect(stepPhases([], 'research')).toMatchObject({ now: 'look', skip: ['edit'] })
  })
})
