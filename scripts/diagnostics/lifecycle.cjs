// --smoke 专用。点真实设置开关，走主窗重载、关设置窗及 Electron 睡眠事件，不改变系统电源状态。
const { app, powerMonitor } = require('electron')
const assert = require('node:assert/strict')
const { once } = require('node:events')
const { setTimeout: wait } = require('node:timers/promises')

module.exports = async win => {
  const main = code => win.webContents.executeJavaScript(code)
  const state = () => main('window.pixelsky.log.profile()')
  const until = async (check, message) => {
    for (let i = 0; i < 120; i++) {
      if (await check()) return
      await wait(100)
    }
    throw new Error(message)
  }
  const created = once(app, 'browser-window-created')
  await main("window.pixelsky.settingsWindow.open('logs')")
  const [, settings] = await created
  const run = code => settings.webContents.executeJavaScript(code)
  const toggle = `document.querySelector('[role=switch][aria-label="性能采样"],[role=switch][aria-label="Performance sampling"]')`
  const checked = () => run(`${toggle}?.getAttribute("aria-checked")`)
  await until(async () => (await checked()) === 'false', '设置窗口未显示性能采样开关')
  await run(`${toggle}.click()`)
  await until(async () => (await checked()) === 'true', '无法开启采样')
  const start = await state()
  assert(start.until > Date.now() && !start.paused)
  const backgrounds = []
  for (const theme of ['light', 'dark']) {
    await run(`document.documentElement.dataset.theme = "${theme}"`)
    await wait(300)
    backgrounds.push(await run(`getComputedStyle(${toggle}).backgroundColor`))
    assert(
      await run(`(() => {const el=${toggle}, r=el.getBoundingClientRect()
      return !!r.width && !!r.height && el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))})()`),
    )
  }
  assert.notEqual(...backgrounds)
  const reloaded = once(win.webContents, 'did-finish-load')
  win.webContents.reload()
  await reloaded
  await until(() => main("!!document.querySelector('[data-search-session]')"), '主窗口重载未恢复')
  assert.deepEqual(await state(), start)
  powerMonitor.emit('suspend')
  const suspended = await state()
  assert(suspended.paused && suspended.revision > start.revision)
  powerMonitor.emit('resume')
  const resumed = await state()
  assert(!resumed.paused && resumed.until === start.until && resumed.revision > suspended.revision)
  await run(`${toggle}.click()`)
  await until(async () => !(await state()).until && (await checked()) === 'false', '两窗口未同步停止')
  await main('window.pixelsky.log.profile(true)')
  await until(async () => (await checked()) === 'true', '设置窗口未同步开启')
  const closed = once(settings, 'closed')
  settings.close()
  await closed
  assert((await state()).until > Date.now())
  await main('window.pixelsky.log.profile(false)')
  const reports = await main(`window.pixelsky.log.read({limit:1000}).then(rows=>rows
    .filter(e=>e.message==='performance-renderer' && e.fields.revision===${start.revision})
    .map(e=>[e.fields.role,e.fields.generation]))`)
  assert(reports.some(([role]) => role === 'settings'))
  assert(reports.some(([role]) => role === 'main'))
  return { backgrounds, reports, reload: true, simulatedSuspend: true, close: true, stopped: !(await state()).until }
}
