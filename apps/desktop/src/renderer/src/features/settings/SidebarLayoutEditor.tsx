import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import {
  ArrowDown,
  ArrowLeft,
  ArrowLeftRight,
  ArrowRight,
  ArrowUp,
  ChartNoAxesColumn,
  Check,
  Ellipsis,
  History,
  MessagesSquare,
  Monitor,
  Network,
  PanelRight,
  RotateCcw,
  UserRound,
  type LucideIcon,
} from 'lucide-react'
import { Button, IconButton, Popover, PopoverItem, cn } from '@/ui'
import { useSubagentButtonShown } from '@/features/session/subagentButtonPrefs'
import {
  COMPOSER_TOOLS,
  moveComposerTool,
  resetComposerTools,
  useComposerTools,
  type ComposerTool,
} from '@/features/session/composerTools'
import { VIEW_MODE_META } from '@/features/session/ViewModeButton'
import { useStoredViewMode } from '@/features/session/viewMode'
import { useI18n } from '@/i18n/I18nProvider'
import { tr } from '@/i18n/core'
import {
  DEFAULT_SIDEBAR_LAYOUT,
  canPlace,
  hiddenOnConversationHeader,
  isRowFull,
  moveSidebarActionInLayout,
  resetSidebarIcons,
  resetSidebarLayout,
  rowLimit,
  setSidebarIcon,
  setSidebarLayout,
  swapSidebarActions,
  useSidebarPrefs,
  type LayoutAction,
  type SidebarLayout,
  type SidebarPlacement,
} from '@/features/appearance/sidebar'
import {
  DEFAULT_SIDEBAR_ICONS,
  SIDEBAR_ACTIONS,
  SIDEBAR_ICON_OPTIONS,
  getLayoutIcon,
  getSidebarIcon,
  isFooterAction,
  type SidebarAction,
} from '@/features/appearance/sidebarIcons'

/** 顶栏那一排：图标和面板开关放进轨道（同对话页顶栏的 SEGMENT_TRACK）；别的排原样 */
function HeaderTrack({ on, children }: { on: boolean; children: ReactNode }) {
  if (!on) return <>{children}</>
  return (
    <span
      data-layout-track
      className="inline-flex min-w-0 shrink items-center gap-0.5 rounded-lg border border-line p-[3px]"
    >
      {children}
    </span>
  )
}

/** 侧栏顶部的入口：位置固定，只能换图标 */
const TOP_ACTIONS = ['newTask', 'search', 'board', 'channels', 'addProject'] as const satisfies readonly SidebarAction[]

/** 能拖的东西：顶栏 / 侧栏的入口，或输入框上方的按钮（加 composer: 前缀，docs/ui/layout-v2.md §20） */
type Item = LayoutAction | `composer:${ComposerTool}`
type Row = SidebarPlacement | 'composer'
const ROWS: readonly Row[] = ['header', 'bottom', 'composer', 'hidden']
const COMPOSER_PREFIX = 'composer:'
const toolOf = (item: Item): ComposerTool | null =>
  item.startsWith(COMPOSER_PREFIX) ? (item.slice(COMPOSER_PREFIX.length) as ComposerTool) : null
const composerItem = (tool: ComposerTool): Item => `composer:${tool}`
/** 输入框上方的按钮只在那一排和「不显示」之间走；入口不进输入框上方 */
const allowed = (item: Item, row: Row): boolean => row === 'hidden' || (toolOf(item) !== null) === (row === 'composer')

/** 落点：index 是去掉被拖的之后在这一排里的位置；swap 是排满时要互换的入口；refuse 是不让放的原因 */
type Drop = { row: Row; index: number; swap?: LayoutAction; refuse?: string }
type Gesture = {
  item: Item
  pointer: number
  x: number
  y: number
  active: boolean
  original: SidebarLayout
  drop: Drop | null
}
const SLOT = 'slot' as const

/** 图标滑到位后的位置：去掉正在进行的位移，免得落点跟着动画来回跳 */
function settledRect(el: HTMLElement): {
  left: number
  top: number
  right: number
  bottom: number
  width: number
  height: number
} {
  const r = el.getBoundingClientRect()
  const transform = getComputedStyle(el).transform
  if (!transform || transform === 'none') return r
  const m = new DOMMatrixReadOnly(transform)
  return {
    left: r.left - m.m41,
    right: r.right - m.m41,
    top: r.top - m.m42,
    bottom: r.bottom - m.m42,
    width: r.width,
    height: r.height,
  }
}

