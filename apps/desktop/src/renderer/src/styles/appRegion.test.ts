import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// 收起的侧栏、右栏内容还挂着，只是被裁到宽 0：窗口拖动区域不管裁切，里面的 drag（两块独立时的右栏标签行）
// 排在顶栏按钮后面，会盖住右上角的本机 / 云端、面板开关、「⋯」，系统当成拖窗口、点不动（1.0.0）。
// 写 none 会被 Chromium 算成 no-drag（顶栏那段空白拖不动窗口），要写 initial
const css = readFileSync(fileURLToPath(new URL('./globals.css', import.meta.url)), 'utf8').replace(
  /\/\*[\s\S]*?\*\//g,
  '',
)

describe('窗口拖动区域', () => {
  it('收起的 collapsible-slot 整块不参与拖动区域', () => {
    const rule = /\.collapsible-slot\[inert\],\s*\.collapsible-slot\[inert\] \*\s*\{([^}]*)\}/.exec(css)
    expect(rule?.[1]).toMatch(/-webkit-app-region:\s*initial\s*!important/)
  })

  // 顶栏工具固定在右上角后叠在开着的右栏标签行上，那一行设 drag 就把面板开关盖成拖窗口（1.0.4-beta）；空白处靠顶栏拖
  it('右栏标签行自己不设 drag', () => {
    const rules = [...css.matchAll(/([^{}]*\[data-panel-tabs\][^{}]*)\{([^}]*)\}/g)]
    expect(rules.length).toBeGreaterThan(0)
    expect(rules.filter(([, , body]) => /-webkit-app-region:\s*drag/.test(body)).map(([, sel]) => sel.trim())).toEqual(
      [],
    )
  })
})
