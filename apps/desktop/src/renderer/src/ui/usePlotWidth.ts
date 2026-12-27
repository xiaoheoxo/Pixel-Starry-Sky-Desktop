import { useLayoutEffect, useState } from 'react'
import { scrollPaneOf } from './scrollInPane'

export function usePlotWidth<T extends HTMLElement>(): [(el: T | null) => void, number] {
  // 元素存在 state 里：分项 / 合计换着挂载时，换了元素要重新量
  const [el, setEl] = useState<T | null>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    if (!el) return
    setWidth(el.clientWidth)
    const observer = new ResizeObserver(() => setWidth(el.clientWidth))
    // 查看调用明细时，屏幕外的图表不用跟着窗口逐帧重绘。滚回图表前恢复测量。
    const visible = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) observer.observe(el)
        else observer.unobserve(el)
      },
      { root: scrollPaneOf(el), rootMargin: '64px 0px' },
    )
    visible.observe(el)
    return () => {
      visible.disconnect()
      observer.disconnect()
    }
  }, [el])
  return [setEl, width]
}
