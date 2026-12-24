import { describe, expect, it } from 'vitest'
import { decisionMarkdown } from './decisionText'

describe('decisionMarkdown', () => {
  it('一行里的编号拆成列表，外面的括号和结尾标点去掉', () => {
    expect(
      decisionMarkdown(
        '请对上面 3 个分歧拍板（1. **七咒之戒**是否统一；2. **102 风味**要不要瘦身到 ~80；3. 先按 `2→5` 落地（先止血））。',
      ),
    ).toBe(
      '请对上面 3 个分歧拍板\n\n1. **七咒之戒**是否统一\n2. **102 风味**要不要瘦身到 ~80\n3. 先按 `2→5` 落地（先止血）',
    )
    expect(decisionMarkdown('选哪个：（1）保留（2）删除（慢）')).toBe('选哪个\n\n1. 保留\n2. 删除（慢）')
    expect(decisionMarkdown('1、删旧表 2、留着')).toBe('1. 删旧表\n2. 留着')
  })

  it('没编号、只有一条、小数和版本号：原样', () => {
    for (const text of ['删旧组件吗？', '第 1. 步要不要跳过？', '用 1.5 还是 2.5？', '升到 v1.2 还是 v2.0'])
      expect(decisionMarkdown(text)).toBe(text)
  })
})
