import { expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '' }, BrowserWindow: {}, ipcMain: {} }))
const { Privacy, findLiveApp } = await import('./privacy')

it('空的修改只返回现在的状态：不保存、不广播', () => {
  const save = vi.fn()
  const p = new Privacy(undefined, save)
  p.seen('OBS')
  save.mockClear()
  expect(p.set({}).on).toBe(true)
  expect(save).not.toHaveBeenCalled()
})

it('认直播软件：tasklist 和 ps 两种输出，别的程序不认', () => {
  expect(findLiveApp('"explorer.exe","1"\r\n"obs64.exe","2","Console"\r\n')).toBe('OBS')
  expect(findLiveApp('/sbin/launchd\n/Applications/OBS.app/Contents/MacOS/OBS\n')).toBe('OBS')
  expect(findLiveApp('"直播伴侣.exe","3"')).toBe('抖音直播伴侣')
  expect(findLiveApp('"obsidian.exe","1"\r\n"constructor","2"\r\n"Teams.exe","3"')).toBe(null)
})

it('检测到就打开并提示；退出只提醒，不自动关', () => {
  const p = new Privacy(undefined, () => {})
  p.seen('OBS')
  expect(p.state).toMatchObject({ on: true, live: 'OBS', notice: { kind: 'found' } })
  p.set({ notice: null })
  p.seen(null)
  expect(p.state).toMatchObject({ on: true, live: null, notice: { kind: 'gone', app: 'OBS' } })
})

it('用户关掉后，同一次直播里不再自动打开；下一次直播照样打开', () => {
  const p = new Privacy(undefined, () => {})
  p.seen('OBS')
  p.set({ on: false })
  p.seen('OBS')
  expect(p.state.on).toBe(false)
  p.seen(null)
  expect(p.state.notice).toBe(null)
  p.seen('OBS')
  expect(p.state.on).toBe(true)
})

it('关了自动打开：检测到也不开；手动开着时检测到不提示', () => {
  const off = new Privacy({ auto: false }, () => {})
  off.seen('OBS')
  expect(off.state).toMatchObject({ on: false, notice: null })
  const manual = new Privacy({ on: true }, () => {})
  manual.seen('OBS')
  expect(manual.state).toMatchObject({ on: true, notice: null })
})

it('放行不保存，关掉再打开就失效；开着状态和逐项选择会保存', () => {
  let saved: unknown
  const p = new Privacy(undefined, v => (saved = v))
  p.set({ on: true, hide: { path: false } })
  p.set({ allow: { terminal: true } })
  expect(p.state.allow.terminal).toBe(true)
  p.set({ on: false })
  p.set({ on: true })
  expect(p.state.allow.terminal).toBe(false)
  const again = new Privacy(saved, () => {})
  expect([again.state.on, again.state.hide.path, again.state.allow.terminal]).toEqual([true, false, false])
})
