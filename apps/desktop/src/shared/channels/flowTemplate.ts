// 流程模板（docs/ui/channels-pipeline.md）：拟计划的成员只挑模板、填几个空，步骤由软件按模板生成，
// 省掉模型从头画依赖图的输出。三种：简单（直接修改）、标准（调研 → 修改）、复杂（并行调研 → 汇总 → 并行修改）。
// 汇总不再派一步：交付报告由软件拼；检查由软件跑；审查是可选的（软件按改动大小决定叫不叫，见 reviewSkippable）
import type { FlowStepInput, FlowTemplate, FlowTemplateFill } from '../types/channels'
import { FLOW_MAX_STEPS } from './flowEdit'

export const FLOW_TEMPLATES: readonly FlowTemplate[] = ['small', 'std', 'big']

// 软件生成的步骤标题：存进流程、也发给成员看（和 flowEdit 里「审查：」一样不走界面翻译）
const BRIEF_TITLE = '写改动说明'
const REVIEW_TITLE = '审查：'

/**
 * 按模板把填好的空展开成草稿步骤（id 按顺序 s1、s2……）。
 * - 简单：只有修改步，互不依赖。
 * - 标准：一个调研步（第一个调研问题）→ 修改步。
 * - 复杂：调研步并行 → 主 Agent 写改动说明 → 修改步。只有一个调研步时省掉改动说明，调研结论直接交给修改。
 * 有审核人时每个修改步后面挂一步可选的审查。超过步数上限抛错
 */
export function expandTemplate(template: FlowTemplate, fill: FlowTemplateFill): FlowStepInput[] {
  if (!fill.changes.length) throw new Error('至少要有一步修改')
  const steps: FlowStepInput[] = []
  const add = (s: Omit<FlowStepInput, 'id'>): string => {
    const id = `s${steps.length + 1}`
    steps.push({ id, ...s })
    return id
  }
  const research = template === 'small' ? [] : template === 'std' ? fill.research.slice(0, 1) : fill.research
  const researchIds = research.map(r =>
    add({ title: r.title, goal: r.goal, memberId: r.memberId, deps: [], kind: 'work', role: 'research' }),
  )
  const brief =
    researchIds.length > 1
      ? add({
          title: fill.briefTitle || BRIEF_TITLE,
          goal: '',
          memberId: fill.planner,
          deps: researchIds,
          kind: 'work',
          role: 'brief',
        })
      : null
  const before = brief ? [brief] : researchIds
  const changeIds = fill.changes.map(c => ({
    id: add({ title: c.title, goal: c.goal, memberId: c.memberId, deps: before, kind: 'work', role: 'change' }),
    title: c.title,
  }))
  if (fill.reviewer)
    for (const c of changeIds)
      add({
        title: `${REVIEW_TITLE}${c.title}`,
        memberId: fill.reviewer,
        deps: [c.id],
        kind: 'review',
        target: c.id,
        optional: true,
      })
  if (steps.length > FLOW_MAX_STEPS) throw new Error(`一个流程最多 ${FLOW_MAX_STEPS} 步，少拆几步`)
  return steps
}

/** 审查能不能由软件跳过：检查都过了（没配检查、又有改动时不跳）、改动不到 REVIEW_SKIP_LINES 行、没碰配置和公共接口 */
export const REVIEW_SKIP_LINES = 50

const SENSITIVE =
  /(^|\/)(package\.json|pnpm-lock\.yaml|package-lock\.json|yarn\.lock|tsconfig[^/]*\.json|\.env[^/]*|[^/]*\.config\.[cm]?[jt]s|[^/]*\.ya?ml)$|(^|\/)(shared|protocol|types)\//i

export function reviewSkippable(input: {
  /** 被审的那一步改了多少行；null 是没记到 */
  diff: { added: number; removed: number } | null
  files: readonly string[]
  /** 产出检查：none 是没配检查 / 没跑；running 还在跑 */
  checks: 'none' | 'running' | 'pass' | 'fail'
}): boolean | 'wait' {
  const lines = input.diff ? input.diff.added + input.diff.removed : 0
  if (!lines && !input.files.length) return true
  if (input.checks === 'running') return 'wait'
  if (input.checks !== 'pass') return false
  if (lines >= REVIEW_SKIP_LINES) return false
  return !input.files.some(f => SENSITIVE.test(f.replace(/\\/g, '/')))
}
