// 会话的「⋯」菜单（终端界面、命令面板、交给手机、打开方式）：顶栏标题旁那个和顶栏里每个窗格那组的共用
// （docs/ui/titlebar-tabs.md 第 2 项）
import { Keyboard, MessageSquare, Smartphone, SquareArrowOutUpRight } from 'lucide-react'
import { useMemo, useState } from 'react'
import { viaGateway } from '@pixelsky/protocol'
import { useToast } from '@/ui'
import type { MenuAction } from '@/ui/ActionMenu'
import { COMMAND_PALETTE, TOGGLE_TUI_MODE } from '@/features/layout/shortcuts'
import { useCommandPalette } from '@/features/commands/CommandPaletteProvider'
import { useOpenInActions } from '@/features/editor/OpenInButton'
import { useEngineState } from '@/features/engine/store'
import { machineOf } from '@/features/machines/store'
import { tr, type TranslationKey } from '@/i18n/core'

export interface TuiMenuState {
  mode: 'ui' | 'terminal'
  running?: boolean
  disabledReason?: string | null
  onChange: (mode: 'ui' | 'terminal') => void
}

/** 这个会话能不能交给手机（本机的 Codex 会话、有引擎会话号、不在终端里、不走网关） */
export function useCanHandoff(sessionId: string | null | undefined): boolean {
  const record = useEngineState(s => s.sessions.find(session => session.record.id === sessionId)?.record)
  return (
    !!sessionId &&
    machineOf(sessionId) === 'local' &&
    record?.engine === 'codex' &&
    !!record.engineSessionId &&
    !record.dot &&
    !viaGateway(record) &&
    !record.tui &&
    typeof window.pixelsky?.engine.handoffCodexToMobile === 'function'
  )
}

/** 「⋯」里的会话几项；openIn 为 true 时加「打开方式 ›」（有可选的编辑器才加） */
export function useSessionMenu(sessionId: string | null | undefined, tui: TuiMenuState | null, openIn: boolean) {
  const commands = useCommandPalette()
  const toast = useToast()
  const openInActions = useOpenInActions(openIn)
  const canHandoff = useCanHandoff(sessionId)
  const [handingOff, setHandingOff] = useState(false)
  const actions = useMemo((): MenuAction[] => {
    const list: MenuAction[] = []
    if (tui) {
      const disabledTitle = tui.disabledReason ? tr(tui.disabledReason as TranslationKey) : undefined
      list.push({
        label: tr('session.tui.toggle'),
        icon: Keyboard,
        hint: TOGGLE_TUI_MODE.label,
        children: [
          {
            label: tr('session.tui.ui'),
            icon: MessageSquare,
            checked: tui.mode === 'ui',
            disabled: tui.mode === 'ui',
            run: () => tui.onChange('ui'),
          },
          {
            label: tr('session.tui.terminal'),
            icon: Keyboard,
            checked: tui.mode === 'terminal',
            disabled: !!tui.disabledReason || tui.mode === 'terminal',
            title: tui.mode === 'terminal' ? undefined : disabledTitle,
            run: () => tui.onChange('terminal'),
          },
        ],
      })
    }
    list.push({
      label: tr('session.tui.commandPalette'),
      separator: !!tui,
      run: () => commands.open(),
      hint: COMMAND_PALETTE.label,
    })
    if (canHandoff && sessionId) {
      list.push({
        label: tr('session.mobileHandoff.action'),
        icon: Smartphone,
        disabled: handingOff,
        run: () => {
          setHandingOff(true)
          void window
            .pixelsky!.engine.handoffCodexToMobile(sessionId)
            .then(result => toast(tr(`session.mobileHandoff.${result}`)))
            .catch(() => toast(tr('session.mobileHandoff.failed')))
            .finally(() => setHandingOff(false))
        },
      })
    }
    if (openInActions.length > 0)
      list.push({ label: tr('sidebar.action.openIn'), icon: SquareArrowOutUpRight, children: openInActions })
    return list
  }, [tui, commands, openInActions, canHandoff, sessionId, handingOff, toast])
  return { actions, canHandoff, hasOpenIn: openInActions.length > 0 }
}
