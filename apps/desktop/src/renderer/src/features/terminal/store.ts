import { useSyncExternalStore } from 'react'
import type {
  TerminalEncoding,
  TerminalEvent,
  TerminalRecord,
  TerminalState,
  TerminalProfileInput,
} from '../../../../shared/types/terminal'
import type { WorkspaceRef } from '../../../../shared/types/workspace'
import { isDemo, projects } from '@/data'
import { translateMessage, tr } from '@/i18n/core'
import { demo } from '@/data/demo'
import { getPrivacy, subscribePrivacy } from '@/ui/privacy/store'
import { createHistory, HISTORY_LIMIT_BYTES, stripAnsi, type DataEvent, type TerminalHistory } from './history'
import { applyPrompt, type PromptMarks } from './marks'
import { endRun, reportsEnds, startRun, unseenAfterPrompt, type TerminalRun, type Unseen } from './pills'
import { clearAnsweredSeq } from './protocol'

interface State extends TerminalState {
  ready: boolean
  error: string | null
  /** 各终端的提示符记录（shell 集成）；只在收到 prompt 事件时换新对象 */
  marks: Record<string, PromptMarks>
  /** 各终端最近一条命令（运行胶囊，docs/ui/panel-pill.md §4） */
  runs: Record<string, TerminalRun>
  /** 各终端不在眼前时出的结果，标签上的红三角 / 蓝点（docs/ui/terminal-toolbar-status.md §3）；不落盘 */
  unseen: Record<string, Unseen>
}
let state: State = {
  profiles: [],
  defaultProfileId: '',
  terminals: [],
  ready: false,
  error: null,
  marks: {},
  runs: {},
  unseen: {},
}
const listeners = new Set<() => void>()
// 手动隐藏跟着终端走，切走再挂载也要遮着。终端关闭或本次隐私模式结束时失效。
const hiddenTuis = new Set<string>()
subscribePrivacy(() => {
  if (!getPrivacy().on) hiddenTuis.clear()
})
export function useTuiHidden(id: string): boolean {
  return useSyncExternalStore(
    fn => {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    () => hiddenTuis.has(id),
  )
}
export function setTuiHidden(id: string, hide: boolean): void {
  if (hide) hiddenTuis.add(id)
  else hiddenTuis.delete(id)
  listeners.forEach(fn => fn())
}
let init: Promise<void> | null = null
const sinks = new Map<string, (event: DataEvent) => void>()
const pending = new Map<string, DataEvent[]>()
/** 每个终端最近 512 KiB 的输出，视图（含代码模式底部）挂上时整段重放 */
const histories = new Map<string, TerminalHistory>()
const historyListeners = new Set<() => void>()
let historyTimer: ReturnType<typeof setTimeout> | null = null
function notifyHistory(): void {
  if (historyTimer) return
  historyTimer = setTimeout(() => {
    historyTimer = null
    historyListeners.forEach(fn => fn())
  }, 500)
}
function recordHistory(value: DataEvent): void {
  let history = histories.get(value.terminalId)
  if (!history) histories.set(value.terminalId, (history = createHistory(HISTORY_LIMIT_BYTES)))
  history.push(value)
  notifyHistory()
}
function withRun(id: string, run: TerminalRun | undefined): Record<string, TerminalRun> {
  if (run === state.runs[id]) return state.runs
  const { [id]: _old, ...rest } = state.runs
  return run ? { ...rest, [id]: run } : rest
}
/** 这个终端现在是否真的显示在屏幕上（面板收起时宽度是 0，别的标签时不占位） */
function terminalOnScreen(id: string): boolean {
  const el = document.querySelector(`[data-terminal-input="${CSS.escape(id)}"]`)
  return !!el && el.getBoundingClientRect().width > 0
}
/** 显示着的终端视图（TerminalView 的 visible）。输出很密，「有新输出」按它判断，不去量 DOM */
const shownViews = new Set<string>()
export function setTerminalShown(id: string, shown: boolean): void {
  if (shown) shownViews.add(id)
  else shownViews.delete(id)
}
/** 这个终端显示出来了：标签上没看过的结果算看过 */
export function seeTerminal(id: string): void {
  if (!state.unseen[id]) return
  const { [id]: _seen, ...unseen } = state.unseen
  set({ unseen })
}
/** 回车了：记下一条命令开始（只记名字给胶囊显示，不存别的输入）。command：屏幕上的命令，读不到为 null */
export function noteTerminalEnter(id: string, generation: number, command: string | null): void {
  const events = histories.get(id)?.events() ?? []
  const run = startRun(state.runs[id], state.marks[id], {
    generation,
    now: Date.now(),
    command,
    afterSeq: events[events.length - 1]?.seq ?? 0,
  })
  if (run !== state.runs[id]) set({ runs: withRun(id, run) })
}
/** 胶囊结束的状态看过了 */
export function dismissTerminalRun(id: string): void {
  if (state.runs[id]) set({ runs: withRun(id, undefined) })
}
/** 这条命令开始之后的输出（已去转义） */
export function terminalTextSince(id: string, afterSeq: number): string {
  return stripAnsi(
    (histories.get(id)?.events() ?? [])
      .filter(e => e.seq > afterSeq)
      .map(e => e.data)
      .join(''),
  )
}
const PORT_SCAN_CHARS = 64 * 1024
/** 这条命令开始之后最前面的一段输出：找端口用，服务的地址都在开头，输出再多也只扫这么多 */
export function terminalHeadSince(id: string, afterSeq: number): string {
  let text = ''
  for (const e of histories.get(id)?.events() ?? []) {
    if (e.seq <= afterSeq) continue
    text += e.data
    if (text.length >= PORT_SCAN_CHARS) break
  }
  return stripAnsi(text)
}
function set(patch: Partial<State>): void {
  state = { ...state, ...patch }
  listeners.forEach(fn => fn())
}
export function terminalError(cause: unknown): void {
  set({ error: cause === null ? null : translateMessage(cause instanceof Error ? cause.message : String(cause)) })
}
export function applyTerminalRecord(record: TerminalRecord): void {
  const previous = state.terminals.find(r => r.id === record.id)
  if (previous && record.generation < previous.generation) return
  set({
    terminals: previous ? state.terminals.map(r => (r.id === record.id ? record : r)) : [...state.terminals, record],
  })
}
/** 等 shell 第一次输出（提示符）后再写入的命令（docs/ui/files-search-terminal-pins.md §4.3） */
const readyWaiters = new Map<string, () => void>()
const seenOutput = new Set<string>()
function event(value: TerminalEvent): void {
  if (value.type === 'record') {
    applyTerminalRecord(value.record)
    return
  }
  if (value.type === 'profiles') {
    // 启动时的 Shell 检测在后台做，完成后推一次；重新取一次（SSH 机器的列表也在 state 里合并）
    void refreshTerminals().catch(terminalError)
    return
  }
  if (value.type === 'prompt') {
    const next = applyPrompt(state.marks[value.terminalId], value)
    if (next && next !== state.marks[value.terminalId]) {
      const id = value.terminalId,
        onScreen = terminalOnScreen(id)
      const run = endRun(state.runs[id], next, Date.now(), onScreen)
      // 会话的终端模式（sessionId）不在标签里，不记
      const known = state.terminals.find(t => t.id === id)
      // 「在不在眼前」和「有新输出」同一个判断（视图的 visible），面板按它把结果算成看过
      const prev = state.unseen[id]
      const after =
        known && !known.sessionId ? unseenAfterPrompt(prev, state.marks[id], next, shownViews.has(id)) : prev
      let unseen = state.unseen
      if (after !== prev) {
        const { [id]: _old, ...rest } = state.unseen
        unseen = after ? { ...rest, [id]: after } : rest
      }
      set({ marks: { ...state.marks, [id]: next }, runs: withRun(id, run), unseen })
    }
    return
  }
  seenOutput.add(value.terminalId)
  const record = state.terminals.find(t => t.id === value.terminalId)
  // 不报告命令结束的 Shell（cmd、没有集成的）：不在眼前时有新输出就在标签上给蓝点。便宜的判断放前面，输出很密。
  // 会话终端（终端模式）不在标签里，不给；它在不在干活由主进程判断（docs/ui/tui-toggle.md §5.6）
  if (
    record &&
    !record.sessionId &&
    state.unseen[record.id]?.generation !== value.generation &&
    !reportsEnds(state.marks[record.id], value.generation) &&
    !shownViews.has(record.id)
  )
    set({ unseen: { ...state.unseen, [record.id]: { generation: value.generation, code: null } } })
  const waiter = readyWaiters.get(value.terminalId)
  if (waiter) {
    readyWaiters.delete(value.terminalId)
    waiter()
  }
  recordHistory(value)
  const sink = sinks.get(value.terminalId)
  if (sink) sink(value)
  else {
    const queue = pending.get(value.terminalId) ?? []
    queue.push(value)
    pending.set(value.terminalId, queue)
    // The host stops producing after 256 KiB until a view consumes and acknowledges it.
  }
}
export function initTerminalStore(): Promise<void> {
  return (init ??= (async () => {
    if (isDemo) {
      set({
        profiles: demo().terminal.profiles,
        defaultProfileId: demo().terminal.profiles[0].id,
        encoding: 'utf8',
        ready: true,
      })
      return
    }
    window.pixelsky?.terminal.onEvent(event)
    try {
      if (window.pixelsky) set({ ...(await window.pixelsky.terminal.state()), ready: true })
    } catch (cause) {
      set({ ready: true })
      terminalError(cause)
    }
  })())
}
export function useTerminalStore(): State {
  return useSyncExternalStore(
    cb => {
      listeners.add(cb)
      return () => {
        listeners.delete(cb)
      }
    },
    () => state,
  )
}
export function terminalState(): State {
  return state
}
export function consumeTerminal(id: string, sink: (e: DataEvent) => void): () => void {
  sinks.set(id, sink)
  // pending 里的数据在到达时已经写进历史，所以只重放历史；视图按 seq 去重，重复 ack 是安全的
  pending.delete(id)
  histories.get(id)?.events().slice().forEach(sink)
  return () => {
    if (sinks.get(id) === sink) sinks.delete(id)
  }
}
export async function refreshTerminals(force = false): Promise<void> {
  if (isDemo) return
  const next = await window.pixelsky!.terminal.state(force)
  // 会话 TUI 终端不在 state() 列表里（docs/ui/tui-toggle.md §4.2），刷新时保留已有的
  const sessionTerms = state.terminals.filter(t => t.sessionId)
  set({ ...next, terminals: [...next.terminals, ...sessionTerms] })
}
export async function terminalSetEncoding(encoding: TerminalEncoding): Promise<void> {
  if (isDemo) set({ encoding })
  else set(await window.pixelsky!.terminal.setEncoding(encoding))
}
export async function terminalSetDefault(id: string): Promise<void> {
  if (isDemo) set({ defaultProfileId: id })
  else set(await window.pixelsky!.terminal.setDefaultProfile(id))
}
export async function terminalProfile(input: TerminalProfileInput): Promise<void> {
  if (isDemo) {
    const profile = { ...input, id: input.id ?? 'custom-' + crypto.randomUUID(), custom: true, available: true }
    set({ profiles: [...state.profiles.filter(p => p.id !== profile.id), profile] })
    return
  }
  set(await window.pixelsky!.terminal.saveProfile(input))
}
export async function removeTerminalProfile(id?: string): Promise<void> {
  if (isDemo) {
    set({
      profiles: id ? state.profiles.filter(p => p.id !== id) : demo().terminal.profiles,
      defaultProfileId: demo().terminal.profiles[0].id,
    })
    return
  }
  set(id ? await window.pixelsky!.terminal.removeProfile(id) : await window.pixelsky!.terminal.resetProfiles())
}
export async function terminalCreate(ref: WorkspaceRef, profileId?: string): Promise<TerminalRecord> {
  await initTerminalStore()
  if (isDemo) {
    if (state.terminals.length >= 12) throw new Error(tr('terminal.limit'))
    const profile = state.profiles.find(p => p.id === (profileId ?? state.defaultProfileId))!
    const project =
      projects.find(p => p.id === ref.projectId || p.sessions.some(s => s.id === ref.sessionId)) ?? projects[0]
    const record: TerminalRecord = {
      id: crypto.randomUUID(),
      projectId: project.id,
      projectName: project.name,
      cwd: project.name,
      profileId: profile.id,
      profileLabel: profile.label,
      title: profile.label,
      titleEdited: false,
      status: 'running',
      generation: 1,
      createdAt: Date.now(),
    }
    applyTerminalRecord(record)
    event({ type: 'data', terminalId: record.id, generation: 1, seq: 1, data: demo().terminal.output })
    return record
  }
  const record = await window.pixelsky!.terminal.create(ref, profileId, crypto.randomUUID())
  applyTerminalRecord(record)
  return record
}
export async function terminalRename(id: string, title: string): Promise<void> {
  const record = state.terminals.find(r => r.id === id)
  if (!record) throw new Error(tr('terminal.missing'))
  if (isDemo) applyTerminalRecord({ ...record, title, titleEdited: true })
  else applyTerminalRecord(await window.pixelsky!.terminal.rename(id, title))
}
export async function terminalClose(id: string, force = false): Promise<void> {
  if (!isDemo) await window.pixelsky!.terminal.close(id, force)
  forgetTerminal(id)
}
/** 主进程已经关掉的终端（会话 TUI 终端由 engine:tuiClose 关）从本地状态里去掉 */
export function forgetTerminal(id: string): void {
  hiddenTuis.delete(id)
  pending.delete(id)
  histories.delete(id)
  clearAnsweredSeq(id)
  notifyHistory()
  seenOutput.delete(id)
  readyWaiters.delete(id)
  const marks = { ...state.marks },
    unseen = { ...state.unseen }
  delete marks[id]
  delete unseen[id]
  set({ terminals: state.terminals.filter(r => r.id !== id), marks, unseen, runs: withRun(id, undefined) })
}
export async function terminalRestart(id: string, force = false): Promise<void> {
  const record = state.terminals.find(r => r.id === id)
  if (!record) throw new Error(tr('terminal.missing'))
  if (isDemo) {
    applyTerminalRecord({ ...record, generation: record.generation + 1, status: 'running', exitCode: undefined })
    event({ type: 'data', terminalId: id, generation: record.generation + 1, seq: 1, data: demo().terminal.output })
  } else {
    // 新的 shell 还没出过输出：terminalRunWhenReady 要等它的提示符，不能用上一轮的记录
    seenOutput.delete(id)
    applyTerminalRecord(await window.pixelsky!.terminal.restart(id, force))
  }
}
/**
 * 新建的终端出现第一段输出（shell 就绪）后写入一条命令；最多等 4 秒。
 * 只在用户点击时调用，命令不进任何保存的记录（D051：不自动重跑命令）。
 * onSent：命令写进终端之后调用（任务面板在这里记下「从这一刻起的提示符才算命令结束」）。
 * name：运行胶囊显示的命令（任务面板传不带退出后缀的原命令）。
 * enter 为 false：只填进去不回车（代码块 Shift+点 ▶，docs/ui/code-run-button.md），不算一次运行
 */
export function terminalRunWhenReady(
  id: string,
  command: string,
  onSent?: () => void,
  name = command,
  enter = true,
): void {
  if (isDemo) {
    demoWrite(id, enter ? '\r\n$ ' + command + '\r\n' : '\r\n$ ' + command)
    return
  }
  let sent = false
  const send = (): void => {
    if (sent) return
    sent = true
    readyWaiters.delete(id)
    const record = state.terminals.find(r => r.id === id)
    if (record && (record.status === 'running' || record.status === 'starting')) {
      if (enter) noteTerminalEnter(id, record.generation, name)
      void window
        .pixelsky!.terminal.write(id, record.generation, enter ? command + '\r' : command)
        .then(() => onSent?.())
        .catch(terminalError)
    }
  }
  // 稍等一下让提示符画完，避免命令和提示符交错
  const soon = (): void => void setTimeout(send, 150)
  if (seenOutput.has(id)) soon()
  else readyWaiters.set(id, soon)
  setTimeout(send, 4000)
}
export function demoWrite(id: string, data: string): void {
  const record = state.terminals.find(r => r.id === id)
  if (record) event({ type: 'data', terminalId: id, generation: record.generation, seq: Date.now(), data })
}

/** 终端的滚动历史文本（已去掉 ANSI），给「AI 命令」「输出」等只读视图用 */
export function terminalHistoryText(id: string): string {
  return histories.get(id)?.text() ?? ''
}
/** 历史变化时通知（节流 500ms）；返回退订函数 */
export function subscribeTerminalHistory(fn: () => void): () => void {
  historyListeners.add(fn)
  return () => {
    historyListeners.delete(fn)
  }
}
