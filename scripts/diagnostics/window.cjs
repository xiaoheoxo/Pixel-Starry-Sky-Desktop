// 仅由 check.mjs 以独立 userData 启动。观察真实窗口、主进程、preload 和 IPC，所有输入均为合成输入。
const assert = require('node:assert/strict')
const { app } = require('electron')
const { writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { once } = require('node:events')
const { setTimeout: wait } = require('node:timers/promises')
const config = JSON.parse(process.argv.at(-1))
const { setting, id, duration } = config
app.setPath('appData', process.env.APPDATA)
app.setPath('home', process.env.HOME)
const output = { electron: process.versions.electron, scenarios: [] }
const say = text => process.stdout.write(text + '\n')
const fail = err => {
  process.stderr.write(String(err.stack || err) + '\n')
  app.exit(1)
}
app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND')
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
app.commandLine.appendSwitch('disable-renderer-backgrounding')

// 观察固定频率的合成输入及下一次帧回调，不发送模型请求。
function observe(stream) {
  const frames = [],
    inputs = [],
    trips = []
  const field = document.querySelector('.composer-shell textarea, .composer-shell [contenteditable=true]')
  if (!field || !document.querySelector('[data-search-session]')) throw new Error('工作台未就绪')
  let frame,
    last,
    active = true
  function next(at) {
    if (last !== undefined) frames.push(at - last)
    last = at
    frame = requestAnimationFrame(next)
  }
  frame = requestAnimationFrame(next)
  const tick = stream
    ? setInterval(async () => {
        const e = new CompositionEvent('compositionupdate', { bubbles: true, data: '合成输入' })
        field.dispatchEvent(e)
        requestAnimationFrame(() => {
          if (active) inputs.push(performance.now() - e.timeStamp)
        })
        const start = performance.now()
        await window.pixelsky.engine.idleRelease()
        if (active) trips.push(performance.now() - start)
      }, 100)
    : undefined
  const summary = a => {
    if (!a.length) return { count: 0 }
    a.sort((a, b) => a - b)
    const p = q => Math.round(a[Math.ceil(a.length * q) - 1] * 100) / 100
    return { count: a.length, p50: p(0.5), p95: p(0.95), ...(a.length >= 1000 ? { p99: p(0.99) } : {}), max: p(1) }
  }
  window.stopTrace = () => {
    active = false
    clearInterval(tick)
    cancelAnimationFrame(frame)
    return {
      frames: summary(frames),
      input: summary(inputs),
      ipc: summary(trips),
      hidden: document.hidden,
      heapMiB: Math.round(performance.memory.usedJSHeapSize / 1048576),
    }
  }
}

async function test(win) {
  const wc = win.webContents
  const evaluate = expression => wc.executeJavaScript(expression)
  const root = { type: 'leaf', id: 'p0', tabs: [id], active: id }
  await evaluate(`localStorage.setItem('pixelsky.panes',${JSON.stringify(JSON.stringify({ v: 1, root, focused: 'p0' }))});
    localStorage.setItem('pixelsky.first-launch.v1','done');
    localStorage.setItem('pixelsky.workbench-tour.v1','done');
    localStorage.setItem('pixelsky.switchTiming','${setting === 'off' ? 'off' : 'on'}');true`)
  const loaded = once(wc, 'did-finish-load')
  wc.reload()
  await loaded
  for (let i = 0; i < 150; i++) {
    if (await evaluate("!!document.querySelector('[data-search-session]')")) break
    await wait(100)
  }
  await wait(1500)
  const ready = await evaluate(`({session:document.querySelector('[data-search-session]')?.dataset.searchSession,
    inputs:[...document.querySelectorAll('textarea,[contenteditable=true]')].map(x=>[x.tagName,!!x.closest('.composer-shell')]),
    bridge:typeof window.pixelsky?.log?.profile,hidden:document.hidden})`)
  assert.equal(ready.session, id, JSON.stringify(ready))
  assert.equal(ready.bridge, 'function')
  assert.equal(ready.hidden, false)
  let seq = 10000
  const send = event => wc.send('engine:event', { kind: 'session', sessionId: id, seq: ++seq, event })
  for (const scenario of ['idle', 'stream']) {
    const stream = scenario === 'stream'
    say(setting + ' ' + scenario + ' ' + new Date().toISOString())
    if (stream)
      send({ type: 'item_started', item: { id: 'stream', kind: 'assistant', status: 'running', text: '合成增量' } })
    if (setting === 'profile') await evaluate('window.pixelsky.log.profile(true)')
    await evaluate(`(${observe.toString()})(${stream})`)
    let count = 0
    const started = performance.now()
    const push = () => {
      const target = Math.min(duration / 10, Math.floor((performance.now() - started) / 10))
      while (count < target) {
        count++
        if (count > 1 && count % 500 === 1)
          send({ type: 'item_started', item: { id: 'stream', kind: 'assistant', status: 'running', text: '合成增量' } })
        send({ type: 'item_delta', itemId: 'stream', field: 'text', delta: '字' })
      }
    }
    const flow = stream ? setInterval(push, 10) : undefined
    const cpu = []
    app.getAppMetrics()
    while (performance.now() - started < duration) {
      await wait(Math.min(2000, Math.max(1, duration - (performance.now() - started))))
      cpu.push(app.getAppMetrics().reduce((n, m) => n + m.cpu.percentCPUUsage, 0))
    }
    clearInterval(flow)
    if (stream) push()
    const sample = await evaluate('window.stopTrace()')
    assert(sample.frames.count > 0 && !sample.hidden)
    if (stream) {
      assert(sample.input.count && sample.ipc.count)
      const expected = ((count - 1) % 500) + 1
      const readLength = () =>
        evaluate("document.querySelector('[data-search-item=stream]')?.textContent.match(/字/g)?.length || 0")
      for (let retry = 0; retry < 80 && (await readLength()) !== expected; retry++) await wait(25)
      assert.equal(await readLength(), expected, '流式正文必须到达真实渲染节点')
    }
    if (setting === 'profile') await evaluate('window.pixelsky.log.profile(false)')
    const cpuPercent = Math.round((cpu.reduce((a, b) => a + b, 0) / cpu.length) * 1000) / 1000
    output.scenarios.push({ scenario, count, cpuPercent, cpu, ...sample })
    await wait(400)
  }
  output.reports = await evaluate(
    `window.pixelsky.log.read({limit:1000}).then(rows=>rows.filter(e=>['performance-renderer','performance-main'].includes(e.message)).map(e=>({kind:e.message,fields:e.fields})))`,
  )
  if (setting === 'profile') {
    assert(output.reports.some(r => r.kind === 'performance-renderer' && r.fields.compositionToFrameMs?.count > 0))
    assert(output.reports.some(r => r.kind === 'performance-main' && r.fields.ipc?.engineMs?.count > 0))
    assert(!JSON.stringify(output.reports).includes('合成输入'))
  } else assert.equal(output.reports.length, 0)
  if (config.smoke && setting === 'profile') output.lifecycle = await require('./lifecycle.cjs')(win)
  writeFileSync(config.result, JSON.stringify(output))
  app.quit()
}

let started = false
app.on('browser-window-created', (_event, win) => {
  win.setSkipTaskbar(true)
  if (config.smoke) win.focus = () => {}
  win.webContents.setBackgroundThrottling(false)
  win.show = () => {
    win.setPosition(-8000, -8000)
    win.showInactive()
  }
  win.webContents.once('did-finish-load', () => {
    if (started || !win.webContents.getURL().includes('/renderer/index.html')) return
    started = true
    test(win).catch(fail)
  })
})
setTimeout(() => fail(new Error('工作台采样超时')), duration * 2 + 90000).unref()
try {
  require(join(config.out, 'main/index.js'))
} catch (error) {
  fail(error)
}
