// 顶栏里的对话标签（docs/ui/titlebar-tabs.md）：最上面一排窗格的标签条画在顶栏上，正对着自己的窗格。
// 顶栏按窗格位置给每个窗格留一个插槽（SessionHeader），PaneView 用 portal 把标签条放进去：
// 标签的拖动、焦点、右键菜单还在窗格自己的组件树里，换不换位置都不用改
import { useLayoutEffect, useState, useSyncExternalStore, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import { isMac } from '@/features/layout/keybindings'
import type { Rect } from './tree'

const slots = new Map<string, HTMLElement>()
const listeners = new Set<() => void>()
let version = 0
const emit = (): void => {
  version++
  for (const fn of listeners) fn()
}
const subscribe = (fn: () => void): (() => void) => {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/** 顶栏挂上某个窗格的插槽 */
export function setHeaderSlot(leafId: string, el: HTMLElement): void {
  if (slots.get(leafId) === el) return
  slots.set(leafId, el)
  emit()
}

/** 摘掉插槽：只摘自己挂的那个（同一次提交里新的可能已经挂上了） */
export function clearHeaderSlot(leafId: string, el: HTMLElement): void {
  if (slots.get(leafId) !== el) return
  slots.delete(leafId)
  emit()
}

/** 这个窗格在顶栏上的插槽；没有（不在最上面一排、不在会话页、代码模式）时是 null，标签条照旧画在窗格里 */
export function useHeaderSlot(leafId: string): HTMLElement | null {
  useSyncExternalStore(subscribe, () => version)
  return slots.get(leafId) ?? null
}

// 本机 / 云端、面板开关（顶栏右边那排工具）固定在顶栏最右、窗口按钮左边，面板开不开都不挪
// （docs/ui/panel-close-open-with.md §6 A）；最右上那个窗格的「⋯」放到它们后面，四个一组
let toolsPane: string | null = null
let moreHost: HTMLElement | null = null

/** 顶栏定下哪个窗格放工具（最右上那个）；没有窗格区时是 null */
export function setToolsPane(leafId: string | null): void {
  if (toolsPane === leafId) return
  toolsPane = leafId
  emit()
}

export function useToolsPane(): string | null {
  useSyncExternalStore(subscribe, () => version)
  return toolsPane
}

/** 顶栏工具后面放「⋯」的位置：顶栏挂上 / 摘掉（只摘自己挂的那个） */
export function setMoreHost(el: HTMLElement): void {
  if (moreHost === el) return
  moreHost = el
  emit()
}

export function clearMoreHost(el: HTMLElement): void {
  if (moreHost !== el) return
  moreHost = null
  emit()
}

export function useMoreHost(): HTMLElement | null {
  useSyncExternalStore(subscribe, () => version)
  return moreHost
}

/** 窗格在最上面一排（顶边贴着窗格区顶边）：它的标签条放到顶栏。放大的窗格占满整个窗格区，也算 */
export const inTopRow = (r: Rect): boolean => r.y < 1e-6

/** 顶栏量到的位置：窗格区左右边、顶栏右边工具的左边（相对顶栏左边，像素）；量不到时是 null */
export interface HeaderBox {
  areaLeft: number
  areaRight: number
  /** 顶栏右边那排工具（本机 / 云端、面板开关）的左边：最右的那组标签不能伸到它下面 */
  toolsLeft: number
  /** 从顶栏右边到第一颗工具按钮，面板标签需要让出这段宽度。 */
  toolsInset: number
}

const AREA = '.pane-area'
const TOOLS = '[data-header-right]'
/** 侧栏收起时要让开的展开按钮（Mac 还有红绿灯），对话标签和放大的右栏标签共用。 */
export const TOGGLE_RIGHT = isMac ? 116 : 44

function measure(header: HTMLElement): HeaderBox | null {
  const h = header.getBoundingClientRect()
  const area = document.querySelector<HTMLElement>(AREA)?.getBoundingClientRect()
  // 独立布局放大面板时保留宽度为零的对话插槽，让「更多」继续挂在右侧，避免还原按钮另起一行。
  if (!area || (area.width < 1 && document.documentElement.dataset.workbenchFrame !== 'block')) return null
  const tools = header.querySelector<HTMLElement>(TOOLS)?.getBoundingClientRect()
  return {
    areaLeft: Math.round(area.left - h.left),
    areaRight: Math.round(area.right - h.left),
    toolsLeft: tools ? Math.round(tools.left - h.left) : Math.round(h.width),
    toolsInset: tools ? Math.ceil(h.right - tools.left) : 0,
  }
}

const same = (a: HeaderBox | null, b: HeaderBox | null): boolean =>
  a === b ||
  (!!a &&
    !!b &&
    a.areaLeft === b.areaLeft &&
    a.areaRight === b.areaRight &&
    a.toolsLeft === b.toolsLeft &&
    a.toolsInset === b.toolsInset)

/** 上次量到的位置：切模式重挂顶栏时先用它，第一帧就是标签在顶栏的样子（docs/ui/mode-switch-perf.md） */
let lastBox: HeaderBox | null = null

// 面板只关心工具占了多宽，拖动分隔条不改变这个值。
export function useHeaderToolsInset(): number {
  return useSyncExternalStore(subscribe, () => lastBox?.toolsInset ?? 0)
}

/**
 * 量窗格区、右侧面板相对顶栏的位置。窗格区和面板在顶栏外面（App 里排在顶栏下面，和顶栏同时挂上），
 * 侧栏、面板开合和拖宽都会变：观察它们和顶栏的大小，变了之后再逐帧跟一小段（开合动画期间位置一直在变）
 */
export function useHeaderBox(header: RefObject<HTMLElement | null>, enabled: boolean): HeaderBox | null {
  const [box, setBox] = useState<HeaderBox | null>(() => (enabled ? lastBox : null))
  useLayoutEffect(() => {
    const el = header.current
    if (!enabled || !el) {
      setBox(null)
      return
    }
    let frame = 0,
      until = 0,
      first = true
    const update = (): void => {
      const next = measure(el)
      const previousInset = lastBox?.toolsInset
      lastBox = next
      if (next?.toolsInset !== previousInset) emit()
      setBox(prev => (same(prev, next) ? prev : next))
    }
    const loop = (): void => {
      update()
      frame = performance.now() < until ? requestAnimationFrame(loop) : 0
    }
    const follow = (): void => {
      until = performance.now() + 400
      if (!frame) frame = requestAnimationFrame(loop)
    }
    // 没有记住的位置才在这里同步量：刚挂上的整页会被迫当场算一遍样式和布局。
    // 有的话等 ResizeObserver 开始观察时的第一次回调（布局已经算好）再核对一次，不再逐帧跟
    if (!lastBox) update()
    else setBox(prev => prev ?? lastBox)
    // 只看大小：侧栏、面板开合和拖宽都会让窗格区变宽变窄（位置跟着变），不用监听整页的结构和过渡
    const observer = new ResizeObserver(() => {
      if (!first) return follow()
      first = false
      // 记住的位置不对（在代码模式里改过窗口大小、侧栏）：画出来之前改过来
      flushSync(update)
    })
    for (const target of [el, el.querySelector(TOOLS), document.querySelector(AREA)])
      if (target) observer.observe(target)
    window.addEventListener('resize', follow)
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
      window.removeEventListener('resize', follow)
    }
  }, [header, enabled])
  return box
}
