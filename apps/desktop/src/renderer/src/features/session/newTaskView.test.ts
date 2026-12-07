// 新任务打开在终端：「新建任务」开的标签只在选了终端时记下，欢迎页只取一次（docs/ui/onboarding-guide.md §3）
import { afterEach, describe, expect, it } from 'vitest'
import { getNewTaskView, markTerminalStart, setNewTaskView, takeTerminalStart } from './newTaskView'

afterEach(() => setNewTaskView('chat'))

describe('新任务打开在', () => {
  it('默认对话界面：新标签不记', () => {
    expect(getNewTaskView()).toBe('chat')
    markTerminalStart('new-1')
    expect(takeTerminalStart('new-1')).toBe(false)
  })

  it('选终端：记下新标签，只取一次', () => {
    setNewTaskView('terminal')
    markTerminalStart('new-2')
    expect(takeTerminalStart('new-2')).toBe(true)
    expect(takeTerminalStart('new-2')).toBe(false)
    expect(takeTerminalStart('new-3')).toBe(false)
  })
})
