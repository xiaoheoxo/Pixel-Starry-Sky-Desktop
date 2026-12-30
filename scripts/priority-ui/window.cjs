const { app, BrowserWindow } = require('electron')
app
  .whenReady()
  .then(async () => {
    const win = new BrowserWindow({
      width: 1280,
      height: 900,
      show: false,
      webPreferences: { backgroundThrottling: false },
    })
    win.webContents.on('console-message', details => {
      if (details.level === 'error') console.error(details.message)
    })
    await win.loadFile(process.argv.at(-1))
    const checks = await win.webContents.executeJavaScript('window.runPriorityChecks()')
    console.log(JSON.stringify(checks, null, 2))
    app.exit(checks.every(c => c.passed) ? 0 : 1)
  })
  .catch(e => {
    console.error(e)
    app.exit(1)
  })
