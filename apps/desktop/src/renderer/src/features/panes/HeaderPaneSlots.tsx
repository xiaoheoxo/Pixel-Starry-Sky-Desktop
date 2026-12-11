// 顶栏里给每个最上面一排的窗格留的插槽（docs/ui/titlebar-tabs.md 第 1 项）：位置和宽度跟着窗格走，
// PaneView 把自己的标签条用 portal 放进来（headerTabs.ts）
import { useEffect, useLayoutEffect, useMemo, useRef, type CSSProperties } from 'react'
import { isMac } from '@/features/layout/keybindings'
import { cn } from '@/ui'
import { clearHeaderSlot, inTopRow, setHeaderSlot, setToolsPane, type HeaderBox } from './headerTabs'
import { usePaneState } from './store'
import { computeRects, leaves, type Rect } from './tree'

const FULL: Rect = { x: 0, y: 0, w: 1, h: 1 }
const pct = (v: number): string => `${v * 100}%`
/** 侧栏收起时顶栏最左边的展开按钮（Mac 还有红绿灯）右边：最左那组标签从这里往后排 */
const TOGGLE_RIGHT = isMac ? 116 : 44

export function HeaderPaneSlots({ box, sidebarOpen }: { box: HeaderBox; sidebarOpen: boolean }) {
  const root = usePaneState(s => s.layout.root)
  const maximized = usePaneState(s => s.layout.maximized)
  const slots = useMemo(() => {
    const { panes } = computeRects(root)
    if (maximized) return [{ id: maximized, r: FULL }]
    return leaves(root)
      .map(leaf => ({ id: leaf.id, r: panes.get(leaf.id) ?? FULL }))
      .filter(({ r }) => inTopRow(r))
  }, [root, maximized])
  // 本机 / 云端和面板开关放进最右上那组标签的「⋯」前面
  const toolsPane = slots.find(({ r }) => r.x + r.w > 1 - 1e-6)?.id ?? null
  useEffect(() => {
    setToolsPane(toolsPane)
  }, [toolsPane])
  useEffect(() => () => setToolsPane(null), [])
  const width = box.areaRight - box.areaLeft
  if (width < 1) return null
  // 最左那组让开展开按钮，最右那组让开右边的工具
  const padLeft = sidebarOpen ? 0 : Math.max(0, TOGGLE_RIGHT - box.areaLeft)
  const padRight = Math.max(0, box.areaRight - box.toolsLeft + 8)
  return (
    <div data-header-slots className="pointer-events-none absolute inset-y-0" style={{ left: box.areaLeft, width }}>
      {slots.map(({ id, r }) => (
        <Slot
          key={id}
          id={id}
          inner={r.x > 1e-6}
          // 左边让开了展开按钮：第一个标签不贴卡片左边（轨道样式的「第一个标签贴左」不用）
          afterToggle={r.x < 1e-6 && padLeft > 0}
          style={{
            left: pct(r.x),
            width: pct(r.w),
            paddingLeft: r.x < 1e-6 ? padLeft : undefined,
            paddingRight: r.x + r.w > 1 - 1e-6 ? padRight : undefined,
          }}
        />
      ))}
    </div>
  )
}

function Slot({
  id,
  inner,
  afterToggle,
  style,
}: {
  id: string
  inner: boolean
  afterToggle: boolean
  style: CSSProperties
}) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    setHeaderSlot(id, el)
    return () => clearHeaderSlot(id, el)
  }, [id])
  return (
    <div
      ref={ref}
      data-header-slot={id}
      data-inner-left={inner || undefined}
      data-after-toggle={afterToggle || undefined}
      // 和下面窗格之间的分隔线接上：不在最左的组左边一条竖线
      className={cn(
        'header-pane-slot pointer-events-auto absolute inset-y-0 flex min-w-0',
        inner && 'border-l border-line-strong',
      )}
      style={style}
    />
  )
}
