import { useI18n } from '@/i18n/I18nProvider'
import { tr } from '@/i18n/core'
import { Segmented } from '@/ui'
import { setNewTaskView, useNewTaskView, type NewTaskView } from '@/features/session/newTaskView'
import { SettingRow } from './SettingRow'

/** 设置 › 对话 › 输入框：新任务打开在对话界面还是终端（docs/ui/onboarding-guide.md §3） */
export function NewTaskViewSettings() {
  useI18n()
  const view = useNewTaskView()
  return (
    <SettingRow
      title={tr('newTaskView.title')}
      description={tr('newTaskView.hint')}
      control={
        <Segmented<NewTaskView>
          label={tr('newTaskView.title')}
          value={view}
          onChange={setNewTaskView}
          options={[
            { value: 'chat', label: tr('newTaskView.chat') },
            { value: 'terminal', label: tr('newTaskView.terminal') },
          ]}
        />
      }
    />
  )
}
