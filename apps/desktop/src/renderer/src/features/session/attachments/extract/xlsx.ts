// Excel（.xlsx）→ 文字（docs/ui/composer-file-attachments.md §7）：每个工作表一节，按 CSV 写；公式带算好的值，
// 日期格式的数字转成日期；整行整列空的去掉；每个表最多带 200 行，写明一共多少行。
// 文件查看器（editor/officeView.ts）用 xlsxSheets 拿按真实位置放的格子，自己按 1000 行截
import { tr } from '@/i18n/core'
import { child, elements, first, parseXml, textOf, type XmlNode } from './xml'
import { joinPath, type ZipEntries } from './zip'

export const SHEET_ROW_LIMIT = 200
export const XLSX_PARTS = (name: string): boolean =>
  name === 'xl/workbook.xml' ||
  name === 'xl/_rels/workbook.xml.rels' ||
  name === 'xl/sharedStrings.xml' ||
  name === 'xl/styles.xml' ||
  /^xl\/worksheets\/[^/]+\.xml$/.test(name)

/** 列字母 → 下标：A → 0、AA → 26 */
export function columnIndex(ref: string): number {
  const letters = /^[A-Z]+/i.exec(ref)?.[0].toUpperCase() ?? 'A'
  let n = 0
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64)
  return n - 1
}

/** 下标 → 列字母：0 → A、27 → AB（columnIndex 反过来） */
export function columnLetter(index: number): string {
  let out = ''
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) out = String.fromCharCode(65 + ((n - 1) % 26)) + out
  return out
}

/** 最长的一行有几格：行数可能有十几万，不能 Math.max(...) 展开成参数 */
export function widest(rows: readonly { length: number }[]): number {
  let width = 0
  for (const r of rows) if (r.length > width) width = r.length
  return width
}

/** Excel 日期序号 → 2024-03-01（带时间时加上 hh:mm）；超出日期范围的（设成日期格式的长编号）原样写 */
export function excelDate(serial: number): string {
  const date = new Date(Math.round((serial - 25569) * 86400 * 1000))
  if (Number.isNaN(date.getTime())) return String(serial)
  const iso = date.toISOString()
  return serial % 1 ? `${iso.slice(0, 10)} ${iso.slice(11, 16)}` : iso.slice(0, 10)
}

const BUILTIN_DATES = new Set([14, 15, 16, 17, 22])
const BUILTIN_TIMES = new Set([18, 19, 20, 21, 45, 46, 47])
type Kind = 'date' | 'time' | null

/** 单元格样式是不是日期 / 时间：内置格式，或自定义格式里有年月日（只有时分秒的算时间；去掉引号里的字和颜色） */
function dateStyles(styles: XmlNode | null): Kind[] {
  const custom = new Map<number, string>()
  for (const f of elements(child(styles ?? undefined, 'numFmts'), 'numFmt'))
    custom.set(Number(f.attrs.numFmtId), f.attrs.formatCode ?? '')
  return elements(child(styles ?? undefined, 'cellXfs'), 'xf').map(xf => {
    const id = Number(xf.attrs.numFmtId ?? 0)
    if (BUILTIN_DATES.has(id)) return 'date'
    if (BUILTIN_TIMES.has(id)) return 'time'
    const code = (custom.get(id) ?? '').replace(/"[^"]*"|\[[^\]]*\]|\\./g, '')
    if (/[yd]/i.test(code)) return 'date'
    return /h/i.test(code) && /[ms]/i.test(code) ? 'time' : null
  })
}

