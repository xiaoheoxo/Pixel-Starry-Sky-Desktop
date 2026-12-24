import { useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { tr } from '@/i18n/core'
import { Button, Spinner } from '@/ui'

// 撤销期内只隐藏记录，避免先删除再重建导致项目 ID、审批规则或接口密钥丢失。
// 即使切走设置页，已经确认的操作也要在撤销期满后提交。
export function usePendingRemoval<T>(message: (count: number) => string, commit: (items: T[]) => Promise<void>) {
  const [pending, setPending] = useState<T[]>([])
  const [busy, setBusy] = useState(false)
  const timer = useRef<number | undefined>(undefined)

  function schedule(items: T[]) {
    if (!items.length || timer.current !== undefined || busy) return
    setPending(items)
    timer.current = window.setTimeout(async () => {
      timer.current = undefined
      setBusy(true)
      try {
        await commit(items)
      } finally {
        setPending([])
        setBusy(false)
      }
    }, 7000)
  }

  function undo() {
    if (timer.current === undefined) return
    window.clearTimeout(timer.current)
    timer.current = undefined
    setPending([])
  }

  const status =
    pending.length > 0 &&
    createPortal(
      <div
        role="status"
        className="fixed bottom-6 left-1/2 z-[100] flex max-w-[95vw] -translate-x-1/2 items-center gap-3 rounded-lg border border-line bg-popover px-4 py-2 text-ui text-fg shadow-popover"
      >
        {busy ? (
          <Spinner />
        ) : (
          <>
            {message(pending.length)} <Button onClick={undo}>{tr('channelSettings.undo')}</Button>
          </>
        )}
      </div>,
      document.body,
    )
  return { pending, schedule, status, busy, locked: pending.length > 0 }
}
