// HTML 文件在内置浏览器里预览（main/workspace/browser.ts 的 pageUrl、features/files/htmlPreview.ts）
export const htmlPreviewMessages = {
  'htmlPreview.open': { zh: '在浏览器里预览', en: 'Preview in browser' },
  'htmlPreview.outside': {
    zh: '只能预览当前工作区里的 HTML 文件',
    en: 'Only HTML files in the current workspace can be previewed',
  },
} as const
