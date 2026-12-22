import { useEffect, useState } from 'react'
import { useHidden } from './store'

const PEEK_SECONDS = 10

/** 整块内容点两次才显示 10 秒（二维码用；文字用 data-peek，见 veil.ts）。left 是还剩几秒，0 是没在显示 */
export function usePeek(topic: 'code'): { hidden: boolean; asking: boolean; left: number; click: () => void } {
  const locked = useHidden(topic)
  const [asking, setAsking] = useState(false)
  const [left, setLeft] = useState(0)
  useEffect(() => {
    if (!locked) {
      setAsking(false)
      setLeft(0)
    }
  }, [locked])
  useEffect(() => {
    if (!asking) return
    const timer = window.setTimeout(() => setAsking(false), 3000)
    return () => window.clearTimeout(timer)
  }, [asking])
  useEffect(() => {
    if (!left) return
    const timer = window.setTimeout(() => setLeft(n => n - 1), 1000)
    return () => window.clearTimeout(timer)
  }, [left])
  return {
    hidden: locked && !left,
    asking,
    left: locked ? left : 0,
    click: () => {
      if (asking) setLeft(PEEK_SECONDS)
      setAsking(!asking)
    },
  }
}
