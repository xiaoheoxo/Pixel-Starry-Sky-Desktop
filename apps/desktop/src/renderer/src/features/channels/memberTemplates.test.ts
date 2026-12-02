import { describe, expect, it } from 'vitest'
import {
  MEMBER_TEMPLATE_MAX,
  createBuiltinTemplates,
  importMemberTemplatesJson,
  mergeMemberTemplates,
  moveMemberTemplate,
  parseMemberTemplates,
  resolveMemberTemplate,
  restoreBuiltinTemplates,
  templateFromAgentForm,
  withMemberTemplate,
  withoutMemberTemplate,
  type MemberTemplate,
} from './memberTemplates'

const sample = (id: string, extra: Partial<MemberTemplate> = {}): MemberTemplate => ({
  id,
  pinned: true,
  label: `模板 ${id}`,
  instructions: '负责测试与验证',
  updatedAt: 1,
  ...extra,
})

describe('parseMemberTemplates', () => {
  it('首次无数据时返回 4 个内置模板', () => {
    const state = parseMemberTemplates(null)
    expect(state.items).toHaveLength(4)
    expect(state.items.every(t => t.builtin && t.pinned)).toBe(true)
  })

  it('坏 JSON 回退到内置模板，坏条目会被跳过', () => {
    expect(parseMemberTemplates('not json').items).toHaveLength(4)
    const parsed = parseMemberTemplates(
      JSON.stringify({
        items: [
          {
            id: 'ok',
            label: 'QA',
            instructions: '写测试',
            effort: 'bad',
            permission: 'bad',
            avatar: { style: 'icon', color: 'green', icon: 'bug' },
          },
          { id: 123, label: 'bad' },
        ],
      }),
    )
    expect(parsed.items).toHaveLength(1)
    expect(parsed.items[0].id).toBe('ok')
    expect(parsed.items[0].effort).toBeUndefined()
    expect(parsed.items[0].permission).toBeUndefined()
    expect(parsed.items[0].avatar).toEqual({ style: 'icon', color: 'green', icon: 'bug' })
  })
})

describe('withMemberTemplate / withoutMemberTemplate / moveMemberTemplate', () => {
  it('同 id 更新，超过上限抛错', () => {
    const full = {
      items: Array.from({ length: MEMBER_TEMPLATE_MAX }, (_, i) => sample(`t${i}`)),
    }
    expect(() => withMemberTemplate(full, sample('new'))).toThrow()
    const updated = withMemberTemplate(full, sample('t0', { label: '已改名' }))
    expect(updated.items[0].label).toBe('已改名')
  })

  it('删除与上下调序正常工作', () => {
    const s1 = { items: [sample('a'), sample('b'), sample('c')] }
    expect(moveMemberTemplate(s1, 'b', -1).items.map(t => t.id)).toEqual(['b', 'a', 'c'])
    expect(moveMemberTemplate(s1, 'a', -1).items.map(t => t.id)).toEqual(['a', 'b', 'c'])
    expect(withoutMemberTemplate(s1, 'b').items.map(t => t.id)).toEqual(['a', 'c'])
  })

  it('恢复预置会恢复 4 个内置模板并保留自建模板', () => {
    const modified = {
      items: [{ ...createBuiltinTemplates()[0], modified: true, label: '自定义前端' }, sample('custom-1')],
    }
    const restored = restoreBuiltinTemplates(modified)
    expect(restored.items.filter(t => t.builtin)).toHaveLength(4)
    expect(restored.items.find(t => t.id === 'builtin:frontend')?.modified).toBe(false)
    expect(restored.items.some(t => t.id === 'custom-1')).toBe(true)
  })
})

describe('resolveMemberTemplate / templateFromAgentForm / importMemberTemplatesJson', () => {
  it('未修改的内置模板按词典解析，修改后保留自定义文本', () => {
    const builtin = createBuiltinTemplates()[1]
    expect(resolveMemberTemplate(builtin).label).toBeTruthy()
    const edited = { ...builtin, modified: true, label: '安全审计', instructions: '只读审计' }
    expect(resolveMemberTemplate(edited).label).toBe('安全审计')
    expect(resolveMemberTemplate(edited).instructions).toBe('只读审计')
  })

  it('按勾选的部分从表单生成模板，支持导入导出往返', () => {
    const tpl = templateFromAgentForm({
      id: 't1',
      label: '架构师',
      pinned: true,
      parts: ['identity', 'model'],
      name: '架构',
      avatar: { style: 'icon', color: 'purple', icon: 'sparkles' },
      instructions: '负责方案设计',
      engine: 'claude',
      source: 'self',
      model: 'claude-opus-4-6',
      groupId: null,
      effort: 'high',
      permission: 'plan',
      fast: 'follow',
      ultracode: 'follow',
      mode: 'shared',
      tools: { mode: 'only', ids: ['mcp-1'] },
    })
    expect(tpl.memberName).toBe('架构')
    expect(tpl.model).toBe('claude-opus-4-6')
    expect(tpl.permission).toBe('plan')
    expect(tpl.mode).toBeUndefined()
    expect(tpl.tools).toBeUndefined()

    const imported = importMemberTemplatesJson(JSON.stringify([tpl]))
    expect(imported).toHaveLength(1)
    expect(imported[0].label).toBe('架构师')
    expect(() => importMemberTemplatesJson('{}')).toThrow()
  })
})

describe('mergeMemberTemplates', () => {
  it('keeps existing templates, replaces by id and appends the rest', () => {
    const state = { items: [sample('a'), sample('b')] }
    const next = mergeMemberTemplates(state, [sample('b', { label: '新的 b' }), sample('c')])
    expect(next.items.map(t => t.id)).toEqual(['a', 'b', 'c'])
    expect(next.items[1].label).toBe('新的 b')
  })

  it('refuses to go over the limit instead of dropping templates', () => {
    const state = { items: Array.from({ length: MEMBER_TEMPLATE_MAX }, (_, i) => sample(`t${i}`)) }
    expect(() => mergeMemberTemplates(state, [sample('extra')])).toThrow()
    expect(mergeMemberTemplates(state, [sample('t0', { label: '换掉' })]).items).toHaveLength(MEMBER_TEMPLATE_MAX)
  })

  it('gives repeated ids in one import their own id', () => {
    const imported = importMemberTemplatesJson(JSON.stringify([sample('same'), sample('same', { label: '第二个' })]))
    expect(imported).toHaveLength(2)
    expect(new Set(imported.map(t => t.id)).size).toBe(2)
    expect(imported[0].id).toBe('same')
  })
})
