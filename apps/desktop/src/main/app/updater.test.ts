// 「重启以更新」：先走正常退出，退出流程最后才打开安装程序（审查报告 2026-10-14 第 3 条）
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const quit = vi.fn()
const quitAndInstall = vi.fn()
const listeners = new Map<string, (...args: unknown[]) => void>()
const handlers = new Map<string, (...args: unknown[]) => unknown>()

vi.mock('electron', () => ({
  app: { isPackaged: true, quit, getPath: () => '' },
  shell: { openExternal: vi.fn() },
}))
const autoUpdater = vi.hoisted(() => ({}) as { autoInstallOnAppQuit?: boolean })
vi.mock('electron-updater', () => ({
  autoUpdater: Object.assign(autoUpdater, {
    on: (name: string, fn: (...args: unknown[]) => void) => listeners.set(name, fn),
    setFeedURL: vi.fn(),
    checkForUpdates: () => Promise.resolve(),
    quitAndInstall,
  }),
}))
vi.mock('../ipc/guard', () => ({
  handle: (name: string, fn: (...args: unknown[]) => unknown) => handlers.set(name, fn),
}))
vi.mock('./info', () => ({ channel: () => 'setup', REPO_URL: 'https://github.com/o/r' }))

const { cancelPendingInstall, forgetStaleInstall, initUpdater, rearmPendingInstall, runPendingInstall } = await import(
  './updater'
)

beforeEach(() => {
  vi.useFakeTimers()
  quit.mockClear()
  quitAndInstall.mockClear()
  cancelPendingInstall()
  initUpdater({ events: { broadcast: () => {} } } as never)
  listeners.get('update-downloaded')!({ version: '9.9.9', releaseNotes: '' })
})
afterEach(() => {
  vi.useRealTimers()
})

describe('重启以更新', () => {
  it('点按钮只发起退出，不马上打开安装程序；退出流程最后才打开一次', () => {
    handlers.get('update:install')!()
    vi.advanceTimersByTime(200)
    expect(quit).toHaveBeenCalledTimes(1)
    expect(quitAndInstall).not.toHaveBeenCalled()
    runPendingInstall()
    expect(quitAndInstall).toHaveBeenCalledWith(false, true)
    runPendingInstall()
    expect(quitAndInstall).toHaveBeenCalledTimes(1)
  })
  it('没点过按钮的普通退出：不打开安装程序，也不交给 electron-updater 静默安装', () => {
    expect(autoUpdater.autoInstallOnAppQuit).toBe(false)
    runPendingInstall()
    expect(quitAndInstall).not.toHaveBeenCalled()
  })
  it('退出被拦下（选了返回保存）超过等待时间：之后的退出不再打开安装程序', () => {
    handlers.get('update:install')!()
    vi.advanceTimersByTime(16_000)
    runPendingInstall()
    expect(quitAndInstall).not.toHaveBeenCalled()
  })
  it('确认框开得比等待时间久、最后确认了退出：接着打开安装程序（装完会重新打开）', () => {
    handlers.get('update:install')!()
    vi.advanceTimersByTime(16_000)
    rearmPendingInstall()
    runPendingInstall()
    expect(quitAndInstall).toHaveBeenCalledWith(false, true)
  })
  it('第 12 秒才确认退出、关终端时过了第 15 秒：照样打开安装程序', () => {
    handlers.get('update:install')!()
    vi.advanceTimersByTime(12_000)
    rearmPendingInstall()
    vi.advanceTimersByTime(5_000)
    runPendingInstall()
    expect(quitAndInstall).toHaveBeenCalledWith(false, true)
  })
  it('确认框里选了返回：之后再确认别的退出也不打开安装程序', () => {
    handlers.get('update:install')!()
    cancelPendingInstall()
    rearmPendingInstall()
    runPendingInstall()
    expect(quitAndInstall).not.toHaveBeenCalled()
  })
  it('被「返回保存」拦下后，再从托盘 / 菜单退出：不接着装、不重启', () => {
    handlers.get('update:install')!()
    forgetStaleInstall() // 按钮发起的那次退出：保留
    vi.advanceTimersByTime(16_000)
    forgetStaleInstall() // 之后新的一次退出
    rearmPendingInstall()
    runPendingInstall()
    expect(quitAndInstall).not.toHaveBeenCalled()
  })
  it('按钮发起的退出里确认框开得久：新退出开始时记下的仍算数', () => {
    handlers.get('update:install')!()
    forgetStaleInstall()
    vi.advanceTimersByTime(16_000)
    rearmPendingInstall()
    runPendingInstall()
    expect(quitAndInstall).toHaveBeenCalledWith(false, true)
  })
  it('没点过按钮：退出流程里的确认不会凭空装更新', () => {
    rearmPendingInstall()
    runPendingInstall()
    expect(quitAndInstall).not.toHaveBeenCalled()
  })
})
