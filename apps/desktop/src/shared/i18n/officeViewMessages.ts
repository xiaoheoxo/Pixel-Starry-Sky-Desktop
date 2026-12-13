// 文件查看器里看 Word / Excel / PowerPoint（docs/ui/feature-gaps-batch2.md §2；features/editor/OfficePreview.tsx、
// main/core/workspace-files.ts 的 isOffice）。legacy / locked 是主进程原文，中文要和那边一字不差
export const officeViewMessages = {
  'officeView.loading': { zh: '正在打开…', en: 'Opening…' },
  'officeView.failed': {
    zh: '这个文件打不开，可能已损坏。用「打开方式」换个程序试试',
    en: "This file can't be opened. It may be damaged. Try another app via Open with.",
  },
  'officeView.textOnly': {
    zh: '只显示文字和表格',
    en: 'Showing text and tables only',
  },
  'officeView.sheets': { zh: '工作表', en: 'Sheets' },
  'officeView.rowLimit': {
    zh: '共 {total} 行，只显示前 {limit} 行',
    en: '{total} rows in total; showing the first {limit}',
  },
  'officeView.columnLimit': {
    zh: '共 {total} 列，只显示前 {limit} 列',
    en: '{total} columns in total; showing the first {limit}',
  },
  'officeView.legacy': {
    zh: '旧版 Office 格式（.doc / .xls / .ppt）这里看不了，可以用 Office 另存为 .docx / .xlsx / .pptx',
    en: "Legacy Office formats (.doc / .xls / .ppt) can't be shown here. Save the file as .docx / .xlsx / .pptx in Office",
  },
  'officeView.locked': {
    zh: '这个 Office 文件有打开密码，这里看不了',
    en: "This Office file is password-protected and can't be shown here",
  },
} as const
