import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// `:root:has(...)` 这类挂在整页上的 `:has()` 让页面里任何改动都整页作废样式：
// 终端每量一次字宽从 0.2 ms 变成 10 ms，切模式卡几秒（docs/ui/mode-switch-perf.md）。
// 要按页面里某处的状态改别处的样式，在根元素上设属性。
const src = fileURLToPath(new URL('..', import.meta.url))

const cssFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : cssFiles(path)
    return entry.name.endsWith('.css') ? [path] : []
  })

describe('样式选择器', () => {
  it('不在根元素、html、body 上用 :has()', () => {
    const files = cssFiles(src)
    expect(files.length).toBeGreaterThan(3)
    const bad: string[] = []
    for (const file of files) {
      const text = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
      for (const match of text.matchAll(
        /(?:^|[\s,{}>+~(])(?::root|html|body)(?:\[[^\]]*\]|:[\w-]+(?:\([^)]*\))?)*:has\(/g,
      ))
        bad.push(`${relative(src, file)}: ${match[0].trim()}`)
    }
    expect(bad).toEqual([])
  })
})