/** 一天里的时间：0.5 → 12:00 */
export function excelTime(serial: number): string {
  const minutes = Math.round((serial % 1) * 1440) % 1440
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`
}

const csvCell = (v: string): string => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)

/** 一个表的格子按真实位置放：rows[行号 - 1][列下标]，没写出来的行、格是空位（查看器按 Excel 的行号列号显示） */
export function sheetCells(sheet: XmlNode, strings: string[], dates: Kind[]): (string[] | undefined)[] {
  const rows: (string[] | undefined)[] = []
  for (const row of elements(child(sheet, 'sheetData'), 'row')) {
    const r = Number(row.attrs.r ?? rows.length + 1) - 1
    const cells: string[] = []
    let next = 0
    for (const c of elements(row, 'c')) {
      const col = c.attrs.r ? columnIndex(c.attrs.r) : next
      next = col + 1
      const v = textOf(first(c, 'v'))
      let value: string
      if (c.attrs.t === 's') value = strings[Number(v)] ?? ''
      else if (c.attrs.t === 'inlineStr') value = textOf(first(c, 'is'))
      else if (c.attrs.t === 'b') value = v === '1' ? 'TRUE' : v === '0' ? 'FALSE' : v
      else if (c.attrs.t === 'str' || c.attrs.t === 'e') value = v
      else if (v !== '' && dates[Number(c.attrs.s ?? 0)] && Number.isFinite(Number(v)))
        value = dates[Number(c.attrs.s ?? 0)] === 'time' ? excelTime(Number(v)) : excelDate(Number(v))
      else value = v
      cells[col] = value
    }
    rows[r] = cells
  }
  return rows
}

/** 去掉整行空的、整列空的 */
export function compactRows(rows: (string[] | undefined)[]): string[][] {
  const filled = rows.filter((r): r is string[] => !!r?.some(v => v?.trim()))
  const width = widest(filled)
  const used = Array.from({ length: width }, (_, i) => filled.some(r => r[i]?.trim()))
  return filled.map(r => used.flatMap((u, i) => (u ? [r[i] ?? ''] : [])))
}

/** 工作簿里的一个表：名字、按真实位置放的格子（sheetCells）、在 Excel 里是不是隐藏的（hidden / veryHidden） */
export interface WorkbookSheet {
  name: string
  cells: (string[] | undefined)[]
  hidden: boolean
}

/** 工作簿里的每个表，按工作簿里的顺序 */
export function xlsxSheets(zip: ZipEntries): WorkbookSheet[] {
  const workbook = zip.text('xl/workbook.xml')
  if (!workbook) throw new Error('broken')
  const rels = new Map<string, string>()
  for (const r of elements(parseXml(zip.text('xl/_rels/workbook.xml.rels') ?? '<Relationships/>'), 'Relationship'))
    rels.set(r.attrs.Id, joinPath('xl', r.attrs.Target ?? ''))
  const shared = zip.text('xl/sharedStrings.xml')
  const strings = shared
    ? elements(parseXml(shared), 'si').map(si =>
        // 富文本：几段 <r><t> 连起来；注音（rPh）不要
        elements(si)
          .filter(n => n.name === 't' || n.name === 'r')
          .map(textOf)
          .join(''),
      )
    : []
  const styles = zip.text('xl/styles.xml')
  const dates = dateStyles(styles ? parseXml(styles) : null)
  const sheets: WorkbookSheet[] = []
  for (const sheet of elements(child(parseXml(workbook), 'sheets'), 'sheet')) {
    const path = rels.get(sheet.attrs.id)
    const xml = path && zip.text(path)
    if (!xml) continue
    sheets.push({
      name: sheet.attrs.name ?? '',
      cells: sheetCells(parseXml(xml), strings, dates),
      hidden: /hidden/i.test(sheet.attrs.state ?? ''),
    })
  }
  return sheets
}

/** 附件的文字：每个表一节 CSV，空行空列去掉，每表最多带 limit 行 */
export function xlsxText(zip: ZipEntries, limit = SHEET_ROW_LIMIT): string {
  return xlsxSheets(zip)
    .map(sheet => sheetSection(sheet.name, compactRows(sheet.cells), limit))
    .join('\n\n')
}

/** 一个表一节：名字、几行几列、CSV；最多带 limit 行，写明一共多少行（OpenDocument 表格也用） */
export function sheetSection(name: string, rows: string[][], limit = SHEET_ROW_LIMIT): string {
  const title = `## ${tr('composer.extract.sheet', { p0: name })}`
  if (!rows.length) return `${title}\n${tr('composer.extract.emptySheet')}`
  const shown = rows.slice(0, limit)
  const note = rows.length > limit ? `\n${tr('composer.extract.sheetLimit', { p0: limit, p1: rows.length })}` : ''
  return (
    `${title}（${tr('composer.extract.sheetSize', { p0: rows.length, p1: rows[0].length })}）\n` +
    shown.map(r => r.map(csvCell).join(',')).join('\n') +
    note
  )
}
