// 会话界面 ⇄ 终端（TUI）切换的 React hook / IPC（docs/ui/tui-toggle.md）
import { useCallback, useEffect, useState, useSyncExternalStore, type RefObject } from 'react'
import { isChatProject } from '@pixelsky/protocol'
import { isDemo } from '@/data'
import { matchesAction } from '@/features/layout/keybindings'
import { machineOf } from '@/features/machines/store'
import { keyForConversation } from '@/features/search/ConversationFind'
import { useSession } from '@/features/engine'
import { getEngineState, updateDemoSnapshot } from '@/features/engine/store'
import { forgetTerminal, terminalState, useTerminalStore } from '@/features/terminal/store'
import { useToast } from '@/ui'
import { openResumePicker } from '@/features/resume/store'
import { tr } from '@/i18n/core'
import {
  DEMO_TUI_TERMINAL_ID,
  isTuiEngine,
  isTuiRunningError,
  tuiDisabledReason,
  tuiBlockKey,
  tuiConfirm,
  tuiModeOf,
  tuiNeedsNode,
  tuiToggleVisible,
  type TuiMode,
} from './tuiMode'

/** 主进程 tuiCheck 的原始代码（不能切的原因，或 noNode 这类提示）；查不了为 null。
 *  takeRestore：对话区那份顺便取走「重启前在终端里」的标记，有就返回 'restore'（§3.4） */
export async function checkTui(sessionId: string, takeRestore = false): Promise<string | null> {
  if (isDemo) return null
  const api = window.pixelsky?.engine
  if (!api?.tuiCheck) return null
  try {
    return await api.tuiCheck(sessionId, takeRestore)
  } catch {
    return null
  }
}

export async function openTui(sessionId: string): Promise<{ terminalId: string }> {
  if (isDemo) {
    updateDemoSnapshot(sessionId, snap => ({
      ...snap,
      record: { ...snap.record, tui: { terminalId: DEMO_TUI_TERMINAL_ID, since: Date.now() } },
    }))
    return { terminalId: DEMO_TUI_TERMINAL_ID }
  }
  const api = window.pixelsky?.engine
  if (!api?.tuiOpen) throw new Error(tr('session.tui.unavailable'))
  return api.tuiOpen(sessionId)
}

export async function closeTui(sessionId: string, force = false): Promise<{ added: number; mismatched: boolean }> {
  if (isDemo) {
    updateDemoSnapshot(sessionId, snap => ({
      ...snap,
      record: { ...snap.record, tui: null },
    }))
    return { added: 0, mismatched: false }
  }
  const api = window.pixelsky?.engine
  if (!api?.tuiClose) throw new Error(tr('session.tui.unavailable'))
  const terminalId = getEngineState().snapshots[sessionId]?.record.tui?.terminalId
  const result = await api.tuiClose(sessionId, { force })
  if (terminalId) forgetTerminal(terminalId)
  return result
}