const neighbour = (row: Row, step: -1 | 1, item: Item): Row | undefined => {
  for (let i = ROWS.indexOf(row) + step; i >= 0 && i < ROWS.length; i += step)
    if (allowed(item, ROWS[i])) return ROWS[i]
  return undefined
}

/** 入口放不下时的提示：设置不能隐藏，其余是这一排满了 */
function refusal(row: SidebarPlacement, action: LayoutAction): string {
  return row === 'hidden' && action === 'settings'
    ? tr('sidebar.layout.settingsRequired')
    : tr('sidebar.layout.full', { row: tr(`sidebar.layout.${row}`), n: rowLimit(row) })
}

/** 顶栏 / 侧栏底部 / 输入框上方 / 不显示四排的布局编辑；只在松开有效落点时提交，预览按钮不会执行真实动作。
 *  拖动时别的图标滑开让位；那一排满了时落在图标上就互换。能换样式的图标（侧栏顶部一排和设置、插件、用量）右键换图标；
 *  键盘用菜单键或 Shift+F10。 */
export function SidebarLayoutEditor() {
  useI18n()
  const prefs = useSidebarPrefs()
  const composer = useComposerTools()
  const subagentShown = useSubagentButtonShown()
  const viewMode = useStoredViewMode()
  const root = useRef<HTMLDivElement>(null)
  const gesture = useRef<Gesture | null>(null)
  const suppressClick = useRef(false)
  const [selected, setSelected] = useState<Item>('settings')
  const [drag, setDrag] = useState<{ item: Item; x: number; y: number; drop: Drop | null } | null>(null)
  const [announcement, setAnnouncement] = useState('')
  const [iconMenu, setIconMenu] = useState<SidebarAction | null>(null)
  const menuAnchor = useRef<HTMLElement | null>(null)
  const iconsDefault = SIDEBAR_ACTIONS.every(a => prefs.icons[a] === DEFAULT_SIDEBAR_ICONS[a])
  // Esc 只关菜单，不连设置一起关（和 FontPicker 一样在捕获阶段拦）
  useEffect(() => {
    if (!iconMenu) return
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing) return
      e.stopPropagation()
      setIconMenu(null)
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [iconMenu])
  function openIconMenu(event: MouseEvent<HTMLElement>, action: SidebarAction) {
    event.preventDefault()
    menuAnchor.current = event.currentTarget
    setIconMenu(action)
  }

  // 四排现在的样子：「不显示」里先是入口，再是输入框上方藏起来的按钮
  const rows: Record<Row, Item[]> = {
    header: prefs.layout.header,
    bottom: prefs.layout.bottom,
    composer: composer.shown.map(composerItem),
    hidden: [...prefs.layout.hidden, ...composer.hidden.map(composerItem)],
  }
  const rowOf = (item: Item): Row => ROWS.find(r => rows[r].includes(item)) ?? 'hidden'
  const label = (item: Item): string => {
    const tool = toolOf(item)
    return tool ? tr(`sidebar.composerTool.${tool}`) : tr(`sidebar.action.${item as LayoutAction}`)
  }
  const TOOL_ICONS: Record<ComposerTool, LucideIcon> = {
    subagent: Network,
    usage: ChartNoAxesColumn,
    checkpoint: History,
    viewMode: VIEW_MODE_META[viewMode].icon,
    side: MessagesSquare,
  }
  const iconOf = (item: Item): LucideIcon => {
    const tool = toolOf(item)
    return tool ? TOOL_ICONS[tool] : getLayoutIcon(item as LayoutAction, prefs.icons)
  }
  /** 能不能放进这一排（键盘、箭头按钮用；拖动另有互换） */
  const fits = (item: Item, row: Row, layout = prefs.layout): boolean =>
    allowed(item, row) && (toolOf(item) !== null || canPlace(layout, row as SidebarPlacement, item as LayoutAction))

  const row = rowOf(selected)
  const index = rows[row].indexOf(selected)
  const prev = neighbour(row, -1, selected),
    next = neighbour(row, 1, selected)
  // 左右只在同一种东西之间走；输入框上方的按钮在「不显示」里的先后不记，不给左右
  const sideStep = (step: -1 | 1): boolean => {
    const other = rows[row][index + step]
    return (
      !!other && (toolOf(other) === null) === (toolOf(selected) === null) && !(row === 'hidden' && toolOf(selected))
    )
  }
  const canMove = (target: Row | undefined): target is Row => !!target && fits(selected, target)
  const isDefault =
    (['header', 'bottom', 'hidden'] as const).every(r => prefs.layout[r].join() === DEFAULT_SIDEBAR_LAYOUT[r].join()) &&
    composer.shown.join() === COMPOSER_TOOLS.join()

  function focusItem(item: Item) {
    requestAnimationFrame(() =>
      root.current?.querySelector<HTMLButtonElement>(`[data-layout-action="${item}"]`)?.focus({ preventScroll: true }),
    )
  }

  /** 移到 target 排第 at 个（at 是这一排去掉自己之后的位置，「不显示」里按整排算） */
  function commit(item: Item, target: Row, at: number, layout = prefs.layout) {
    const tool = toolOf(item)
    if (!allowed(item, target)) {
      setAnnouncement(tr(tool ? 'sidebar.layout.composerOnly' : 'sidebar.layout.sidebarOnly', { action: label(item) }))
      return
    }
    let position: number
    if (tool) {
      moveComposerTool(tool, target === 'composer' ? 'shown' : 'hidden', at, subagentShown)
      const others = rows[target].filter(i => i !== item).length
      position = target === 'composer' ? Math.min(at, others) + 1 : others + 1
    } else {
      const action = item as LayoutAction
      const placement = target as SidebarPlacement
      if (!canPlace(layout, placement, action)) {
        setAnnouncement(refusal(placement, action))
        return
      }
      const moved = moveSidebarActionInLayout(layout, action, placement, at)
      setSidebarLayout(moved)
      position = moved[placement].indexOf(action) + 1
    }
    setSelected(item)
    setAnnouncement(tr('sidebar.layout.moved', { action: label(item), row: tr(`sidebar.layout.${target}`), position }))
    focusItem(item)
  }

  function swap(action: LayoutAction, other: LayoutAction, layout: SidebarLayout) {
    setSidebarLayout(swapSidebarActions(layout, action, other))
    setSelected(action)
    setAnnouncement(tr('sidebar.layout.swapped', { action: label(action), other: label(other) }))
    focusItem(action)
  }

  useEffect(() => {
    const cancel = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || !gesture.current) return
      event.preventDefault()
      event.stopImmediatePropagation()
      suppressClick.current = gesture.current.active
      gesture.current = null
      setDrag(null)
      setAnnouncement(tr('sidebar.layout.cancelled'))
    }
    window.addEventListener('keydown', cancel, true)
    return () => window.removeEventListener('keydown', cancel, true)
  }, [])

  // 推开的动画（FLIP）：图标的排版位置变了才从眼前的位置滑过去；没变的不碰，正在滑的接着滑。
  // 拖动中每次移动鼠标都会重新渲染，比的是排版位置（offsetLeft/Top，不含 transform、不受页面滚动影响）。
  // 系统或设置里关了动画就直接跳
  const lastSpots = useRef(new Map<string, { x: number; y: number }>())
  useLayoutEffect(() => {
    const buttons = root.current?.querySelectorAll<HTMLElement>('[data-layout-action]') ?? []
    const still =
      matchMedia?.('(prefers-reduced-motion: reduce)').matches || document.documentElement.dataset.motion === 'off'
    const spots = new Map<string, { x: number; y: number }>()
    for (const el of buttons) {
      const id = el.dataset.layoutAction!
      const spot = { x: el.offsetLeft, y: el.offsetTop }
      spots.set(id, spot)
      const before = lastSpots.current.get(id)
      if (!before || (before.x === spot.x && before.y === spot.y)) continue
      // 从眼前的位置出发：旧排版位置 + 还没滑完的位移
      const current = getComputedStyle(el).transform
      const m = current && current !== 'none' ? new DOMMatrixReadOnly(current) : null
      const dx = before.x - spot.x + (m?.m41 ?? 0),
        dy = before.y - spot.y + (m?.m42 ?? 0)
      el.style.transition = 'none'
      el.style.transform = ''
      if (still || (Math.abs(dx) < 1 && Math.abs(dy) < 1)) continue
      el.style.transform = `translate(${dx}px, ${dy}px)`
      el.getBoundingClientRect()
      el.style.transition = 'transform 150ms ease'
      el.style.transform = ''
    }
    lastSpots.current = spots
  })

  function targetAt(x: number, y: number, item: Item, layout: SidebarLayout): Drop | null {
    const tool = toolOf(item)
    for (const el of root.current?.querySelectorAll<HTMLElement>('[data-layout-row]') ?? []) {
      const rect = el.getBoundingClientRect()
      if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) continue
      const target = el.dataset.layoutRow as Row
      if (!allowed(item, target))
        return {
          row: target,
          index: 0,
          refuse: tr(tool ? 'sidebar.layout.composerOnly' : 'sidebar.layout.sidebarOnly', { action: label(item) }),
        }
      const elements = [...el.querySelectorAll<HTMLButtonElement>('[data-layout-action]')].filter(
        b => b.dataset.layoutAction !== item,
      )
      if (!tool) {
        const action = item as LayoutAction
        const placement = target as SidebarPlacement
        if (placement === 'hidden' && action === 'settings')
          return { row: target, index: 0, refuse: refusal(placement, action) }
        // 排满了（不是本排调顺序）：落在离鼠标最近的入口上就互换
        if (isRowFull(layout, placement, action)) {
          let best: LayoutAction | undefined,
            dist = Number.POSITIVE_INFINITY
          for (const b of elements) {
            const r = settledRect(b)
            const d = Math.hypot(x - (r.left + r.width / 2), y - (r.top + r.height / 2))
            if (d < dist) {
              dist = d
              best = b.dataset.layoutAction as LayoutAction
            }
          }
          if (!best) return { row: target, index: 0, refuse: refusal(placement, action) }
          const from = rowOf(action)
          const bad = from === 'hidden' && best === 'settings'
          return { row: target, index: 0, swap: best, refuse: bad ? refusal('hidden', best) : undefined }
        }
      }
      const at = elements.findIndex(b => {
        const r = settledRect(b)
        // 顶栏一排可能折行：先比上下，再比左右
        return y < r.top || (y <= r.bottom && x < r.left + r.width / 2)
      })
      let index = at < 0 ? elements.length : at
      // 「不显示」里入口在前、输入框上方的按钮在后：各自只落在自己那一段
      if (target === 'hidden') {
        const actions = layout.hidden.filter(a => a !== item).length
        index = tool ? Math.max(index, actions) : Math.min(index, actions)
      }
      return { row: target, index }
    }
    return null
  }

  function start(event: PointerEvent<HTMLButtonElement>, item: Item) {
    if (event.button !== 0) return
    suppressClick.current = false
    setSelected(item)
    gesture.current = {
      item,
      pointer: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      active: false,
      original: prefs.layout,
      drop: null,
    }
    // 捕获挂在整个编辑器上：拖动中图标会挪位置（让出空位），挂在图标上会丢捕获
    root.current?.setPointerCapture(event.pointerId)
  }

  function move(event: PointerEvent<HTMLDivElement>) {
    const current = gesture.current
    if (!current || current.pointer !== event.pointerId) return
    if (!current.active && Math.hypot(event.clientX - current.x, event.clientY - current.y) < 5) return
    current.active = true
    current.drop = targetAt(event.clientX, event.clientY, current.item, current.original)
    setDrag({ item: current.item, x: event.clientX, y: event.clientY, drop: current.drop })
  }

  function end(event: PointerEvent<HTMLDivElement>, cancel = false) {
    const current = gesture.current
    if (!current || current.pointer !== event.pointerId) return
    gesture.current = null
    suppressClick.current = current.active
    setDrag(null)
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId)
    if (!current.active || cancel) return
    // 用拖动中最后一次的落点：松手那一刻图标都在让位后的位置，重新量会偏
    const target = current.drop
    if (!target) setAnnouncement(tr('sidebar.layout.cancelled'))
    else if (target.refuse) setAnnouncement(target.refuse)
    else if (target.swap) swap(current.item as LayoutAction, target.swap, current.original)
    else commit(current.item, target.row, target.index, current.original)
  }

  function onKey(event: KeyboardEvent<HTMLButtonElement>, item: Item) {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return
    event.preventDefault()
    event.stopPropagation()
    setSelected(item)
    const source = rowOf(item)
    const at = rows[source].indexOf(item)
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      const step = event.key === 'ArrowLeft' ? -1 : 1
      const other = rows[source][at + step]
      if (other && (toolOf(other) === null) === (toolOf(item) === null) && !(source === 'hidden' && toolOf(item)))
        commit(item, source, at + step)
      return
    }
    const target = neighbour(source, event.key === 'ArrowUp' ? -1 : 1, item)
    if (target) commit(item, target, Math.min(at, rows[target].length))
  }

  // 拖动中显示的排列：落点处留一个空位，被拖的在原位收成零宽（不能移出 DOM：指针捕获在它身上）；互换、不让放时不动
  const shownRows: Record<Row, (Item | typeof SLOT)[]> = { ...rows }
  const drop = drag?.drop
  const pushing = !!drag && !!drop && !drop.refuse && !drop.swap
  if (pushing) {
    const list: (Item | typeof SLOT)[] = []
    let k = 0
    for (const it of rows[drop.row]) {
      if (it !== drag.item) {
        if (k === drop.index) list.push(SLOT)
        k++
      }
      list.push(it)
    }
    if (drop.index >= k) list.push(SLOT)
    shownRows[drop.row] = list
  }

  const DragIcon = drag ? iconOf(drag.item) : null
  const rowLabel = (r: Row) => tr(`sidebar.layout.${r}`)
  return (
    <div
      ref={root}
      data-sidebar-layout-editor
      onPointerMove={move}
      onPointerUp={event => end(event)}
      onPointerCancel={event => end(event, true)}
      onLostPointerCapture={event => end(event, true)}
    >
      <div
        className="w-full max-w-96 space-y-1 rounded-lg border border-line bg-subtle p-2"
        role="group"
        aria-label={tr('sidebar.layout.preview')}
      >
        <div>
          <div className="px-1 text-meta text-fg-muted">{tr('sidebar.layout.top')}</div>
          <div className="flex min-h-12 items-center gap-1 px-1">
            {TOP_ACTIONS.map(action => {
              const Icon = getSidebarIcon(action, prefs.icons)
              return (
                <button
                  type="button"
                  key={action}
                  aria-label={tr(`sidebar.action.${action}`)}
                  aria-haspopup="menu"
                  title={tr('sidebar.layout.fixedIcon', { action: tr(`sidebar.action.${action}`) })}
                  onClick={event => openIconMenu(event, action)}
                  onContextMenu={event => openIconMenu(event, action)}
                  className="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-fg-faint hover:bg-hover hover:text-fg-muted"
                >
                  <Icon size={16} strokeWidth={1.5} aria-hidden="true" />
                </button>
              )
            })}
          </div>
        </div>
        {ROWS.map(placement => {
          const over = drop?.row === placement
          const refused = over && !!drop.refuse && !drop.swap
          return (
            <div key={placement}>
              <div className="px-1 text-meta text-fg-muted">{rowLabel(placement)}</div>
              <div
                data-layout-row={placement}
                className={cn(
                  'flex min-h-12 items-center gap-1 rounded-md px-1',
                  over && (refused ? 'bg-hover' : 'bg-accent-soft'),
                )}
                title={refused ? drop.refuse : undefined}
              >
                {placement === 'header' && (
                  <span
                    title={tr('sidebar.layout.machineFixed')}
                    className="inline-flex h-8 shrink-0 items-center gap-1 px-1 text-meta text-fg-faint"
                  >
                    <Monitor size={14} strokeWidth={1.5} />
                    {tr('sidebar.layout.machine')}
                  </span>
                )}
                {placement === 'bottom' && (
                  <span
                    title={tr('sidebar.layout.accountFixed')}
                    className="inline-flex h-8 shrink-0 items-center gap-2 px-2 text-fg-faint"
                  >
                    <UserRound size={16} strokeWidth={1.5} />
                    <span className="h-1.5 w-10 rounded-full bg-current opacity-40" aria-hidden="true" />
                  </span>
                )}
                {/* 顶栏照对话页的样子画（layout-editor-header-mockup.html A）：本机 | 云端 · 轨道里的图标 | 面板开关 · ⋯ */}
                <HeaderTrack on={placement === 'header'}>
                  <div
                    data-layout-items
                    className={cn(
                      'flex min-h-8 min-w-1 flex-wrap items-center gap-1',
                      (placement === 'bottom' || placement === 'composer') && 'ml-auto',
                    )}
                  >
                    {placement === 'hidden' && !rows.hidden.length && (
                      <span className="px-1 text-meta text-fg-faint">{tr('sidebar.layout.hiddenEmpty')}</span>
                    )}
                    {shownRows[placement].map(item => {
                      if (item === SLOT)
                        return (
                          <span
                            key={SLOT}
                            data-layout-slot
                            aria-hidden="true"
                            className="size-8 shrink-0 rounded-md border border-dashed border-accent-line"
                          />
                        )
                      const Icon = iconOf(item)
                      const action = toolOf(item) ? null : (item as LayoutAction)
                      const swapTarget = drop?.swap === item
                      // 顶栏里在对话页不显示的（面板工具、Git、打开方式）：虚线框 + 橙点，悬停说只在别的页出现
                      const elsewhere = placement === 'header' && !!action && hiddenOnConversationHeader(action)
                      return (
                        <button
                          type="button"
                          key={item}
                          data-layout-action={item}
                          aria-label={label(item)}
                          aria-pressed={selected === item}
                          title={
                            swapTarget && !drop.refuse
                              ? tr('sidebar.layout.swapTo', {
                                  other: label(item),
                                  row: rowLabel(rowOf(drag!.item)),
                                })
                              : [
                                  elsewhere ? tr('sidebar.layout.elsewhereIcon', { action: label(item) }) : '',
                                  tr(
                                    action && isFooterAction(action)
                                      ? 'sidebar.layout.dragIcon'
                                      : 'sidebar.layout.drag',
                                    {
                                      action: label(item),
                                    },
                                  ),
                                ]
                                  .filter(Boolean)
                                  .join(' · ')
                          }
                          onContextMenu={
                            action && isFooterAction(action) ? event => openIconMenu(event, action) : undefined
                          }
                          onFocus={() => setSelected(item)}
                          onClick={() => {
                            if (suppressClick.current) {
                              suppressClick.current = false
                              return
                            }
                            setSelected(item)
                          }}
                          onPointerDown={event => start(event, item)}
                          onKeyDown={event => onKey(event, item)}
                          className={cn(
                            'no-drag relative inline-flex size-8 shrink-0 touch-none items-center justify-center rounded-md border hover:bg-hover',
                            // 边框颜色只给一个：样式表里 border-transparent 排在别的边框色后面，叠着写就看不见
                            swapTarget
                              ? drop.refuse
                                ? 'border-dashed border-danger text-fg-muted'
                                : 'border-dashed border-accent-line bg-accent-soft text-accent-fg'
                              : selected === item && !drag
                                ? 'border-transparent bg-accent-soft text-accent-fg'
                                : elsewhere
                                  ? 'border-dashed border-line text-fg-faint'
                                  : 'border-transparent text-fg-muted',
                            drag?.item === item
                              ? pushing
                                ? '-ml-1 w-0 cursor-grabbing overflow-hidden border-0 opacity-0'
                                : 'cursor-grabbing opacity-40'
                              : 'cursor-grab',
                          )}
                        >
                          <Icon size={16} strokeWidth={1.5} aria-hidden="true" />
                          {elsewhere && (
                            <span
                              data-layout-elsewhere
                              aria-hidden="true"
                              className="absolute right-1 bottom-1 size-1.5 rounded-full bg-warn"
                            />
                          )}
                          {swapTarget && !drop.refuse && (
                            <ArrowLeftRight
                              size={10}
                              strokeWidth={2}
                              aria-hidden="true"
                              className="absolute -top-1 -right-1 rounded-full bg-popover text-accent-fg"
                            />
                          )}
                        </button>
                      )
                    })}
                  </div>
                  {placement === 'header' && (
                    <>
                      {shownRows.header.length > 0 && (
                        <span aria-hidden="true" className="mx-0.5 h-3.5 w-px shrink-0 bg-line" />
                      )}
                      <span
                        title={tr('sidebar.layout.panelFixed')}
                        className="inline-flex size-8 shrink-0 items-center justify-center text-fg-faint"
                      >
                        <PanelRight size={16} strokeWidth={1.5} />
                      </span>
                    </>
                  )}
                </HeaderTrack>
                {placement === 'header' && (
                  <span
                    title={tr('sidebar.layout.moreFixed')}
                    className="inline-flex size-8 shrink-0 items-center justify-center text-fg-faint"
                  >
                    <Ellipsis size={16} strokeWidth={1.5} />
                  </span>
                )}
              </div>
              {placement === 'header' &&
                rows.header.some(i => !toolOf(i) && hiddenOnConversationHeader(i as LayoutAction)) && (
                  <p
                    data-layout-elsewhere-hint
                    className="flex items-baseline gap-1.5 px-1 pb-1 text-meta text-fg-muted"
                  >
                    <span aria-hidden="true" className="size-1.5 shrink-0 translate-y-[-1px] rounded-full bg-warn" />
                    {tr('sidebar.layout.elsewhereHint')}
                  </p>
                )}
            </div>
          )
        })}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-1" role="group" aria-label={tr('sidebar.layout.controls')}>
        <span className="mr-2 text-ui text-fg-secondary">{label(selected)}</span>
        <IconButton
          icon={ArrowLeft}
          label={tr('sidebar.layout.left')}
          disabled={!sideStep(-1)}
          onClick={() => commit(selected, row, index - 1)}
          size={32}
        />
        <IconButton
          icon={ArrowRight}
          label={tr('sidebar.layout.right')}
          disabled={!sideStep(1)}
          onClick={() => commit(selected, row, index + 1)}
          size={32}
        />
        <IconButton
          icon={ArrowUp}
          label={tr('sidebar.layout.toPrev')}
          disabled={!canMove(prev)}
          onClick={() => {
            if (canMove(prev)) commit(selected, prev, rows[prev].length)
          }}
          size={32}
        />
        <IconButton
          icon={ArrowDown}
          label={tr('sidebar.layout.toNext')}
          disabled={!canMove(next)}
          onClick={() => {
            if (canMove(next)) commit(selected, next, rows[next].length)
          }}
          size={32}
        />
      </div>
      <p className="mt-2 text-meta text-fg-muted">{tr('sidebar.layout.keyboard')}</p>
      <Button
        variant="ghost"
        icon={RotateCcw}
        className="mt-2 -ml-3"
        disabled={isDefault}
        onClick={() => {
          resetSidebarLayout()
          resetComposerTools()
          setAnnouncement(tr('sidebar.layout.resetDone'))
        }}
      >
        {tr('sidebar.layout.reset')}
      </Button>
      <Button variant="ghost" icon={RotateCcw} className="mt-2" disabled={iconsDefault} onClick={resetSidebarIcons}>
        {tr('sidebar.settings.reset')}
      </Button>
      <Popover
        open={!!iconMenu}
        onClose={() => setIconMenu(null)}
        anchor={menuAnchor}
        role="menu"
        aria-label={iconMenu ? tr(`sidebar.action.${iconMenu}`) : undefined}
      >
        {iconMenu && (
          <div
            ref={el => el?.querySelector<HTMLElement>('[aria-checked=true]')?.focus()}
            onKeyDown={e => {
              if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
              e.preventDefault()
              const items = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-menu-item]')]
              const i = items.indexOf(document.activeElement as HTMLElement)
              items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus()
            }}
          >
            {SIDEBAR_ICON_OPTIONS[iconMenu].map(id => {
              const Icon = getSidebarIcon(iconMenu, { ...prefs.icons, [iconMenu]: id })
              const checked = prefs.icons[iconMenu] === id
              return (
                <PopoverItem
                  key={id}
                  role="menuitemradio"
                  checked={checked}
                  selected={checked}
                  icon={<Icon size={16} strokeWidth={1.5} aria-hidden="true" className="shrink-0 text-fg-muted" />}
                  hint={checked ? <Check size={14} aria-hidden="true" className="text-accent" /> : undefined}
                  onClick={() => {
                    setSidebarIcon(iconMenu, id)
                    setIconMenu(null)
                  }}
                >
                  {tr(`sidebar.icon.${id}`)}
                </PopoverItem>
              )
            })}
          </div>
        )}
      </Popover>
      <span className="sr-only" role="status" aria-live="polite">
        {announcement}
      </span>
      {drag &&
        DragIcon &&
        createPortal(
          <div
            data-layout-drag-preview
            className="pointer-events-none fixed z-[110] inline-flex size-8 items-center justify-center rounded-md border border-accent-line bg-popover text-accent-fg shadow-menu"
            style={{ left: drag.x + 10, top: drag.y + 10 }}
          >
            <DragIcon size={16} strokeWidth={1.5} />
          </div>,
          document.body,
        )}
    </div>
  )
}
