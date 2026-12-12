// 进度卡片按轮次的显示（docs/ui/progress-card.md §11）：已完成收成一行、上一轮没做完的；收起时顶部那一条（§4）
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
vi.hoisted(() => {
  ;(globalThis as { window?: unknown }).window ??= {
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }
})
import { overviewPrefs } from '@/features/panel/overview/overviewPrefs'
import type { TodoStep } from '@pixelsky/protocol'
import { I18nProvider } from '@/i18n/I18nProvider'
import { tr } from '../../../i18n/core'
import { ProgressCard, type Progress } from './ProgressCard'
import { emptyEdits, planEditKey, setPlanEdits, toggleMark } from './planEdits'
import type { Plan, ProgressAgent } from './progressData'

const step = (text: string, status: TodoStep['status']): TodoStep => ({ text, status })
const render = (
  plan: Plan,
  extra: {
    docked?: boolean
    onDock?: () => void
    onConfigure?: () => void
    overrideCount?: number
    planEditing?: { sessionId: string; send: (text: string) => Promise<void> }
  } = {},
  more: { plan?: Plan | null; agents?: ProgressAgent[]; background?: boolean } = {},
): string => {
  const progress: Progress = {
    plan: more.plan === undefined ? plan : more.plan,
    agents: more.agents ?? [],
    background: more.background ?? false,
    working: true,
    visible: true,
    dismiss: () => {},
    reveal: () => {},
  }
  return renderToStaticMarkup(
    <I18nProvider>
      <ProgressCard progress={progress} {...extra} />
    </I18nProvider>,
  )
}
const collapsedPref = () => vi.stubGlobal('localStorage', { getItem: () => '1', setItem: () => {} })

afterEach(() => vi.unstubAllGlobals())

