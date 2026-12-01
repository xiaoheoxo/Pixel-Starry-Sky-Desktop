import { describe, expect, it } from 'vitest'
import { normalizeDecisions, parseDecideItem } from './decisions'

describe('parseDecideItem / normalizeDecisions', () => {
  it('按 ｜ 分隔问题和选项，识别（建议）作为默认主按钮', () => {
    expect(parseDecideItem('上传成功后自动重算报告吗？｜要（建议）｜不要')).toEqual({
      q: '上传成功后自动重算报告吗？',
      options: ['要（建议）', '不要'],
      suggested: 0,
    })
  })

  it('兼容末尾括号选项，不误拆普通括号注释', () => {
    expect(parseDecideItem('自动重算报告吗？（要（建议） / 不要）')).toEqual({
      q: '自动重算报告吗？',
      options: ['要（建议）', '不要'],
      suggested: 0,
    })
    expect(parseDecideItem('向导上传暂时不接撤回（uploadUndo）')).toEqual({
      q: '向导上传暂时不接撤回（uploadUndo）',
      options: [],
    })
  })

  it('优先使用结构化 decisions，旧数据退回解析 decide', () => {
    expect(
      normalizeDecisions({
        decide: ['旧问题｜甲｜乙'],
        decisions: [{ q: '新问题', options: ['甲', '乙'], answer: '甲' }],
      }),
    ).toEqual([{ q: '新问题', options: ['甲', '乙'], answer: '甲' }])
    expect(normalizeDecisions({ decide: ['默认存到哪'] })).toEqual([{ q: '默认存到哪', options: [] }])
  })
})
