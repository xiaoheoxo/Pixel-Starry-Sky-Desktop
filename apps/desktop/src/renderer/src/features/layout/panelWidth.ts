import type { WorkbenchFrame } from '../appearance/workbenchFrame'

export const PANEL_MIN_WIDTH = 360
export const PANEL_BUTTON_SIZE = 32
export const PANEL_TAB_GAP = 8
const PANEL_AUTO_MAX = 720
const CONVERSATION_WIDTH = 680

// 独立卡片的标签和顶栏工具共用一行。自定义顶栏加宽时，仍留出 99px 给下拉标签和右侧弧线。
export function panelMinWidth(frame: WorkbenchFrame, toolsInset: number): number {
  if (frame === 'line') return PANEL_MIN_WIDTH
  return Math.max(500, toolsInset + 99 + 2 * PANEL_BUTTON_SIZE + 2 * PANEL_TAB_GAP)
}

// 自动宽度按侧栏首选宽度算，开合侧栏时不变。拖过的面板沿用保存值，只对当前布局应用下限。
export function preferredPanelWidth(
  saved: number | null,
  windowWidth: number,
  sidebarWidth: number,
  min: number,
): number {
  const automatic = Math.min(PANEL_AUTO_MAX, windowWidth - sidebarWidth - CONVERSATION_WIDTH)
  return Math.max(min, saved ?? automatic)
}
