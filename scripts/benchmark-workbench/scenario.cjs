const { join } = require('node:path'),
  { writeFileSync } = require('node:fs')
// 真实的生产界面，无前台焦点。只在截图模式调用。
module.exports = async ({ win, wc, cfg, log, getSends }) => {
  win.setFocusable(false)
  win.setSkipTaskbar(true)
  win.setPosition(-6400, -6400)
  if (win.getBounds().x > -2000 || win.getBounds().y > -2000) throw Error('测试窗口无法移至屏幕外')
  win.showInactive()
  const js = (fn, ...args) => wc.executeJavaScript('(' + fn.toString() + ')(...' + JSON.stringify(args) + ')')
  const wait = ms => new Promise(r => setTimeout(r, ms)),
    { ids, mode, dest } = cfg
  const report = { electron: process.versions.electron, chrome: process.versions.chrome }
  const save = () => writeFileSync(join(dest, 'report.json'), JSON.stringify(report, null, 2))
  await wait(400)
  await js(({ layout, windowTurns, theme, scale, mode }) => {
    if (mode === 'background') localStorage.setItem('pixelsky.transcript.background', '1')
    for (const [key, value] of Object.entries({
      panes: layout,
      theme,
      fonts: { scale },
      'long-conversation': windowTurns,
      'first-launch.v1': 'done',
      'app-mode': 'chat',
      'olderFold.off': '1',
    }))
      localStorage.setItem('pixelsky.' + key, typeof value === 'string' ? value : JSON.stringify(value))
  }, cfg)
  const reloaded = new Promise(r => wc.once('did-finish-load', r))
  wc.reload()
  await reloaded
  await js(ids => {
    const q = selector => document.querySelector(selector)
    const tab = i => q('[data-tab-id="' + ids[i] + '"]')
    const stream = i => q('[data-search-session="' + ids[i] + '"]')
    const last = i => stream(i)?.querySelector('[data-search-item="stream"]')
    const editor = i => q('[data-composer-key="' + ids[i] + '"]')
    const active = i => !!(last(i)?.isConnected && !last(i)?.closest('[inert]') && editor(i)?.isConnected)
    // 和应用使用相同的帧后任务口径。达到下一帧可绘制时不一定已经呈现在物理屏幕。
    const raf = () => new Promise(r => requestAnimationFrame(t => r(t)))
    const paint = () => new Promise(r => requestAnimationFrame(() => setTimeout(() => r(performance.now()), 0)))
    const delay = ms => new Promise(r => setTimeout(r, ms))
    const until = async fn => {
      const start = performance.now()
      while (!fn()) {
        await raf()
        if (performance.now() - start > 18000) throw Error('会话未加载')
      }
    }
    const open = async i => {
      const t = performance.now()
      tab(i).click()
      await Promise.resolve()
      await until(() => active(i))
      const ready = performance.now()
      const done = await paint()
      return { ready: ready - t, frame: done - t }
    }
    const mounted = () => ids.map((id, i) => (last(i) ? (active(i) ? 'shown' : 'kept') : 'absent'))
    const mark = i => {
      const s = stream(i)
      return {
        top: s.scrollTop,
        total: s.scrollHeight,
        view: s.clientHeight,
        gap: s.scrollHeight - s.scrollTop - s.clientHeight,
        rows: s.querySelectorAll('[data-search-item]').length,
        hidden: s.querySelector('[data-transcript-hidden]')?.dataset.hiddenTurns,
      }
    }
    const focus = (i = 0) => {
      const e = editor(i)
      e.focus()
      const sel = getSelection()
      sel.selectAllChildren(e)
      sel.collapseToEnd()
      return e
    }
    const rates = arr => {
      const sorted = [...arr].sort((a, b) => a - b)
      return {
        n: arr.length,
        p50: sorted[Math.ceil(arr.length * 0.5) - 1],
        p95: sorted[Math.ceil(arr.length * 0.95) - 1],
        max: sorted.at(-1),
      }
    }
    const input = async count => {
      const e = focus(0),
        first = e.innerText.trim(),
        raw = [],
        errors = [],
        trusted = []
      const rec = ev => trusted.push(ev.isTrusted)
      e.addEventListener('input', rec, true)
      const selection = () => {
        const s = getSelection()
        return e.contains(s?.anchorNode) && s.isCollapsed && document.activeElement === e
      }
      for (let i = 0; i < count + 10; i++) {
        const start = performance.now()
        const inserted = document.execCommand('insertText', false, '字')
        const frame = await paint()
        if (i >= 10) raw.push(frame - start)
        if (!inserted || !selection() || e.innerText.trim() !== first + '字'.repeat(i + 1)) errors.push(i)
      }
      e.removeEventListener('input', rec, true)
      return {
        raw,
        stats: rates(raw),
        errors,
        trusted: trusted.filter(Boolean).length,
        startLength: first.length,
        lastLength: e.innerText.trim().length,
      }
    }
    Object.assign(window, {
      qaTest: {
        q,
        tab,
        stream,
        last,
        editor,
        active,
        raf,
        paint,
        delay,
        until,
        open,
        mounted,
        mark,
        focus,
        rates,
        input,
      },
    })
  }, ids)
  report.environment = await js(async split => {
    const { until, active, mark, paint, mounted } = qaTest
    await until(() => active(0) && (!split || active(4)))
    await paint()
    await paint()
    return {
      dpr: devicePixelRatio,
      w: innerWidth,
      h: innerHeight,
      visibility: document.visibilityState,
      theme: document.documentElement.dataset.theme,
      scale: document.documentElement.style.getPropertyValue('--font-scale'),
      mounted: mounted(),
      mark: mark(0),
    }
  }, cfg.shape === 'split')
  // 晚加载的字体和 Markdown 会改变高度，另记一次稳定后的底部间距。
  await wait(1200)
  report.environment.settled = await js(() => qaTest.mark(0))
  log('env', report.environment)
  const split = cfg.shape === 'split',
    count = mode === 'smoke' ? 12 : 100
  // 第一次内存采样在 5 秒后，等实际保活数生效。内存不足时如实记为缺少样本。
  if (split) await wait(5200)
  const path = split ? [1, 2, 3, 0, 5, 6, 4] : [1, 0]
  report.prime = await js(async path => {
    const { open, delay, mounted } = qaTest
    const result = []
    for (const i of path) {
      result.push(await open(i))
      await delay(80)
    }
    return { result, mounted: mounted() }
  }, path)
  await wait(270)
  log('prime', report.prime)
  save()
  const cdp = wc.debugger
  cdp.attach('1.3')
  await cdp.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true })
  // 组合输入通过 Chromium 的编辑命令合成。保留键码 229 的回车和选区检查。
  const compose = async () => {
    const initial = await js(() => {
      const el = qaTest.editor(0)
      el.focus()
      window.ime = []
      for (const type of ['compositionstart', 'compositionupdate', 'compositionend', 'input', 'keydown'])
        el.addEventListener(
          type,
          ev => {
            if (ime.length < 20) ime.push([ev.type, ev.isTrusted, ev.isComposing, ev.keyCode])
          },
          { capture: true },
        )
      return el.querySelector('.cm-placeholder') ? '' : el.innerText.trim()
    })
    await wait(125)
    await cdp.sendCommand('Input.imeSetComposition', { text: 'pin', selectionStart: 3, selectionEnd: 3 })
    await wait(75)
    await cdp.sendCommand('Input.imeSetComposition', { text: '拼', selectionStart: 1, selectionEnd: 1 })
    await wait(75)
    await cdp.sendCommand('Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key: 'Enter',
      code: 'Enter',
      windowsVirtualKeyCode: 229,
      nativeVirtualKeyCode: 229,
    })
    await cdp.sendCommand('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'Enter',
      code: 'Enter',
      windowsVirtualKeyCode: 229,
      nativeVirtualKeyCode: 229,
    })
    await cdp.sendCommand('Input.insertText', { text: '拼' })
    await wait(90)
    return js(initial => {
      const el = qaTest.editor(0),
        s = getSelection()
      return {
        before: initial.length,
        after: el.innerText.trim().length,
        textOk: el.innerText.trim() === initial + '拼',
        selected: el.contains(s?.anchorNode) && s.isCollapsed,
        active: document.activeElement === el,
        ime: window.ime,
      }
    }, initial)
  }
  report.ime = await compose()
  log('ime', report.ime)
  report.idle = await js(n => qaTest.input(n), count)
  log('idle', report.idle.stats, report.idle.errors.slice(0, 3))
  save()
  const send = (i, event) => wc.send('engine:event', { kind: 'session', sessionId: ids[i], seq: seq[i]++, event })
  const seq = ids.map(() => 100)
  for (let i = 0; i < ids.length; i++) {
    send(i, { type: 'turn_started', turnId: 'current' })
    send(i, { type: 'status', state: 'running' })
    send(i, { type: 'item_started', item: { kind: 'assistant', id: 'stream', status: 'running', text: '开始' } })
  }
  await wait(190)
  report.before = await js(n => {
    window.changes = Array(n).fill(0)
    window.observers = []
    const { last, mounted } = qaTest
    for (let i = 0; i < n; i++) {
      const el = last(i)
      if (!el) continue
      const mo = new MutationObserver(() => changes[i]++)
      mo.observe(el, { subtree: true, characterData: true, childList: true })
      observers.push(mo)
    }
    return { mounted: mounted(), lengths: changes.map((_, i) => last(i)?.textContent.length) }
  }, ids.length)
  // 每个标签每秒 100 条，按经过时间补齐计时器抖动，报告实际发送数。
  let pulses = 0
  const t0 = performance.now()
  const timer = setInterval(() => {
    const target = Math.floor((performance.now() - t0) / 10)
    while (pulses < target) {
      pulses++
      for (let i = 0; i < ids.length; i++) send(i, { type: 'item_delta', itemId: 'stream', field: 'text', delta: '流' })
    }
  }, 5)
  try {
    report.stream = await js(n => qaTest.input(n), count)
  } finally {
    clearInterval(timer)
  }
  report.pulses = { pulses, sessions: ids.length, duration: performance.now() - t0 }
  await wait(300)
  report.during = await js(() => {
    observers.forEach(o => o.disconnect())
    const { last, mounted, mark } = qaTest
    return {
      mounted: mounted(),
      changes,
      lengths: changes.map((_, i) => last(i)?.textContent.split('流').length - 1),
      mark: mark(0),
    }
  })
  log('stream', report.stream.stats, report.stream.errors.slice(0, 3), report.pulses, report.during)
  save()
  report.reveal = await js(async path => {
    const { open, last, paint, mounted } = qaTest,
      results = []
    for (const i of path) {
      const timing = await open(i)
      await paint()
      results.push({ i, n: last(i)?.textContent.split('流').length - 1, timing })
    }
    return { results, mounted: mounted() }
  }, path)
  for (let i = 0; i < ids.length; i++) {
    send(i, {
      type: 'item_completed',
      item: { id: 'stream', kind: 'assistant', text: '最终结果' + i + '。' + '流'.repeat(pulses), status: 'completed' },
    })
    send(i, { type: 'turn_completed', outcome: 'completed' })
    send(i, { type: 'status', state: 'idle' })
  }
  await wait(300)
  report.final = await js(async path => {
    const { open, last, mounted, mark } = qaTest,
      result = []
    for (const i of path) {
      await open(i)
      await qaTest.delay(260)
      result.push([i, last(i)?.textContent.startsWith('最终结果' + i), mark(i).gap])
    }
    return { result, mounted: mounted(), draft: qaTest.editor(0).innerText.trim().length }
  }, path)
  log(
    'recovered',
    report.reveal.results.map(x => x.n),
    report.final,
  )
  if (cfg.theme === 'dark' || mode === 'smoke') {
    await wait(300)
    report.rapid = await js(async () => {
      const { tab, paint, active, last, editor } = qaTest
      for (let i = 0; i < 16; i++) {
        tab((i + 1) % 2).click()
        await Promise.resolve()
      }
      await paint()
      await paint()
      return {
        active: active(0),
        text: last(0)?.textContent.startsWith('最终结果0'),
        draft: editor(0).innerText.trim().length,
      }
    })
    log('rapid', report.rapid)
  }
  save()
  report.hot = await js(async count => {
    const { open, rates, last } = qaTest
    const raw = [],
      errors = []
    for (let n = 0; n < count + 10; n++) {
      const i = (n + 1) % 2
      const step = await open(i)
      if (n >= 10) raw.push(step)
      if (!last(i)?.textContent.startsWith('最终结果' + i)) errors.push(n)
    }
    return { raw, ready: rates(raw.map(x => x.ready)), frame: rates(raw.map(x => x.frame)), errors }
  }, count)
  log('hot', report.hot.ready, report.hot.frame, report.hot.errors.slice(0, 5))
  save()
  // 模拟向上滚动、加载更早的轮次、离开再回来，最后滚到底部。
  report.scroll = await js(
    async (count, remount) => {
      const { mark, stream, raf, rates, delay, paint, open } = qaTest
      let sc = stream(0)
      await delay(240)
      const initial = mark(0)
      const wheel = deltaY => sc.dispatchEvent(new WheelEvent('wheel', { deltaY, bubbles: true, cancelable: true }))
      const raw = []
      wheel(-45)
      let prev = await raf(),
        delta = 0
      for (let i = 0; i < count; i++) {
        const t = await raf()
        raw.push(t - prev)
        prev = t
        const max = sc.scrollHeight - sc.clientHeight
        sc.scrollTop = Math.max(0, max - (i + 1) * Math.max(4, max / count))
        delta = Math.max(delta, Math.abs(sc.scrollTop - initial.top))
      }
      await delay(300)
      const before = mark(0)
      const anchor = Array.from(sc.querySelectorAll('[data-search-item]')).find(
        row => row.getBoundingClientRect().bottom > sc.getBoundingClientRect().top + 1,
      )
      const id = anchor?.dataset.searchItem
      const y = () =>
        sc.querySelector('[data-search-item="' + id + '"]')?.getBoundingClientRect().top -
        sc.getBoundingClientRect().top
      const button = sc.querySelector('[data-transcript-show-earlier]'),
        y0 = y()
      button?.click()
      await paint()
      const first = y() - y0
      await delay(400)
      const after = mark(0),
        settled = y() - y0
      await open(1)
      if (remount) {
        await open(2)
        await open(3)
      }
      const unloaded = !stream(0)
      await open(0)
      await delay(300)
      sc = stream(0)
      const restored = mark(0),
        restore = y() - y0
      wheel(150)
      sc.scrollTop = sc.scrollHeight
      await delay(270)
      const end270 = mark(0)
      await delay(530)
      return {
        initial,
        before,
        after,
        restored,
        delta,
        first,
        settled,
        restore,
        anchor: anchor?.dataset.searchItem,
        unloaded,
        clicked: !!button,
        end270,
        end: mark(0),
        raw,
        stats: rates(raw),
      }
    },
    count,
    mode === 'remount',
  )
  log('scroll', { ...report.scroll, raw: undefined })
  report.sends = getSends()
  save()
  if (mode === 'smoke' || cfg.theme === 'dark') {
    report.mode = await js(async () => {
      const { q, delay, mark } = qaTest
      q('[data-mode="code"]').click()
      await delay(650)
      const code = !!q('[data-coding-layout]')
      q('[data-mode="chat"]')?.click()
      await delay(650)
      return { code, chat: !!q('[data-search-session]'), mark: mark(0) }
    })
    log('mode', report.mode)
    save()
  }
  cdp.detach()
}
