// 设置 › 项目「PR 检查没过时自动让 AI 修」（docs/ui/feature-gaps-batch2.md §4）：默认关。
// 开关存在主进程（PR 只查本机对话），值跟着 sessionStatus 的推送走；设置弹窗和独立设置窗口同时开着也一致
import { useRef, useState } from 'react'
import { useToast } from '@/ui'
import { useI18n } from '@/i18n/I18nProvider'
import { tr, translateMessage } from '@/i18n/core'
import { cleanIpcError } from '@/features/account/useStore'
import { useSessionStatusValue } from '@/features/sidebar/useSessionStatus'
import { SettingGroup, SettingRow, Toggle } from '../SettingRow'

export function PrAutofixSettings() {
  useI18n()
  const toast = useToast()
  const api = window.pixelsky?.sessionStatus
  const enabled = useSessionStatusValue(s => s.autofix?.enabled ?? false)
  // 点了还没存上时先显示点的那个；连点两次只认最后一次的结果
  const [pending, setPending] = useState<boolean | null>(null)
  const request = useRef(0)
  if (!api) return null
  const change = (next: boolean): void => {
    const n = ++request.current
    setPending(next)
    void api
      .setAutofix({ enabled: next })
      .catch((e: unknown) => {
        if (n === request.current)
          toast(tr('prAutofix.saveFailed', { error: translateMessage(cleanIpcError(e, String(e))) }))
      })
      .finally(() => n === request.current && setPending(null))
  }
  return (
    <SettingGroup className="mb-6">
      <SettingRow
        title={tr('prAutofix.setting')}
        description={tr('prAutofix.settingDesc')}
        control={<Toggle label={tr('prAutofix.setting')} checked={pending ?? enabled} onChange={change} />}
      />
    </SettingGroup>
  )
}
