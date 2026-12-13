// 设置 › 模型与额度 › 模型被换掉时（docs/ui/feature-gaps-batch3.md §3）：提醒（默认）/ 直接停下这一轮 / 不管
import { useState } from 'react'
import type { ModelSwapMode } from '@pixelsky/protocol'
import { Segmented, type SegmentedOption } from '@/ui'
import { bridge, useEngineState } from '@/features/engine'
import { isDemo } from '@/data'
import { useI18n } from '@/i18n/I18nProvider'
import { tr, translateMessage } from '@/i18n/core'
import { SettingGroup, SettingRow } from '../SettingRow'

const OPTIONS: Array<SegmentedOption<ModelSwapMode>> = (['notice', 'stop', 'off'] as const).map(value => ({
  value,
  get label() {
    return tr(`modelSwap.setting.${value}`)
  },
}))

export function ModelSwapSetting() {
  useI18n()
  const saved = useEngineState(s => s.modelSwap)
  // 演示模式没有主进程：只在页面里切换
  const [demoValue, setDemoValue] = useState<ModelSwapMode>('notice')
  const [error, setError] = useState<string | null>(null)
  const value = isDemo ? demoValue : saved
  const change = (mode: ModelSwapMode): void => {
    setError(null)
    if (isDemo) return setDemoValue(mode)
    void bridge?.setModelSwap?.(mode).catch((e: unknown) => setError((e as Error).message))
  }
  return (
    <SettingGroup className="mt-6">
      <SettingRow
        title={tr('modelSwap.setting.title')}
        description={error ? translateMessage(error) : tr('modelSwap.setting.hint')}
        control={
          <Segmented
            size="sm"
            label={tr('modelSwap.setting.title')}
            options={OPTIONS}
            value={value}
            onChange={change}
          />
        }
      />
    </SettingGroup>
  )
}
