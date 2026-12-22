// 自动更新状态（docs/release-update.md §7）：主进程推送，这里只订阅一次、全应用共用
import { useSyncExternalStore } from 'react'
import type { SessionSummary } from '@pixelsky/protocol'
import type { UpdateState } from '../../../../shared/types/update'
import { getEngineState, subscribeEngine, useEngineState } from '@/features/engine/store'

let state: UpdateState | null = null
let started = false
// 「稍后」按版本记在本次运行的内存里，切换模式或重新挂载提示不会清掉。
const dismissedVersions = new Set<string>()
const listeners = new Set<() => void>()
const notify = (): void => {
  for (const l of listeners) l()
}
const emit = (next: UpdateState): void => {
  state = next
  notify()
  installIfIdle()
}

function start(): void {
  if (started) return
  started = true
  const bridge = window.pixelsky?.update
  if (!bridge) return
  bridge.onChange(emit)
  bridge.state().then(emit, () => undefined)
}

const subscribe = (l: () => void): (() => void) => {
  start()
  listeners.add(l)
  return () => listeners.delete(l)
}

/** 当前更新状态；没有桥（浏览器预览）时为 null */
export function useUpdateState(): UpdateState | null {
  return useSyncExternalStore(subscribe, () => state)
}

/** 两种模式共用的提示状态；关于页仍能查看被暂时关闭的更新。 */
export function useUpdateNoticeState(): UpdateState | null {
  return useSyncExternalStore(subscribe, () => {
    if (!state?.version || (state.status !== 'ready' && state.status !== 'available')) return null
    return dismissedVersions.has(state.version) ? null : state
  })
}

// ---- 有任务在跑时「跑完后自动重启」（docs/orca-learn.md 第 2 条做法 A）----
// 退出时引擎进程最多等 1 秒就结束，正在跑的这一轮会断在半截；等它们都停下再装

/** 正在跑的会话数（启动中、运行中、等审批都算：重启都会把这一轮断掉） */
/** 在跑的任务：终端模式里在干活的也算（重启会把终端里的引擎一起关掉，docs/ui/tui-toggle.md §5.6） */
const active = (s: SessionSummary): boolean => s.state !== 'idle' || !!s.tuiBusy
const running = (): number => getEngineState().sessions.filter(active).length
export const useRunningTasks = (): number => useEngineState(s => s.sessions.filter(active).length)

/** 都停下后再等这么久才装：排队的下一条消息在上一轮结束后才开始，中间会短暂显示空闲 */
const IDLE_SETTLE = 1000
let settleTimer: ReturnType<typeof setTimeout> | undefined
const clearSettle = (): void => {
  clearTimeout(settleTimer)
  settleTimer = undefined
}

let waiting = false
let stopWatch: (() => void) | null = null
const stopWaiting = (): void => {
  waiting = false
  clearSettle()
  stopWatch?.()
  stopWatch = null
  notify()
}
const installIfIdle = (): void => {
  // 等的时候又有新版本在下载（不是 ready）：主进程会拒绝安装，接着等它下好
  if (!waiting || running() > 0 || state?.status !== 'ready') return clearSettle()
  settleTimer ??= setTimeout(() => {
    stopWaiting()
    void window.pixelsky?.update.install()
  }, IDLE_SETTLE)
}

/** 在等任务跑完再重启 */
export function useWaitingInstall(): boolean {
  return useSyncExternalStore(subscribe, () => waiting)
}

/** 调用主进程；返回新状态的调用顺手更新本地状态（推送也会到，这里只是更快） */
export const updateActions = {
  dismissNotice: (version: string): void => {
    dismissedVersions.add(version)
    // 点了「稍后」：卡片看不见了，不再悄悄等着重启
    if (waiting) stopWaiting()
    notify()
  },
  check: () => window.pixelsky?.update.check().then(emit),
  install: () => {
    if (waiting) stopWaiting()
    return window.pixelsky?.update.install()
  },
  /** 等正在跑的任务都停下再重启以更新；已经没有在跑的也等 IDLE_SETTLE 再装 */
  installWhenIdle: (): void => {
    waiting = true
    stopWatch ??= subscribeEngine(installIfIdle)
    notify()
    installIfIdle()
  },
  cancelWaitInstall: (): void => {
    if (waiting) stopWaiting()
  },
  download: () => window.pixelsky?.update.download(),
  setBeta: (beta: boolean) => window.pixelsky?.update.setBeta(beta).then(emit),
}
