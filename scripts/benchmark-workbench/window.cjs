// 只由 run.mjs 启动。窗口不抢焦点，主进程和 Chromium 都只使用合成数据。
const { app, session, ipcMain } = require('electron'),
  { join } = require('node:path'),
  { readFileSync } = require('node:fs')
const dest = process.env.TEST_ROOT
if (!dest || !process.env.PIXELSKY_CAPTURE || !process.env.PIXELSKY_USER_DATA) throw Error('请通过 run.mjs 运行')
const log = console.error
app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND')
process.on('uncaughtException', e => {
  log('startup error', e?.stack || String(e))
  app.exit(9)
})
process.on('unhandledRejection', e => log('promise', e?.stack || String(e)))
require('electron').dialog.showErrorBox = (...args) => log('dialog', args)
app.setPath('home', dest)
app.setPath('appData', process.env.APPDATA)
app.setPath('userData', process.env.PIXELSKY_USER_DATA)
app.setPath('sessionData', process.env.PIXELSKY_USER_DATA)
app.setPath('temp', process.env.TEMP)
app.setPath('documents', join(dest, 'Documents'))
app.setPath('downloads', join(dest, 'Downloads'))
app.setPath('crashDumps', process.env.TEMP)
const cfg = JSON.parse(readFileSync(join(dest, 'config.json'), 'utf8'))
const timeout = setTimeout(() => {
  log('deadline')
  app.exit(4)
}, 130000)
global.fetch = () => Promise.reject(new Error('isolated offline test'))
app.whenReady().then(() => {
  session.defaultSession.webRequest.onBeforeRequest(
    { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
    (_, cb) => cb({ cancel: true }),
  )
})
global.runWorkBench = async win => {
  try {
    const wc = win.webContents
    wc.on('render-process-gone', (_, det) => {
      log('renderer gone', det)
      app.exit(6)
    })
    wc.on('console-message', event => {
      if (event.level === 'error') log('renderer error', event.message.slice(0, 250))
    })
    if (cfg.mode === 'remount') {
      ipcMain.removeHandler('log:sample')
      ipcMain.handle('log:sample', () => ({ freeMb: 1536 }))
    }
    let sends = 0
    ipcMain.removeHandler('engine:send')
    ipcMain.handle('engine:send', () => {
      sends++
      throw Error('test forbids send')
    })
    await new Promise(r => wc.once('did-finish-load', r))
    await require('./scenario.cjs')({ win, wc, cfg, log, getSends: () => sends })
    log('finished', { sends, focused: win.isFocused(), visible: win.isVisible() })
    clearTimeout(timeout)
    app.exit(sends === 0 ? 0 : 8)
  } catch (e) {
    log('fatal', e?.stack || String(e))
    app.exit(5)
  }
}
require(cfg.main)
