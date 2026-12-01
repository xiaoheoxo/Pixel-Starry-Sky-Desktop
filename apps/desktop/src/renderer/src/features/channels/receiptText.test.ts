import { describe, expect, it } from 'vitest'
import { inlineParts, receiptText } from './receiptText'

describe('receiptText', () => {
  it('交了 points：summary 原样当导语', () => {
    expect(receiptText(' 判定放服务端。 ', ['a', ' ', 'b'])).toEqual({ lead: '判定放服务端。', points: ['a', 'b'] })
  })

  it('短 summary 不拆', () => {
    expect(receiptText('改好了 1) 一处 2) 两处', undefined)).toEqual({ lead: '改好了 1) 一处 2) 两处', points: [] })
  })

  it('长 summary 按 1) 2) 编号拆成要点，编号前的当导语', () => {
    const long = `调研完成，没改任何文件。结论： 1) 判定放在服务端，${'很长'.repeat(30)}。 2) 按钮在构造里用 addToLeftToolbar 加（243 行前）。 3) 快捷写走 playToServer 包。`
    const r = receiptText(long, [])
    expect(r.lead).toBe('调研完成，没改任何文件。结论')
    expect(r.points).toHaveLength(3)
    expect(r.points[1]).toBe('按钮在构造里用 addToLeftToolbar 加（243 行前）。')
  })

  it('编号前没有话：第一条的第一句当导语', () => {
    const r = receiptText(`① 第一件事做完了。后面${'细节'.repeat(60)} ② 第二件`, [])
    expect(r.lead).toBe('第一件事做完了。')
    expect(r.points).toHaveLength(2)
  })

  it('没有编号但分了行：第一行当导语', () => {
    const r = receiptText(`总结一句\n- ${'甲'.repeat(80)}\n- ${'乙'.repeat(40)}`, [])
    expect(r.lead).toBe('总结一句')
    expect(r.points).toEqual(['甲'.repeat(80), '乙'.repeat(40)])
  })
})

describe('inlineParts', () => {
  const codes = (s: string) =>
    inlineParts(s)
      .filter(p => p.code)
      .map(p => p.text)

  it('有反引号只认反引号', () => {
    expect(inlineParts('改 `a.b` 和 FooBar')).toEqual([
      { code: false, text: '改 ' },
      { code: true, text: 'a.b' },
      { code: false, text: ' 和 FooBar' },
    ])
  })

  it('没反引号时猜类名、方法、注解、常量', () => {
    expect(
      codes(
        '在 CraftConfirmMenuReportMixin 里对 result.finalOutput 判定，用 @GuiSync(30_102) 同步，和 TERMINAL_STYLE 同列，发 playToServer 包，en_us 也加',
      ),
    ).toEqual([
      'CraftConfirmMenuReportMixin',
      'result.finalOutput',
      '@GuiSync(30_102)',
      'TERMINAL_STYLE',
      'playToServer',
      'en_us',
    ])
  })

  it('普通中英文句子不当代码', () => {
    expect(codes('Done. All tests pass，改好了')).toEqual([])
  })
})
