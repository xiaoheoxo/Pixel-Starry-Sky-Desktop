#!/usr/bin/env node
// 生成 packages/protocol/src/models/pi-image-models.ts：Pi 内置模型表里官方厂商的模型能不能收图片。
// 用法：node scripts/update-pi-image-models.mjs <pi-ai/dist/providers/data 目录>
import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const VENDORS = ['anthropic', 'openai', 'openai-codex', 'deepseek', 'xai', 'google', 'zai', 'moonshotai', 'mistral']

/** { 模型 id: 能不能收图片 }；同一个 id 在几个厂商、几种协议下出现时，有一个能收就算能 */
function piImageModels(dir) {
  const files = new Set(readdirSync(dir))
  const table = {}
  for (const vendor of VENDORS) {
    if (!files.has(vendor + '.json')) continue
    const data = JSON.parse(readFileSync(join(dir, vendor + '.json'), 'utf8'))
    for (const byApi of Object.values(data))
      for (const model of Object.values(byApi)) {
        if (!model || typeof model.id !== 'string') continue
        const image = Array.isArray(model.input) && model.input.includes('image')
        table[model.id] = (table[model.id] ?? false) || image
      }
  }
  return table
}

const root = fileURLToPath(new URL('..', import.meta.url))
const out = join(root, 'packages', 'protocol', 'src', 'models', 'pi-image-models.ts')
if (!process.argv[2]) throw new Error('请指定 pi-ai/dist/providers/data 目录')
const table = piImageModels(process.argv[2])
if (!Object.keys(table).length) throw new Error('指定目录中没有可用的模型数据')
const body = Object.keys(table)
  .sort()
  .map(id => `  ${JSON.stringify(id)}: ${table[id]},`)
  .join('\n')
writeFileSync(
  out,
  `// 自动生成，不要手改：node scripts/update-pi-image-models.mjs（来源：Pi 内置模型表）
/** Pi 内置表里官方厂商的模型 id → 能不能收图片 */
export const PI_IMAGE_MODELS: Readonly<Record<string, boolean>> = {
${body}
}
`,
)
execFileSync(process.execPath, [join(root, 'node_modules', 'prettier', 'bin', 'prettier.cjs'), '--write', out], {
  stdio: 'ignore',
})
console.log(`已写入 ${out}：${Object.keys(table).length} 个模型`)
