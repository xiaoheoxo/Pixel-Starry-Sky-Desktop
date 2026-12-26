import type { TranslationKey } from '@/i18n/core'
import type { McpConfig } from '@pixelsky/protocol'
/** 添加表单模板，不是已安装或已连接的数据；由用户保存后才生效。 */
export const extensionTemplates: Array<{ name: string; descriptionKey: TranslationKey; mcp: McpConfig; docs: string }> =
  [
    {
      name: 'playwright',
      descriptionKey: 'mcp.playwrightDescription',
      mcp: { type: 'stdio', command: 'npx', args: ['-y', '@playwright/mcp@0.0.83'] },
      docs: 'https://github.com/microsoft/playwright-mcp',
    },
    {
      name: 'context7',
      descriptionKey: 'mcp.context7Description',
      mcp: { type: 'stdio', command: 'npx', args: ['-y', '@upstash/context7-mcp@4.1.1'] },
      docs: 'https://github.com/upstash/context7',
    },
  ]
