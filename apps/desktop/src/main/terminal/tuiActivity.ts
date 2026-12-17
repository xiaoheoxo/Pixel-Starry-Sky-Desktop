// 终端模式的会话在不在干活（docs/ui/tui-toggle.md §5.5、§5.6）：宿主看不到终端里的引擎，只能看输出节奏。
// 引擎干活时界面一直在刷新（转圈、流式输出），等输入时基本静止；用户按键的回显不算。
// 在主进程按 pty 的原始输出判断（不受窗口在不在、有没有回执影响），结果交给宿主进会话摘要（tuiBusy）
export interface Activity {
  /** 这一段连续输出从什么时候开始 */
  start: number
  /** 最近一次输出 */
  last: number
}
/** 两次输出间隔超过这么久就算断了 */
export const GAP_MS = 1_000
/** 连续输出这么久才算在干活（过滤一次性的重画） */
export const SUSTAIN_MS = 1_500
/** 按键后这么久内的输出当作回显 */
export const ECHO_MS = 300

/** 收到一段输出后的新状态；inputAt 是最近一次按键的时间 */
export function onOutput(prev: Activity | undefined, now: number, inputAt = 0): Activity | undefined {
  if (now - inputAt < ECHO_MS) return prev
  return prev && now - prev.last <= GAP_MS ? { start: prev.start, last: now } : { start: now, last: now }
}

export const isActive = (a: Activity | undefined, now: number): boolean =>
  !!a && now - a.last <= GAP_MS && a.last - a.start >= SUSTAIN_MS

/** 按终端记输出节奏，汇总成「在干活的会话」；变了调 onChange。没有新输出时由定时器在过期点重算 */
export class TuiActivity {
  private readonly activity = new Map<string, Activity & { sessionId: string }>()
  private readonly inputAt = new Map<string, number>()
  private busy = new Set<string>()
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(
    private readonly onChange: (sessionId: string, busy: boolean) => void,
    private readonly clock: () => number = Date.now,
  ) {}

  /** 用户往会话终端里按了键（之后一小会儿的输出当回显） */
  input(terminalId: string): void {
    this.inputAt.set(terminalId, this.clock())
  }

  /** 会话终端来了一段输出 */
  output(terminalId: string, sessionId: string): void {
    const now = this.clock()
    const prev = this.activity.get(terminalId)
    const next = onOutput(prev, now, this.inputAt.get(terminalId))
    if (next && next !== prev) this.activity.set(terminalId, { ...next, sessionId })
    this.refresh(now)
  }

  /** 定时器到点（测试直接调） */
  refresh(now = this.clock()): void {
    const ids = new Set<string>()
    let wake = Infinity
    for (const [id, a] of this.activity) {
      if (now - a.last > GAP_MS) {
        this.activity.delete(id)
        this.inputAt.delete(id)
      } else if (isActive(a, now)) {
        ids.add(a.sessionId)
        wake = Math.min(wake, a.last + GAP_MS + 1)
      }
    }
    const before = this.busy
    this.busy = ids
    for (const id of ids) if (!before.has(id)) this.onChange(id, true)
    for (const id of before) if (!ids.has(id)) this.onChange(id, false)
    if (!this.timer && wake !== Infinity) {
      this.timer = setTimeout(
        () => {
          this.timer = null
          this.refresh()
        },
        Math.max(0, wake - now),
      )
      this.timer.unref?.()
    }
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }
}
