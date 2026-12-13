// 文件查看器里的 Word / Excel / PowerPoint（docs/ui/feature-gaps-batch2.md §2）：解压、按内容认是哪种、转成要显示的东西。
// 解析复用输入框附件的（session/attachments/extract/），Word、PPT 出来是 Markdown，Excel 是按真实行列放的网格
import { DOCX_PARTS, docxText } from '@/features/session/attachments/extract/docx'
import { PPTX_PARTS, pptxText } from '@/features/session/attachments/extract/pptx'
import { XLSX_PARTS, xlsxSheets } from '@/features/session/attachments/extract/xlsx'
import { unzipEntries } from '@/features/session/attachments/extract/zip'

/** 每个表最多显示几行（附件只带 200 行，见 extract/xlsx.ts 的 SHEET_ROW_LIMIT） */
export const VIEW_ROW_LIMIT = 1000
/** 每个表最多显示几列：远处一个孤零零的格子（XFD 列）不至于画出上千万个格子 */
export const VIEW_COLUMN_LIMIT = 200

export interface SheetView {
  name: string
  /** 要显示的行：下标是 Excel 行号 - 1；格子按列下标放，没写出来的是空位 */
  rows: (readonly (string | undefined)[])[]
  /** 要显示几列：只按显示出来的行算 */
  width: number
  /** 最后一个有值的行号、列数（超过上限时写出来） */
  totalRows: number
  totalColumns: number
}

export type OfficeView = { kind: 'docx' | 'pptx'; markdown: string } | { kind: 'xlsx'; sheets: SheetView[] }

const filled = (value: string | undefined): boolean => !!value?.trim()

/** 一个表 → 网格：按真实行号、列号放（和 Excel 里位置一样，不像附件那样去掉中间的空行空列），末尾的空行空列不要，再按上限截 */
export function sheetView(
  name: string,
  cells: readonly (readonly (string | undefined)[] | undefined)[],
  rowLimit = VIEW_ROW_LIMIT,
  columnLimit = VIEW_COLUMN_LIMIT,
): SheetView {
  let totalRows = 0,
    totalColumns = 0,
    shownColumns = 0
  // forEach 跳过稀疏数组的空位：只写了第 10 万行的表不用逐行走
  cells.forEach((row, r) => {
    if (!row) return
    for (let c = row.length - 1; c >= 0; c--)
      if (filled(row[c])) {
        totalRows = r + 1
        totalColumns = Math.max(totalColumns, c + 1)
        // 网格多宽只看显示出来的行：没显示的行里远处一个格子不把每行都撑出一排空格
        if (r < rowLimit) shownColumns = Math.max(shownColumns, c + 1)
        break
      }
  })
  const width = Math.min(shownColumns, columnLimit)
  const rows = Array.from({ length: Math.min(totalRows, rowLimit) }, (_, r) => (cells[r] ?? []).slice(0, width))
  return { name, rows, width, totalRows, totalColumns }
}

/** 解压、认格式（按包里有什么，不按扩展名）；不是 Word / Excel / PPT 或者坏了就抛错 */
export async function openOffice(bytes: Uint8Array): Promise<OfficeView> {
  const zip = await unzipEntries(bytes, name => DOCX_PARTS.includes(name) || XLSX_PARTS(name) || PPTX_PARTS(name))
  if (zip.has('word/document.xml')) return { kind: 'docx', markdown: docxText(zip, true) }
  if (zip.has('xl/workbook.xml')) {
    // 隐藏的表（下拉选项、辅助计算）不列，和 Excel 里看到的一样，从第一个看得见的表开始
    const sheets = xlsxSheets(zip)
    const visible = sheets.filter(sheet => !sheet.hidden)
    return {
      kind: 'xlsx',
      sheets: (visible.length ? visible : sheets).map(sheet => sheetView(sheet.name, sheet.cells)),
    }
  }
  if (zip.has('ppt/presentation.xml')) return { kind: 'pptx', markdown: pptxText(zip, true) }
  throw new Error('not an office document')
}
