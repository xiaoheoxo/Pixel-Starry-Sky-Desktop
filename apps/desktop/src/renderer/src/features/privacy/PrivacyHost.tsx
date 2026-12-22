// 直播隐私模式：每个窗口挂一个（docs/ui/stream-privacy.md）。快捷键、右下角提示，并把已知的私密文字登记给遮挡器
import { useEffect } from 'react'
import { togglePrivacy, useHidden } from '@/ui/privacy/store'
import { setKnown } from '@/ui/privacy/veil'
import { useAccount } from '@/features/account/useAccount'
import { useEngineState } from '@/features/engine/store'
import { TOGGLE_PRIVACY } from '@/features/layout/shortcuts'
import { useMachines } from '@/features/machines/store'
import { usePaneState } from '@/features/panes/store'
import { leaves } from '@/features/panes/tree'
import { useDots } from '@/features/dot/store'
import { PrivacyNotice } from './PrivacyMenu'

/** 太短的名称不登记：一个字的到处都是 */
const names = (list: readonly (string | null | undefined)[]): string[] => [
  ...new Set(list.map(s => s?.trim() ?? '').filter(s => s.length > 1)),
]

export function PrivacyHost() {
  const { user, account, balanceText } = useAccount()
  const dots = useDots()
  useEffect(() => {
    setKnown('account', {
      topic: 'account',
      // 余额为 0、读不到时不登记：和别处的「$0.00」分不开
      anywhere: balanceText && account?.balance ? [balanceText] : [],
      exact: names([user?.name, ...dots.entries.map(e => e.accountName)]),
    })
  }, [user?.name, account?.balance, balanceText, dots.entries])

  const { machines } = useMachines()
  useEffect(() => {
    const remote = machines.filter(m => m.kind !== 'wsl' && m.id !== 'local' && m.host)
    setKnown('host', {
      topic: 'host',
      anywhere: names([...remote.map(m => `${m.username}@${m.host}`), ...remote.map(m => m.host)]),
      exact: names(remote.map(m => m.name)),
    })
  }, [machines])

  // 按下就生效：终端、输入框、弹窗里也要能马上藏，所以在最外层先接住
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.repeat || !TOGGLE_PRIVACY.match(e)) return
      e.preventDefault()
      e.stopPropagation()
      togglePrivacy()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])

  const titles = useHidden('titles')
  return (
    <>
      <PrivacyNotice />
      {titles && <KnownTitles />}
    </>
  )
}

/** 严格档才挂：别的对话、项目的名称。每个窗格正开着的对话和它的项目照常显示 */
function KnownTitles() {
  const active = usePaneState(s =>
    leaves(s.layout.root)
      .map(l => l.active ?? '')
      .join('\n'),
  )
  const sessions = useEngineState(s => s.sessions)
  const projects = useEngineState(s => s.projects)
  const currentProject = useEngineState(s => s.currentProjectId)
  useEffect(() => {
    const open = new Set(active.split('\n'))
    const shown = sessions.filter(s => open.has(s.record.id))
    const keep = new Set([currentProject, ...shown.map(s => s.record.projectId)])
    const visible = new Set([
      ...shown.map(s => s.record.title.trim()),
      ...projects.filter(p => keep.has(p.id)).map(p => p.name.trim()),
    ])
    setKnown('titles', {
      topic: 'titles',
      exact: names([...sessions.map(s => s.record.title), ...projects.map(p => p.name)]).filter(n => !visible.has(n)),
    })
  }, [active, sessions, projects, currentProject])
  return null
}
