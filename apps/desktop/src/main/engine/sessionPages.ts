import { randomUUID } from 'node:crypto'
import type { IpcMainInvokeEvent, WebContents, WebFrameMain } from 'electron'
import type { Item, OpenedSession } from '@pixelsky/protocol'
import type { SessionPage, SessionStart } from '../../shared/types/engine'

const PAGE = 4096
const MAX_TRANSFERS = 4
const IDLE_MS = 30_000

type Transfer = {
  frame: WebFrameMain
  seq: number
  items: Item[]
  offset: number
  timer: NodeJS.Timeout
}

/** 只保留同一份不可变条目数组。页面换代后，已经发起但还没读完的 open 也不能登记。 */
export class SessionPages {
  private readonly windows = new WeakMap<WebContents, { active: Map<string, Transfer> }>()

  private attach(sender: WebContents) {
    const state = { active: new Map<string, Transfer>() }
    const reset = (): void => {
      for (const transfer of state.active.values()) clearTimeout(transfer.timer)
      state.active = new Map()
    }
    sender.on('did-navigate', reset)
    sender.on('render-process-gone', reset)
    sender.once('destroyed', reset)
    this.windows.set(sender, state)
    return state
  }

  async open(event: IpcMainInvokeEvent, result: Promise<OpenedSession>): Promise<SessionStart> {
    const { sender, senderFrame: frame } = event
    if (process.env.PIXELSKY_SESSION_PAGES === '0' || !frame || frame !== sender.mainFrame) return result
    const state = this.windows.get(sender) ?? this.attach(sender)
    const { active } = state
    const opened = await result
    if (active !== state.active || sender.isDestroyed() || sender.mainFrame !== frame) throw new Error('页面已关闭')
    const { snapshot, seq } = opened
    const { items } = snapshot
    // 不能为了控制传输个数中断其他窗口或标签，超出并发上限的按原方式交付。
    if (items.length <= PAGE || active.size >= MAX_TRANSFERS) return opened
    const token = randomUUID()
    const timer = setTimeout(() => active.delete(token), IDLE_MS).unref()
    active.set(token, { frame, seq, items, offset: PAGE, timer })
    return { seq, snapshot: { ...snapshot, items: items.slice(0, PAGE) }, transfer: { token, total: items.length } }
  }

  read(event: IpcMainInvokeEvent, request: unknown): SessionPage | null {
    if (!request || typeof request !== 'object') return null
    const { token, offset } = request as Record<string, unknown>
    if (typeof token !== 'string') return null
    const active = this.windows.get(event.sender)?.active
    const transfer = active?.get(token)
    if (!active || !transfer || transfer.frame !== event.senderFrame) return null
    const valid = offset === transfer.offset
    if (!valid || transfer.offset + PAGE >= transfer.items.length) {
      active.delete(token)
      clearTimeout(transfer.timer)
    } else transfer.timer.refresh()
    if (!valid) return null
    const start = transfer.offset
    transfer.offset += PAGE
    return { seq: transfer.seq, offset: start, items: transfer.items.slice(start, transfer.offset) }
  }
}