/** 顶栏 / 会话共用的 TUI 开关状态（窗格里 SessionView 是 embedded，顶栏在 WorkspaceHeader） */
export function useTuiToggle(
  sessionId: string | null,
  /**
   * 这个对话区：Alt+T 只给按在它里面（或它是最近用过的）的那个对话，不是所有挂着的对话一起切。
   * 顶栏那份不传：快捷键只由对话区那份监听，免得同一个对话被切两次
   */
  main?: RefObject<HTMLElement | null>,
  /** 这个标签正显示着（没显示的标签也挂着）：只有显示着的才接回重启前的终端（§3.4） */
  shown = true,
): {
  mode: TuiMode
  running: boolean
  disabledReason: string | null
  busy: boolean
  confirm: boolean
  setConfirm: (v: boolean) => void
  onChange: (mode: TuiMode) => void
  forceClose: () => void
  terminalId: string | null
  visible: boolean
  /** 切过去要先下载 Node.js（Pixel，§12.8）：遮罩换成下载的说明 */
  needsNode: boolean
} | null {
  const snapshot = useSession(sessionId)
  const toast = useToast()
  const terminals = useTerminalStore()
  const [busy, setBusy] = useState(false)
  const confirm = useSyncExternalStore(tuiConfirm.subscribe, () => !!sessionId && tuiConfirm.has(sessionId))
  const setConfirm = useCallback(
    (on: boolean) => {
      if (sessionId) tuiConfirm.set(sessionId, on)
    },
    [sessionId],
  )
  const record = snapshot?.record
  // 远程机器（SSH / WSL）上的对话不开放（§3.1）
  const visible = tuiToggleVisible(record) && !!sessionId && machineOf(sessionId) === 'local'
  const mode = tuiModeOf(record)
  const terminalId = record?.tui?.terminalId || null
  const tuiTerminal = terminalId ? (terminals.terminals.find(t => t.id === terminalId) ?? null) : null
  const baseDisabled = tuiDisabledReason(snapshot)
  const [liveDisabled, setLiveDisabled] = useState<string | null>(null)
  const [needsNode, setNeedsNode] = useState(false)
  // 重启前在终端里（§3.4）：对话区显示出来、查到时接回终端。记的是会话 id：这个组件可能已经换成显示别的会话
  const [restore, setRestore] = useState<string | null>(null)
  const disabledReason = busy ? 'session.tui.switching' : (baseDisabled ?? liveDisabled)

  useEffect(() => {
    if (!sessionId || !visible || mode === 'terminal' || baseDisabled || isDemo) {
      setLiveDisabled(null)
      setNeedsNode(false)
      return
    }
    let cancelled = false
    const run = (): void => {
      // 只有对话区那份（传了 main）取标记：遮罩、快捷键都在它上面，顶栏那份取走了对话区就看不到在切
      void checkTui(sessionId, !!main && shown).then(code => {
        // 标记主进程只给一次：这次检查被取消了（依赖变了、开发模式下 effect 跑两遍）也要用上，不然就接不回了
        if (code === 'restore') setRestore(sessionId)
        if (cancelled) return
        setLiveDisabled(tuiBlockKey(code))
        setNeedsNode(tuiNeedsNode(code))
      })
    }
    run()
    const timer = window.setInterval(run, 5000)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [sessionId, visible, mode, baseDisabled, snapshot?.record.engineSessionId, main, shown])

  // 终端里的会话和这里对不上（/rewind、/clear 过）：不猜，给「从 /resume 导入」打开现有的选择器（§3.3）
  const projectId = record?.projectId ?? null
  const engine = record?.engine
  const mismatch = useCallback(
    () =>
      toast(tr('session.tui.mismatch'), {
        duration: 15_000,
        // 聊天没有项目文件夹，选择框列不出东西：不给导入按钮。按这个对话的引擎打开（原来写死 Claude，Codex 也开成了 Claude 的）；
        // Pixel、oh-my-pi 没有 /resume 选择器，只提示
        ...(isChatProject(projectId) || !isTuiEngine(engine) || engine === 'pixel' || engine === 'omp'
          ? {}
          : {
              action: {
                label: tr('session.tui.importResume'),
                run: () => openResumePicker({ engine, projectId }),
              },
            }),
      }),
    [toast, projectId, engine],
  )

  const onChange = useCallback(
    async (next: TuiMode, restoring = false) => {
      if (!sessionId || busy) return
      if (next === 'terminal') {
        // 自动接回不看界面这边的灰态：标记已经取走了，不能切的原因让主进程报出来
        if (disabledReason && !restoring) return
        setBusy(true)
        try {
          if (needsNode) toast(tr('session.tui.downloadingNode'), { duration: 10_000 })
          await openTui(sessionId)
          void terminalState()
        } catch (err) {
          const reason = err instanceof Error ? err.message : String(err)
          // 自动接回失败：留在界面，说清是哪件事没成
          toast(restoring ? tr('session.tui.restoreFailed', { reason }) : reason)
        } finally {
          setBusy(false)
        }
        return
      }
      setBusy(true)
      try {
        const result = await closeTui(sessionId, false)
        if (result.mismatched) mismatch()
      } catch (err) {
        if (isTuiRunningError(err)) setConfirm(true)
        else toast(err instanceof Error ? err.message : String(err))
      } finally {
        setBusy(false)
      }
    },
    [sessionId, busy, disabledReason, needsNode, toast, mismatch, setConfirm],
  )

  useEffect(() => {
    if (!restore || restore !== sessionId) return
    setRestore(null)
    void onChange('terminal', true)
  }, [restore, sessionId, onChange])

  const forceClose = useCallback(() => {
    if (!sessionId) return
    setConfirm(false)
    setBusy(true)
    void closeTui(sessionId, true)
      .then(result => {
        if (result.mismatched) mismatch()
      })
      .catch(err => toast(err instanceof Error ? err.message : String(err)))
      .finally(() => setBusy(false))
  }, [sessionId, toast, mismatch, setConfirm])

  useEffect(() => {
    if (!sessionId || !visible || !main) return
    const onKey = (e: KeyboardEvent) => {
      const el = main.current
      if (!matchesAction('toggleTuiMode', e) || !el || !keyForConversation(el, e)) return
      if (disabledReason && mode === 'ui') return
      e.preventDefault()
      void onChange(mode === 'ui' ? 'terminal' : 'ui')
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [sessionId, visible, mode, disabledReason, onChange, main])

  if (!sessionId || !visible) return null
  return {
    mode,
    running: tuiTerminal?.status === 'running' || (isDemo && mode === 'terminal'),
    disabledReason,
    busy,
    confirm,
    setConfirm,
    onChange: mode => void onChange(mode),
    forceClose,
    terminalId,
    visible: true,
    needsNode,
  }
}
