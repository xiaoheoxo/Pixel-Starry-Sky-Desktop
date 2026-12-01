// 接力解析前去掉代码（withoutCode）：围栏按 Markdown 的规则认，和界面显示一致
import { describe, expect, it } from 'vitest'
import { flowAnswersPrompt, flowPlanPrompt, flowRefinePrompt, flowRemindPrompt, withoutCode } from './prompt'

describe('withoutCode', () => {
  it('代码里的字符串含同样的围栏字符：不提前结束，后面的 @ 仍在代码里', () => {
    expect(withoutCode('~~~js\nconst d = "~~~";\n// @乙 仅供展示\n~~~')).not.toContain('@乙')
    expect(withoutCode('```js\nconst d = "```";\n// @乙 仅供展示\n```')).not.toContain('@乙')
  })

  it('结束围栏不能比开头短，可以更长、可以缩进最多 3 格、后面可以有空白', () => {
    expect(withoutCode('````\n```\n@乙\n````\n@甲 看看')).toBe('\n@甲 看看')
    expect(withoutCode('```\n@乙\n   `````  \n@甲')).toBe('\n@甲')
    // 不同字符不算结束
    expect(withoutCode('```\n~~~\n@乙\n```\n@甲')).toBe('\n@甲')
  })

  it('没闭合的围栏一直算到末尾；反引号围栏的信息串里有反引号时不是围栏', () => {
    expect(withoutCode('先看\n\n~~~\n@乙 改一下')).toBe('先看\n\n')
    expect(withoutCode('``` a`b\n@乙')).toContain('@乙')
  })

  it('代码块的位置留一个空行：前后两段仍是两段；行内代码照旧去掉', () => {
    expect(withoutCode('@甲 前面\n```\nx\n```\n@乙 后面')).toBe('@甲 前面\n\n@乙 后面')
    expect(withoutCode('用 `@乙` 这个写法，@甲 看看')).toBe('用  这个写法，@甲 看看')
  })

  it('引用里的围栏、列表项里缩进 4 格以上的围栏、缩进 4 格的代码块都算代码', () => {
    expect(withoutCode('> 看这段\n> ~~~js\n> // @乙\n> ~~~\n\n@甲')).not.toContain('@乙')
    expect(withoutCode('- 第一步\n\n    ```js\n    // @乙\n    ```\n\n@甲')).not.toContain('@乙')
    expect(withoutCode('例子：\n\n    // @乙 改一下\n\n@甲 看看')).toBe('例子：\n\n\n\n@甲 看看')
  })

  it('段落的续行缩进 4 格不是代码：@ 仍要认', () => {
    expect(withoutCode('先看这里\n    @乙 改一下')).toContain('@乙')
  })
})

describe('拆流程的提示词（docs/ui/channels-pipeline.md §12 第 2 条）', () => {
  it('选模板填空，不写 steps、不加汇总；并行的修改不改同一批文件', () => {
    const input = { channel: 'web', request: '加导出', members: [{ name: '画师', role: '' }] }
    const zh = flowPlanPrompt({ ...input, locale: 'zh-CN' })
    expect(zh).toContain('选一个模板、填空')
    expect(zh).toContain('不要加汇总步骤')
    expect(zh).toContain('不要让两项改同一批文件')
    expect(flowPlanPrompt({ ...input, locale: 'en-US' })).toContain('must not touch the same files')
  })
})

describe('拟计划带工作区', () => {
  it('频道设了文件夹：拟计划的提示词里有这一段；没设就不带', () => {
    const base = { locale: 'zh-CN' as const, channel: 'ae2', request: '一键写样板', members: [] }
    const workspace = '这个频道涉及的文件夹（活需要时去里面找；只读的只看不改）：\n- E:\\AE2（主目录）'
    expect(flowPlanPrompt({ ...base, workspace })).toContain('E:\\AE2（主目录）')
    expect(flowPlanPrompt(base)).not.toContain('涉及的文件夹')
  })
})

// Codex 不把 MCP 工具直接列给模型：gpt-5 系列要 tool_search，gpt-6 系列在代码模式的 exec 里
describe('频道工具怎么找', () => {
  it('出计划和交付的提示词都教了，中英文都有', () => {
    for (const locale of ['zh-CN', 'en-US'] as const) {
      const plan = flowPlanPrompt({ locale, channel: 'web', request: '改按钮', members: [] })
      for (const text of [plan, flowRemindPrompt(locale)]) {
        expect(text).toContain('tool_search')
        expect(text).toContain('tools.mcp__pixelsky_channel__')
      }
    }
  })

  it('修改计划和答完问题也要求交回 template，并带上现有步骤的 goal 与 role', () => {
    const refined = flowRefinePrompt({
      locale: 'zh-CN',
      from: '你',
      text: '第 2 步加上边界检查',
      template: 'std',
      steps: [{ title: '核对链路', role: 'research', goal: '交付链路说明', member: 'GPT', deps: [], kind: 'work' }],
      brief: null,
    })
    expect(refined).toContain('现在的模板：std')
    expect(refined).toContain('research')
    expect(refined).toContain('交付链路说明')
    expect(refined).toContain('template')
    expect(flowAnswersPrompt('zh-CN', [{ q: '用哪种？', a: '第一种' }])).toContain('template')
    expect(flowAnswersPrompt('en-US', [{ q: 'Which?', a: 'First' }])).toContain('template')
  })
})
