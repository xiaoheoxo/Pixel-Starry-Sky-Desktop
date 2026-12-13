// 查看器里的 Excel 网格、Word / PPT 的文档模式显示（docs/ui/feature-gaps-batch2.md §2）：列头字母、行号、超过上限的说明、底部切表
import { renderToStaticMarkup } from 'react-dom/server'
import { strToU8, zipSync } from 'fflate'
import { describe, expect, it, vi } from 'vitest'

// 文档预览（带批注）、输入框、附件读取一加载就要 window（预加载桥、store）：换成空的，Word / PPT 直接用 Markdown 渲染
vi.mock('./MarkdownPreview', () => ({ MarkdownPreview: () => null }))
vi.mock('./attachToComposer', () => ({ attachToComposer: vi.fn() }))
vi.mock('@/features/session/attachments/files', () => ({ readTextFile: vi.fn() }))
import { I18nProvider } from '@/i18n/I18nProvider'
import { Markdown } from '@/ui/markdown/Markdown'
import { Sheets } from './OfficePreview'
import { openOffice, sheetView } from './officeView'

describe('Excel 网格', () => {
  it('列头 A、B、C，行号从 1 起，数字靠右；超过上限写明一共多少；每个表一个标签', () => {
    const cells = Array.from({ length: 5 }, (_, r) => ['名称' + r, String(r * 10), r === 0 ? '备注' : undefined])
    const html = renderToStaticMarkup(<Sheets sheets={[sheetView('一月', cells, 3), sheetView('二月', [])]} />)
    expect(html).toMatch(
      /<th[^>]*scope="col"[^>]*>A<\/th><th[^>]*scope="col"[^>]*>B<\/th><th[^>]*scope="col"[^>]*>C<\/th>/,
    )
    expect(html).toMatch(/<th[^>]*scope="row"[^>]*>1<\/th>/)
    expect(html).toMatch(/<th[^>]*scope="row"[^>]*>3<\/th>/)
    expect(html).not.toMatch(/<th[^>]*scope="row"[^>]*>4<\/th>/)
    expect(html).toMatch(/<td[^>]*text-right[^>]*><div[^>]*>20<\/div>/)
    expect(html).toContain('共 5 行，只显示前 3 行')
    expect(html).toMatch(/role="tab" aria-selected="true"[^>]*>一月</)
    expect(html).toMatch(/role="tab" aria-selected="false"[^>]*>二月</)
  })
  it('有字的格子都能悬停看全文（中文二十几个字就截断了）', () => {
    const address = '北京市海淀区中关村南大街五号院八号楼十二层一二零三室'
    const html = renderToStaticMarkup(<Sheets sheets={[sheetView('表', [[address, '']])]} />)
    expect(html).toContain(`title="${address}"`)
    expect(html.match(/<td[^>]*title=/g)).toHaveLength(1)
  })
})

/** 打开 Office 包，按查看器一样用文档模式渲染 */
async function rendered(files: Record<string, string>): Promise<string> {
  const view = await openOffice(zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)]))))
  if (view.kind === 'xlsx') throw new Error('not a document')
  return renderToStaticMarkup(
    <I18nProvider>
      <Markdown document text={view.markdown} />
    </I18nProvider>,
  )
}

describe('Word / PPT 按文档模式显示', () => {
  it('Word：段首 Tab、空格缩进不变成代码块，段内换行留着，字里的 __init__ 不变成加粗', async () => {
    const p = (runs: string): string => `<w:p><w:r>${runs}</w:r></w:p>`
    const body = [
      p('<w:tab/><w:t>正文第一段</w:t>'),
      p('<w:t xml:space="preserve">    四个空格开头</w:t>'),
      p('<w:t>姓名：张三</w:t><w:br/><w:t>电话：123</w:t>'),
      p('<w:t>调用 __init__ 和 a*b*c，# 不是标题</w:t>'),
    ].join('')
    const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
    const html = await rendered({ 'word/document.xml': `<w:document ${W}><w:body>${body}</w:body></w:document>` })
    expect(html).not.toMatch(/<pre|<code/)
    expect(html).toMatch(/<p[^>]*>正文第一段<\/p>/)
    expect(html).toMatch(/<p[^>]*>四个空格开头<\/p>/)
    expect(html).toMatch(/姓名：张三<br\/>\s*电话：123/)
    expect(html).toContain('调用 __init__ 和 a*b*c，# 不是标题')
    expect(html).not.toMatch(/<strong|<em|<h1/)
  })
  it('PPT：副标题几段各占一行，要点后面的普通行、表格不被吞进要点', async () => {
    const A = 'xmlns:a="a" xmlns:p="p" xmlns:r="r"'
    const sp = (type: string, ...paras: string[]): string =>
      `<p:sp><p:nvSpPr><p:nvPr><p:ph type="${type}"/></p:nvPr></p:nvSpPr><p:txBody>${paras.map(t => `<a:p><a:r><a:t>${t}</a:t></a:r></a:p>`).join('')}</p:txBody></p:sp>`
    const tc = (t: string): string => `<a:tc><a:txBody><a:p><a:r><a:t>${t}</a:t></a:r></a:p></a:txBody></a:tc>`
    const table = `<p:graphicFrame><a:graphic><a:graphicData><a:tbl><a:tr>${tc('甲')}${tc('乙')}</a:tr><a:tr>${tc('1')}${tc('2')}</a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame>`
    const slide = (shapes: string): string => `<p:sld ${A}><p:cSld><p:spTree>${shapes}</p:spTree></p:cSld></p:sld>`
    const html = await rendered({
      'ppt/presentation.xml': `<p:presentation ${A}><p:sldIdLst><p:sldId r:id="rId1"/><p:sldId r:id="rId2"/></p:sldIdLst></p:presentation>`,
      'ppt/_rels/presentation.xml.rels':
        '<Relationships><Relationship Id="rId1" Target="slides/slide1.xml"/><Relationship Id="rId2" Target="slides/slide2.xml"/></Relationships>',
      'ppt/slides/slide1.xml': slide(sp('ctrTitle', '年度总结') + sp('subTitle', '2026 年', '张三')),
      'ppt/slides/slide2.xml': slide(
        sp('body', '要点一', '要点二') + sp('ftr', '结论文字') + sp('body', '要点三') + table,
      ),
    })
    expect(html).toMatch(/<p[^>]*>2026 年<\/p>\s*<p[^>]*>张三<\/p>/)
    expect(html).toMatch(/<li[^>]*>要点一<\/li>\s*<li[^>]*>要点二<\/li>/)
    expect(html).toMatch(/<p[^>]*>结论文字<\/p>/)
    expect(html).toMatch(/<li[^>]*>要点三<\/li>/)
    expect(html).toMatch(/<table[\s\S]*甲[\s\S]*乙[\s\S]*1[\s\S]*2[\s\S]*<\/table>/)
  })
})