describe('ProgressCard', () => {
  const plan: Plan = {
    id: 'p',
    done: 2,
    steps: [
      step('第一步', 'completed'),
      step('第二步', 'completed'),
      step('第三步', 'in_progress'),
      step('第四步', 'pending'),
    ],
  }

  it('步骤少时做完的留在原位：虚线圈、转圈、打勾三种状态都画出来', () => {
    const html = render(plan)
    expect(html).not.toContain(tr('session.progress.doneFolded', { n: 2 }))
    for (const text of ['第一步', '第二步', '第三步', '第四步']) expect(html).toContain(text)
    expect(html.match(/data-status="completed"/g)).toHaveLength(2)
    expect(html.match(/data-status="in_progress"/g)).toHaveLength(1)
    expect(html.match(/data-status="pending"/g)).toHaveLength(1)
    // 正在干活时当前步骤的圈才转
    expect(html).toContain('animate-spin')
    expect(html).toContain('data-progress-float')
    expect(html).not.toContain('data-progress-strip')
  })

  it('超过 8 步、做完两步起收成一行，当前和后面的步骤都在', () => {
    const steps = Array.from({ length: 9 }, (_, i) =>
      step(`步骤${i + 1}号`, i < 2 ? 'completed' : i === 2 ? 'in_progress' : 'pending'),
    )
    const html = render({ id: 'p', done: 2, steps })
    expect(html).toContain(tr('session.progress.doneFolded', { n: 2 }))
    expect(html).not.toContain('步骤1号')
    expect(html).toContain('步骤3号')
    expect(html).toContain('步骤9号')
  })

  it('全做完时列全，不收', () => {
    const html = render({ id: 'p', done: 2, steps: [step('第一步', 'completed'), step('第二步', 'completed')] })
    expect(html).toContain('第一步')
    expect(html).not.toContain(tr('session.progress.doneFolded', { n: 2 }))
  })

  // docs/ui/progress-card.md §13：对话里已经有每个子智能体的小框
  it('子智能体分区：有计划时只留一行；没有计划、后台续跑、有后台子智能体照旧逐个列', () => {
    const agents = [
      { id: 'a1', label: '补测试的那个', state: 'running', background: false },
    ] as unknown as ProgressAgent[]
    const brief = render(plan, {}, { agents })
    expect(brief).toContain('data-progress-agents="brief"')
    expect(brief).toMatch(/<ul hidden=""[^>]*>/)
    expect(brief).not.toContain('补测试的那个')
    const backgroundAgent = [{ ...agents[0], background: true }] as unknown as ProgressAgent[]
    for (const html of [
      render(plan, {}, { agents, plan: null }),
      render(plan, {}, { agents, background: true }),
      render(plan, {}, { agents: backgroundAgent }),
    ]) {
      expect(html).toContain('data-progress-agents=""')
      expect(html).not.toMatch(/<ul hidden=""/)
      expect(html).toContain('补测试的那个')
    }
  })

  it('停靠在概况里：概况「智能体」分组开着时只留一行（各个智能体列在那里）；有后台子智能体、分组隐藏了照旧逐个列', () => {
    const agents = [
      { id: 'a1', label: '补测试的那个', state: 'running', background: false },
    ] as unknown as ProgressAgent[]
    for (const extra of [{ agents }, { agents, plan: null }])
      expect(render(plan, { docked: true }, extra)).toContain('data-progress-agents="brief"')
    // 后台的只能在这里单个停止
    const background = render(
      plan,
      { docked: true },
      { agents: [{ ...agents[0], background: true }] as ProgressAgent[] },
    )
    expect(background).toContain('data-progress-agents=""')
    expect(background).toContain('补测试的那个')
    overviewPrefs.toggleHidden('agents')
    try {
      const html = render(plan, { docked: true }, { agents })
      expect(html).toContain('data-progress-agents=""')
      expect(html).toContain('补测试的那个')
    } finally {
      overviewPrefs.toggleHidden('agents')
    }
  })

  it('上一轮没做完的排在最后、带标记，不算进度', () => {
    const html = render({ id: 'p', done: 0, steps: [step('新的', 'in_progress')], carried: [step('旧的', 'pending')] })
    expect(html).toContain(tr('session.progress.steps', { done: 0, total: 1 }))
    expect(html.indexOf('新的')).toBeLessThan(html.indexOf('旧的'))
    expect(html).toContain(tr('session.progress.carried'))
  })

  it('折叠时收成顶部一条，写当前步骤；卡片和列表不显示', () => {
    collapsedPref()
    const html = render(plan)
    expect(html).toContain('data-progress-strip')
    expect(html).not.toContain('data-progress-float')
    expect(html).not.toContain('<section')
    expect(html).toContain('第三步')
    expect(html).not.toContain('第四步')
    // 有当前步骤：特别窄时概要让给它
    expect(html).toContain('data-progress-sum')
  })

  it('折叠且全做完：写全部完成，这一句在多窄都不藏', () => {
    collapsedPref()
    const html = render({ id: 'p', done: 1, steps: [step('第一步', 'completed')] })
    expect(html).toContain(tr('session.progress.allDone', { total: 1 }))
    expect(html).not.toContain('第一步')
    expect(html).not.toContain('data-progress-sum')
  })

  it('去概况的按钮：浮着和收成一条时都有，没传 onDock（代码模式）就没有', () => {
    const onDock = () => {}
    expect(render(plan)).not.toContain(tr('overview.dock'))
    expect(render(plan, { onDock })).toContain(tr('overview.dock'))
    collapsedPref()
    expect(render(plan, { onDock })).toContain(tr('overview.dock'))
  })

  it('后续子任务设置入口只在提供编辑能力时显示，浮层和收起条都有', () => {
    const onConfigure = () => {}
    expect(render(plan)).not.toContain(tr('subagentRoute.session.title'))
    expect(render(plan, { onConfigure, overrideCount: 2 })).toContain(tr('subagentRoute.session.overridden', { n: 2 }))
    collapsedPref()
    expect(render(plan, { onConfigure })).toContain(tr('subagentRoute.session.title'))
  })

  it('停靠：不浮着、没有条，没有 ✕ 和停靠按钮；存过的折叠偏好不管用', () => {
    collapsedPref()
    const html = render(plan, { docked: true, onDock: () => {} })
    expect(html).not.toContain('data-progress-float')
    expect(html).not.toContain('data-progress-strip')
    expect(html).not.toContain('absolute')
    expect(html).not.toContain(tr('session.progress.dismiss'))
    expect(html).not.toContain(tr('overview.dock'))
    expect(html).toContain('第四步')
  })
})

describe('用户改计划（docs/ui/feature-gaps-batch1.md §2）', () => {
  const plan: Plan = {
    id: 'todo-1',
    steps: [step('读登录流程', 'completed'), step('补单元测试', 'in_progress'), step('更新 README', 'pending')],
    done: 1,
  }
  const planEditing = { sessionId: 's1', send: async () => {} }

  it('能改时有「加一条」；没改动时不出「告诉 AI」；只读不出编辑入口', () => {
    const html = render(plan, { planEditing })
    expect(html).toContain(tr('session.planEdit.add'))
    expect(html).not.toContain('data-plan-tell')
    expect(render(plan)).not.toContain(tr('session.planEdit.add'))
  })

  it('攒了改动：行上标「你跳过」，底部出「改了 N 处」和「告诉 AI」；AI 换了步骤就作废', () => {
    const key = planEditKey('s1', 'todo-1')
    setPlanEdits(key, toggleMark(emptyEdits(plan.steps), 2, 'skipped'))
    const html = render(plan, { planEditing })
    expect(html).toContain(tr('session.planEdit.markedSkip'))
    expect(html).toContain(tr('session.planEdit.count', { n: 1 }))
    expect(html).toContain('data-plan-tell')
    const changed: Plan = { ...plan, steps: [...plan.steps, step('跑 e2e', 'pending')] }
    expect(render(changed, { planEditing })).not.toContain('data-plan-tell')
    setPlanEdits(key, null)
  })
})
