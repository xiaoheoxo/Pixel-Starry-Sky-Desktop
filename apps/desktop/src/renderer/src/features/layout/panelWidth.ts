import type { WorkbenchFrame } from '../appearance/workbenchFrame'

export const PANEL_MIN_WIDTH = 360
export const PANEL_BUTTON_SIZE = 32
export const PANEL_TAB_GAP = 8
export const PANEL_MENU_SIZE = 28
const PICKER_WIDTH = 99 // 名称、下拉箭头和右侧弧线
export const PANEL_BUTTONS_WIDTH = 2 * PANEL_BUTTON_SIZE + PANEL_TAB_GAP
const PANEL_AUTO_MAX = 720
const CONVERSATION_WIDTH = 680

// 默认同时放下标签、添加和放大。手动拖窄时，固定工具旁只需要留出一个菜单入口。
export function panelWidthLimits(frame: WorkbenchFrame, toolsInset: number) {
  if (frame === 'line') return { min: PANEL_MIN_WIDTH, autoMin: PANEL_MIN_WIDTH }
  const reserved = toolsInset + PANEL_TAB_GAP
  return {
    min: Math.max(PANEL_MIN_WIDTH, reserved + PANEL_MENU_SIZE),
    autoMin: Math.max(500, reserved + PICKER_WIDTH + PANEL_BUTTONS_WIDTH),
  }
}

export type NarrowPanelTabs = 'picker-add' | 'picker-only' | 'menu'

// 只按工具以外的整段空间判断，避免按钮收进菜单后量到的空位又让按钮展开。
export function narrowPanelTabs(room: number, hasTab: boolean): NarrowPanelTabs | null {
  if (room >= PANEL_BUTTONS_WIDTH + (hasTab ? PICKER_WIDTH : PANEL_TAB_GAP)) return null
  if (!hasTab || room < PICKER_WIDTH) return 'menu'
  return room >= PICKER_WIDTH + PANEL_BUTTON_SIZE ? 'picker-add' : 'picker-only'
}

// 自动宽度按侧栏首选宽度算，开合侧栏时不变。拖过的面板沿用保存值，只对当前布局应用下限。
export function preferredPanelWidth(
  saved: number | null,
  windowWidth: number,
  sidebarWidth: number,
  { min, autoMin }: ReturnType<typeof panelWidthLimits>,
): number {
  const automatic = Math.min(PANEL_AUTO_MAX, windowWidth - sidebarWidth - CONVERSATION_WIDTH)
  return saved === null ? Math.max(autoMin, automatic) : Math.max(min, saved)
}
