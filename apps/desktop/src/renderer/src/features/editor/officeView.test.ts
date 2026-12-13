import { describe, expect, it } from 'vitest'
import { strToU8, zipSync } from 'fflate'
import { columnIndex, columnLetter } from '@/features/session/attachments/extract/xlsx'
import { openOffice, sheetView, VIEW_ROW_LIMIT } from './officeView'

const S = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"'
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
const zip = (files: Record<string, string>): Uint8Array =>
  zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])))
const workbook = (sheets: Record<string, string>, states: Record<string, string> = {}): Uint8Array => {
  const names = Object.keys(sheets)
  const state = (n: string): string => (states[n] ? ` state="${states[n]}"` : '')
  return zip({
    'xl/workbook.xml': `<workbook ${S} xmlns:r="r"><sheets>${names.map((n, i) => `<sheet name="${n}"${state(n)} sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships>${names.map((_, i) => `<Relationship Id="rId${i + 1}" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}</Relationships>`,
    'xl/sharedStrings.xml': `<sst ${S}><si><t>名称</t></si></sst>`,
    ...Object.fromEntries(
      names.map((n, i) => [
        `xl/worksheets/sheet${i + 1}.xml`,
        `<worksheet ${S}><sheetData>${sheets[n]}</sheetData></worksheet>`,
      ]),
    ),
  })
}

describe('查看器里的 Excel', () => {
  it('格子按真实行号列号放（中间的空行空列留着），末尾空的不要；工作表按顺序', async () => {
    const view = await openOffice(
      workbook({
        一月: '<row r="1"><c r="A1" t="s"><v>0</v></c></row><row r="3"><c r="C3"><v>7</v></c><c r="E3" s="1"/></row>',
        空的: '',
      }),
    )
    expect(view.kind).toBe('xlsx')
    if (view.kind !== 'xlsx') return
    expect(view.sheets.map(s => s.name)).toEqual(['一月', '空的'])
    const [first, empty] = view.sheets
    // E3 只有样式没有值：不算列
    expect(first).toMatchObject({ width: 3, totalRows: 3, totalColumns: 3 })
    expect(first.rows).toHaveLength(3)
    expect(first.rows[0][0]).toBe('名称')
    expect(first.rows[1]).toEqual([])
    expect(first.rows[2][2]).toBe('7')
    expect(empty).toMatchObject({ rows: [], width: 0, totalRows: 0 })
  })
  it('每表最多 1000 行（附件那边的 200 行不变）、列也有上限，写明一共多少', () => {
    const cells = Array.from({ length: 1500 }, (_, r) => [String(r)])
    const view = sheetView('大表', cells)
    expect(view.rows).toHaveLength(VIEW_ROW_LIMIT)
    expect(view.totalRows).toBe(1500)
    expect(view.rows[999][0]).toBe('999')
    const wide = sheetView('宽表', [Array.from({ length: 30 }, (_, c) => `c${c}`)], 5, 10)
    expect(wide).toMatchObject({ width: 10, totalColumns: 30, totalRows: 1 })
    expect(wide.rows[0]).toHaveLength(10)
    // 只写了很靠后的一行：不逐行走，也照样算出行号
    const sparse: string[][] = []
    sparse[49_999] = ['x']
    expect(sheetView('稀疏', sparse, 3)).toMatchObject({ totalRows: 50_000, rows: [[], [], []] })
  })
  it('网格宽度只看显示出来的行：没显示的行里远处一个格子不撑宽每一行', () => {
    const cells: string[][] = Array.from({ length: 20 }, (_, r) => [String(r), 'x'])
    cells[15][150] = '备注'
    expect(sheetView('表', cells, 10)).toMatchObject({ width: 2, totalColumns: 151, totalRows: 20 })
    expect(sheetView('表', cells, 10).rows.every(row => row.length <= 2)).toBe(true)
  })
  it('隐藏的表不列，从第一个看得见的表开始；全都隐藏时照常列出', async () => {
    const sheets = { _lists: '<row r="1"><c r="A1"><v>1</v></c></row>', 表一: '', 备用: '' }
    const view = await openOffice(workbook(sheets, { _lists: 'veryHidden', 备用: 'hidden' }))
    expect(view.kind === 'xlsx' && view.sheets.map(s => s.name)).toEqual(['表一'])
    const all = await openOffice(workbook({ 甲: '' }, { 甲: 'hidden' }))
    expect(all.kind === 'xlsx' && all.sheets.map(s => s.name)).toEqual(['甲'])
  })
  it('列字母和列下标互相换', () => {
    for (const [i, letter] of [
      [0, 'A'],
      [25, 'Z'],
      [26, 'AA'],
      [27, 'AB'],
      [701, 'ZZ'],
      [702, 'AAA'],
    ] as const) {
      expect(columnLetter(i)).toBe(letter)
      expect(columnIndex(`${letter}1`)).toBe(i)
    }
  })
})

describe('查看器里的 Word / PPT', () => {
  it('Word 转成 Markdown；PPT 每页一节；按包里的内容认，不是 Office 的报错', async () => {
    const docx = await openOffice(
      zip({
        'word/document.xml': `<w:document ${W}><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>目标</w:t></w:r></w:p><w:p><w:r><w:t>上线</w:t></w:r></w:p></w:body></w:document>`,
      }),
    )
    expect(docx).toEqual({ kind: 'docx', markdown: '# 目标\n\n上线' })
    const A = 'xmlns:a="a" xmlns:p="p" xmlns:r="r"'
    const pptx = await openOffice(
      zip({
        'ppt/presentation.xml': `<p:presentation ${A}><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>`,
        'ppt/_rels/presentation.xml.rels':
          '<Relationships><Relationship Id="rId1" Target="slides/slide1.xml"/></Relationships>',
        'ppt/slides/slide1.xml': `<p:sld ${A}><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>开场</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
      }),
    )
    expect(pptx).toEqual({ kind: 'pptx', markdown: '## 第 1 页：开场' })
    await expect(openOffice(zip({ 'a.txt': 'x' }))).rejects.toThrow()
    await expect(openOffice(new Uint8Array([0x50, 0x4b, 3, 4, 1, 2, 3]))).rejects.toThrow()
  })
})
