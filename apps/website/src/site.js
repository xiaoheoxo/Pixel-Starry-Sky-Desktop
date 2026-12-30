// 官网的页面脚本（四个页面共用）：中英切换、深浅色、下载按钮、版本列表、动效。
// 构建时和 lib.js、i18n.js 拼在一起；顶栏、页脚、图标、兜底版本数据由构建写进 HTML（scripts/build.mjs）。
;(() => {
  const { PLATFORMS, mobileOS, androidRelease, detect, fileOf, mb, fromGitHub, channels, md } = globalThis.PSLib
  const { EN, FAQ } = globalThis.PSText
  const REPO = 'xiaoheoxo/Pixel-Starry-Sky-Desktop'
  const GH = `https://github.com/${REPO}`
  const $ = s => document.querySelector(s)
  const $$ = s => [...document.querySelectorAll(s)]
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches
  const EASE = 'cubic-bezier(0.22, 1, 0.36, 1)'
  const PAGE = document.body.dataset.page
  const BASE = document.documentElement.dataset.base || '/'

  // ---------- 文案 ----------
  const ZH = {}
  $$('[data-i]').forEach(e => (ZH[e.dataset.i] = e.textContent))
  $$('[data-i-html]').forEach(e => (ZH[e.dataset.iHtml] = e.innerHTML))
  let lang = localStorage.getItem('ps-lang') || (/^zh/i.test(navigator.language) ? 'zh' : 'en')
  const t = k => (lang === 'en' ? (EN[k] ?? ZH[k]) : ZH[k])

  // ---------- 系统 ----------
  function renderer() {
    try {
      const gl = document.createElement('canvas').getContext('webgl')
      return gl && gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info')?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER)
    } catch {
      return ''
    }
  }
  const ua = navigator.userAgent
  const platform = navigator.userAgentData?.platform || navigator.platform || ''
  const mobile = mobileOS({ platform, userAgent: ua, maxTouchPoints: navigator.maxTouchPoints })
  const mine = mobile
    ? null
    : detect({ userAgent: ua, platform, renderer: /Mac/i.test(platform + ua) ? renderer() : '' })

  // 手机版使用官网更新清单，和桌面正式版、测试版互不影响。
  let android = null
  let appState = 'loading'
  if (mobile && PAGE === 'home') {
    document.body.dataset.handset = mobile
    $('#computer-menu').hidden = false
    $('#desktop-meta').hidden = true
    $('#phone-meta').hidden = false
    $('.phone-link').hidden = true
    $('[data-ios]').hidden = mobile !== 'ios'
    $('[data-handset][data-android]').hidden = mobile !== 'android'
  }

  function renderPhone() {
    const en = lang === 'en'
    const words = (zh, english) => (en ? english : zh)
    const target = mobile === 'ios' ? '/m/' : BASE + '#mobile'
    if (mobile) {
      for (const a of $$('.nav-dl, .cta-card .dl-btn')) {
        a.href = target
        a.querySelector('use').setAttribute('href', mobile === 'ios' ? '#globe' : '#android')
        a.querySelector('svg').classList.toggle('ico', mobile === 'ios')
        a.querySelector('.lbl').textContent = mobile === 'ios' ? words('网页版', 'Web app') : words('安卓版', 'Android')
        if (mobile === 'android' && (PAGE === 'home' || PAGE === 'help')) a.dataset.android = ''
      }
      if ($('.cta-card .dl-meta-link')) $('.cta-card .dl-meta-link').textContent = ''
      if ($('.cta-card .more')) {
        $('.cta-card .more').href = '#pairing'
        $('.cta-card .more span').textContent = t('pair.title')
      }
    }
    const failed = appState === 'error'
    const pending = words('正在获取版本…', 'Loading version…')
    const error = words('暂时无法获取安卓版，请稍后重试', 'Android download unavailable. Please try again.')
    const info = android
      ? 'v' + android.version + ' · ' + mb(android.size) + ' · Android 7.0+'
      : failed
        ? error
        : pending
    for (const a of $$('[data-android]')) {
      // 主域名的 CDN 有时要求网页验证。APK 走与 App 更新器相同的官方直连站点。
      const host = location.hostname === 'pixelstarrysky.xyz' ? 'https://direct.pixelstarrysky.xyz' : ''
      a.href = android ? host + BASE + 'app/' + android.file : BASE + '#mobile'
      if (a.id === 'app-android' && PAGE === 'home' && !android) {
        a.removeAttribute('href')
        a.setAttribute('aria-disabled', 'true')
      } else a.removeAttribute('aria-disabled')
    }
    for (const label of $$('[data-android-meta]')) label.textContent = info
    for (const button of $$('[data-retry]')) button.hidden = !failed
    if ($('.hero-phone img'))
      $('.hero-phone img').alt = words('在手机上查看并审批命令', 'Review a command on your phone')
    if (mobile === 'ios' && $('#phone-meta'))
      $('#phone-meta span').textContent = words('iPhone / iPad · 无需安装', 'iPhone / iPad · No installation')
    if ($('#app-changes')) {
      $('#app-changes').hidden = !android?.notes
      if (android?.notes) {
        $('#app-tag').textContent = 'v' + android.version + (android.date ? ' · ' + android.date : '')
        $('#app-notes').replaceChildren(
          ...android.notes
            .split(/\r?\n/)
            .filter(Boolean)
            .map(line => {
              const li = document.createElement('li')
              li.textContent = line.replace(/^[-*]\s+/, '')
              return li
            }),
        )
      }
    }
    if ($('#dl-more')) {
      $('#dl-more').setAttribute('aria-label', t('hero.other'))
      $('#chan').setAttribute('aria-label', words('桌面版通道', 'Desktop release channel'))
      $('.tour-options').setAttribute('aria-label', words('手机功能预览', 'Mobile features'))
      $('.hero-phone').setAttribute('aria-label', t('mobile.more'))
      $('.desktop-shot').setAttribute('aria-label', words('放大桌面界面', 'Enlarge desktop screenshot'))
      $('.desktop-shot img').alt = words(
        '桌面工作台的代码编辑器、终端和 AI 对话',
        'The desktop editor, terminal and chat',
      )
      $('.tour-screen').setAttribute('aria-label', words('放大手机界面', 'Enlarge mobile screenshot'))
      $('.tour-screen img').alt = $('.tour-options [aria-pressed="true"]').textContent.trim()
      $('.picture-view').setAttribute('aria-label', words('界面预览', 'App screenshots'))
      $('.picture-view button').setAttribute('aria-label', words('关闭', 'Close'))
      $('.scan img').alt = words('手机版官方下载页二维码', 'QR code for the mobile download page')
    }
    $('#lang').setAttribute('aria-label', en ? '中文' : 'English')
    $('#theme').setAttribute('aria-label', words('切换深浅色', 'Toggle color theme'))
    $('#burger').setAttribute('aria-label', words('菜单', 'Menu'))
    $('#totop').setAttribute('aria-label', words('回到顶部', 'Back to top'))
  }

  // ---------- 版本：先用构建时写进页面的，再读 GitHub ----------
  let releases = []
  try {
    releases = JSON.parse($('#ps-releases')?.textContent || '[]')
  } catch {}
  let allVers = false
  const SHOW_VERS = 5
  // 版本通道：正式版 / 测试版。选过的记在 localStorage；测试版没有比正式版新的时候只给正式版
  let chanPick = localStorage.getItem('ps-channel')
  const betaTag = r => (r.pre ? `<span class="tag pre">${lang === 'en' ? 'Beta' : '测试版'}</span>` : '')
  const url = (tag, name) => `${GH}/releases/download/${tag}/${name}`
  const filesHtml = r =>
    Object.entries(PLATFORMS)
      .map(([k, p]) => {
        const x = fileOf(r, k)
        return x
          ? `<a href="${url(r.tag, x[0])}"><svg class="ico"><use href="#${p.icon}"/></svg>${p[lang]}<small>${mb(x[1])}</small></a>`
          : ''
      })
      .join('')

  function render() {
    document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN'
    $$('[data-i]').forEach(e => (e.textContent = t(e.dataset.i)))
    $$('[data-i-html]').forEach(e => (e.innerHTML = t(e.dataset.iHtml)))
    $('#lang span').textContent = lang === 'en' ? '中文' : 'English'
    const { stable, beta } = channels(releases)
    // 还没出过正式版时，测试版就是唯一能下的
    const chan = beta && (chanPick === 'beta' || !stable) ? 'beta' : 'stable'
    const rel = chan === 'beta' ? beta : stable
    // 这一版没有访问者系统的安装包（测试版常常只有 Windows）：按钮给它有的第一个，说明里写清楚
    const have = rel ? Object.keys(PLATFORMS).filter(k => fileOf(rel, k)) : []
    const key = have.includes(mine) ? mine : have[0] || mine || 'win'
    const f = rel && fileOf(rel, key)
    // 更新说明页最上面那一版：列表里最新的（可能是测试版）
    const top = PAGE === 'changelog' ? releases[0] : rel
    if (top) $$('[data-ver]').forEach(e => (e.textContent = top.tag))
    if ($('#chan')) {
      $('#chan').hidden = !(stable && beta)
      $('#chan').dataset.chan = chan
      $$('#chan button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.chan === chan)))
      $$('[data-chan-ver]').forEach(e => (e.textContent = (e.dataset.chanVer === 'beta' ? beta : stable)?.tag || ''))
      const os = k => PLATFORMS[k || 'win'][lang].split(' · ')[0]
      const names = have
        .map(os)
        .filter((n, i, a) => a.indexOf(n) === i)
        .join(' / ')
      // 缺安装包时说清楚：访问者的系统没有 → 点名；只是别的系统没有 → 说只有哪些
      const gap =
        !have.length || have.length === Object.keys(PLATFORMS).length
          ? ''
          : !mine || have.includes(mine)
            ? 'some'
            : 'mine'
      const zh = { some: `这一版只有 ${names} 安装包。`, mine: `这一版没有 ${os(mine)} 安装包，只有 ${names}。` }
      const en = {
        some: ` This build is ${names} only.`,
        mine: ` This build has no ${os(mine)} installer, only ${names}.`,
      }
      $('#chan-note').hidden = chan !== 'beta'
      $('#chan-note').textContent =
        chan !== 'beta'
          ? ''
          : lang === 'en'
            ? `Beta gets new features first and may have more bugs.${en[gap] || ''} It installs over the stable version and keeps your settings and chats.`
            : `测试版先拿到新功能，问题也可能更多。${zh[gap] || ''}覆盖安装在正式版上，设置和对话都保留。`
    }
    // 下载按钮（顶栏的只写「下载」）
    const [system, architecture] = PLATFORMS[key][lang].split(' · ')
    for (const a of $$('.dl-btn')) {
      a.href = f ? url(rel.tag, f[0]) : `${GH}/releases/latest`
      a.querySelector('use').setAttribute('href', '#' + PLATFORMS[key].icon)
      a.querySelector('.lbl').textContent =
        'short' in a.dataset
          ? lang === 'en'
            ? 'Download'
            : '下载'
          : lang === 'en'
            ? 'Get ' + system + ' app'
            : '下载 ' + system + ' 版'
    }
    const other = lang === 'en' ? 'Other platforms' : '其他系统'
    const meta = rel ? `${rel.tag} · ${f ? mb(f[1]) + ' · ' : ''}${rel.date}` : ''
    if ($('#dl-meta')) {
      const edition = architecture ? architecture + ' · ' : (chan === 'beta' ? t('chan.beta') : t('chan.stable')) + ' '
      $('#dl-meta').textContent = edition + (rel ? rel.tag : '') + (f ? ' · ' + mb(f[1]) : '')
      $('#dl-meta').title = (lang === 'en' ? 'Release notes' : '查看更新说明') + (rel ? ' · ' + rel.date : '')
      $('#dl-other').textContent = beta && stable ? (lang === 'en' ? 'Platforms & beta' : '其他系统与测试版') : other
      $('#dl-main').classList.toggle('beta-release', chan === 'beta')
    }
    $$('.dl-meta-link').forEach(
      e => (e.innerHTML = `${meta}${meta ? ' · ' : ''}<a href="${BASE}changelog/">${other}</a>`),
    )
    if ($('#dl-files') && rel)
      $('#dl-files').innerHTML =
        `<div class="h">${rel.tag}${betaTag(rel)}</div>` +
        Object.entries(PLATFORMS)
          .map(([k, p], i) => {
            const x = fileOf(rel, k)
            const tag = k === mine ? `<em>${lang === 'en' ? 'Your system' : '你的系统'}</em>` : ''
            return x
              ? `<a style="--i:${i}" href="${url(rel.tag, x[0])}"><svg class="ico"><use href="#${p.icon}"/></svg><span>${p[lang]}</span>${tag}<small>${mb(x[1])}</small></a>`
              : ''
          })
          .join('')
    // 更新说明页：最新一版完整显示，其余在下面的列表里
    if ($('#notes-body') && top) {
      $('#notes-date').textContent = top.date
      $('#notes-files').innerHTML = filesHtml(top)
      $('#notes-body').innerHTML = md(top.body)
      $('#notes-tag').textContent = top.pre ? (lang === 'en' ? 'Latest beta' : '最新测试版') : t('pc.latest')
      $('#notes-tag').classList.toggle('pre', !!top.pre)
    }
    if ($('#ver-list')) {
      const old = releases.slice(1)
      // 最新正式版前面可能排着好几个测试版：默认至少显示到它
      const showN = Math.max(SHOW_VERS, old.findIndex(r => !r.pre) + 1)
      $('#ver-list').innerHTML = old
        .map(
          (r, i) =>
            `<details class="ver" style="--i:${Math.min(i, 6)}"${!allVers && i >= showN ? ' hidden' : ''}><summary><b>${r.tag}</b>${betaTag(r)}<span>${r.date}</span><svg class="ico"><use href="#down"/></svg></summary>` +
            `<div class="in"><div class="inner"><div class="files">${filesHtml(r)}</div><div class="md">${md(r.body)}</div></div></div></details>`,
        )
        .join('')
      $('#old-wrap').hidden = !old.length
      const hiddenN = allVers ? 0 : Math.max(0, old.length - showN)
      $('#ver-more').hidden = !hiddenN
      $('#ver-more span').textContent =
        lang === 'en' ? `Show ${hiddenN} older versions` : `显示更早的 ${hiddenN} 个版本`
    }
    if ($('#faq-list'))
      $('#faq-list').innerHTML = FAQ[lang]
        .map(
          ([q, a], i) =>
            `<details style="--i:${i}"><summary>${q}<svg class="ico"><use href="#plus"/></svg></summary><div class="a"><div>${a}</div></div></details>`,
        )
        .join('')
    renderPhone()
    requestAnimationFrame(() => moveInd(current))
  }

  // ---------- 其他系统菜单（首页） ----------
  const menu = $('#dl-menu')
  const triggers = $$('[aria-controls="dl-menu"]')
  let opener
  function toggleMenu(force) {
    if (!menu) return
    const open = force ?? !menu.classList.contains('open')
    menu.classList.toggle('open', open)
    triggers.forEach(b => b.setAttribute('aria-expanded', String(open)))
    if (open) {
      const link = menu.querySelector('button[aria-pressed="true"]:not([hidden]), a')
      if (!$('#chan').hidden) link?.focus({ preventScroll: true })
      else menu.querySelector('a')?.focus({ preventScroll: true })
      const bottom = menu.getBoundingClientRect().bottom
      if (bottom > innerHeight - 12)
        window.scrollBy({ top: Math.min(bottom - innerHeight + 24, menu.getBoundingClientRect().top - 112) })
    }
  }
  for (const b of triggers)
    b.onclick = () => {
      opener = b
      toggleMenu()
    }
  document.addEventListener('click', e => {
    if (!e.target.closest('#dl-menu,[aria-controls="dl-menu"]') || e.target.closest('#dl-files a')) toggleMenu(false)
  })
  document.addEventListener('focusin', e => {
    if (menu?.classList.contains('open') && !e.target.closest('#dl-menu,[aria-controls="dl-menu"]')) toggleMenu(false)
  })
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return
    if (menu?.classList.contains('open')) {
      toggleMenu(false)
      opener?.focus()
    }
    if ($('#nav').classList.contains('open')) {
      showNav(false)
      $('#burger').focus()
    }
  })

  // ---------- 版本通道 ----------
  $$('#chan button').forEach(
    b =>
      (b.onclick = () => {
        chanPick = b.dataset.chan
        localStorage.setItem('ps-channel', chanPick)
        render()
      }),
  )

  // ---------- 手机上的导航 ----------
  function showNav(open) {
    $('#nav').classList.toggle('open', open)
    $('#burger').setAttribute('aria-expanded', String(open))
  }
  $('#burger').onclick = () => showNav(!$('#nav').classList.contains('open'))
  document.addEventListener('click', e => {
    if (!e.target.closest('#nav') || e.target.closest('#nav a')) showNav(false)
  })
  // ---------- 展开收起：高度动画 ----------
  document.addEventListener('click', e => {
    const s = e.target.closest('details > summary')
    if (!s || reduce) return
    const d = s.parentElement,
      body = s.nextElementSibling
    if (!body) return
    e.preventDefault()
    if (d.dataset.anim) return
    d.dataset.anim = '1'
    const done = () => delete d.dataset.anim
    if (!d.open) {
      d.open = true
      const h = body.scrollHeight
      body.animate(
        [
          { height: '0px', opacity: 0 },
          { height: h + 'px', opacity: 1 },
        ],
        {
          duration: 420,
          easing: EASE,
        },
      ).onfinish = done
    } else {
      d.classList.add('closing')
      const a = body.animate(
        [
          { height: body.offsetHeight + 'px', opacity: 1 },
          { height: '0px', opacity: 0 },
        ],
        {
          duration: 300,
          easing: EASE,
        },
      )
      a.onfinish = () => ((d.open = false), d.classList.remove('closing'), done())
    }
  })
  if ($('#ver-more'))
    $('#ver-more').onclick = () => {
      allVers = true
      $('#ver-more').hidden = true
      $$('#ver-list > .ver[hidden]').forEach((el, i) => {
        el.hidden = false
        if (!reduce)
          el.animate(
            [
              { opacity: 0, transform: 'translateY(14px)' },
              { opacity: 1, transform: 'none' },
            ],
            {
              duration: 500,
              delay: i * 50,
              easing: EASE,
              fill: 'backwards',
            },
          )
      })
    }

  // ---------- 语言 ----------
  $('#lang').onclick = () => {
    lang = lang === 'en' ? 'zh' : 'en'
    localStorage.setItem('ps-lang', lang)
    if (document.startViewTransition && !reduce) document.startViewTransition(render)
    else render()
  }

  // ---------- 深浅色 ----------
  const dark = matchMedia('(prefers-color-scheme: dark)')
  function applyTheme() {
    const pick = localStorage.getItem('ps-theme') || (dark.matches ? 'dark' : 'light')
    document.documentElement.dataset.theme = pick
    $('#theme use').setAttribute('href', pick === 'dark' ? '#sun' : '#moon')
    $$('img[data-light]').forEach(img => (img.src = pick === 'dark' ? img.dataset.dark : img.dataset.light))
    skies.forEach(s => s.recolor())
  }
  $('#theme').onclick = e => {
    const flip = () => {
      localStorage.setItem('ps-theme', document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark')
      applyTheme()
    }
    if (!document.startViewTransition || reduce) return flip()
    // 新画面从按钮处圆形展开
    const r = e.currentTarget.getBoundingClientRect()
    const x = e.clientX || r.left + r.width / 2,
      y = e.clientY || r.top + r.height / 2
    const end = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y))
    const root = document.documentElement
    root.classList.add('vt-theme')
    const vt = document.startViewTransition(flip)
    vt.ready.then(() =>
      root.animate(
        { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${end}px at ${x}px ${y}px)`] },
        { duration: 650, easing: 'cubic-bezier(0.4, 0, 0.2, 1)', pseudoElement: '::view-transition-new(root)' },
      ),
    )
    vt.finished.finally(() => root.classList.remove('vt-theme'))
  }
  dark.addEventListener('change', applyTheme)

  // ---------- 像素星空 ----------
  function starfield(cv) {
    const ctx = cv.getContext('2d'),
      dpr = Math.min(devicePixelRatio || 1, 2),
      density = +cv.dataset.density || 6000
    let w = 0,
      h = 0,
      stars = [],
      meteor = null,
      wait = 2500,
      on = false,
      raf = 0,
      last = 0,
      fg = '#fff',
      star = '#f0a764'
    const m = { x: 0, y: 0, tx: 0, ty: 0 }
    function resize() {
      const r = cv.getBoundingClientRect()
      w = r.width
      h = r.height
      cv.width = Math.round(w * dpr)
      cv.height = Math.round(h * dpr)
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      stars = Array.from({ length: Math.round((w * h) / density) }, () => ({
        x: Math.random() * w,
        y: Math.random() * h,
        z: Math.random(),
        ph: Math.random() * 6.28,
        sp: 0.4 + Math.random() * 1.4,
        big: Math.random() < 0.045,
      }))
      draw(performance.now())
    }
    function recolor() {
      const cs = getComputedStyle(document.documentElement)
      fg = cs.getPropertyValue('--fg').trim()
      star = cs.getPropertyValue('--star').trim()
      draw(performance.now())
    }
    // 和 Logo 里那颗一样的四角星
    function sparkle(x, y, r) {
      ctx.beginPath()
      ctx.moveTo(x, y - r)
      ctx.quadraticCurveTo(x, y, x + r, y)
      ctx.quadraticCurveTo(x, y, x, y + r)
      ctx.quadraticCurveTo(x, y, x - r, y)
      ctx.quadraticCurveTo(x, y, x, y - r)
      ctx.fill()
    }
    function draw(now) {
      ctx.clearRect(0, 0, w, h)
      m.x += (m.tx - m.x) * 0.08
      m.y += (m.ty - m.y) * 0.08
      for (const s of stars) {
        const tw = reduce ? 0.7 : 0.5 + 0.5 * Math.sin(s.ph + (now / 1000) * s.sp)
        const x = s.x + m.x * s.z * 18,
          y = s.y + m.y * s.z * 18
        ctx.globalAlpha = s.big ? 0.45 + 0.55 * tw : (0.12 + 0.55 * tw) * (0.45 + s.z * 0.55)
        ctx.fillStyle = s.big ? star : fg
        if (s.big) sparkle(x, y, 2.5 + tw * 3)
        else {
          const n = s.z > 0.75 ? 2 : 1.5
          ctx.fillRect(Math.round(x), Math.round(y), n, n)
        }
      }
      if (meteor) {
        const d = meteor.life * 320,
          hx = meteor.x - d * 0.86,
          hy = meteor.y + d * 0.5
        const g = ctx.createLinearGradient(hx, hy, hx + 90 * 0.86, hy - 90 * 0.5)
        g.addColorStop(0, star)
        g.addColorStop(1, 'transparent')
        ctx.globalAlpha = Math.sin(meteor.life * Math.PI)
        ctx.strokeStyle = g
        ctx.lineWidth = 1.5
        ctx.beginPath()
        ctx.moveTo(hx, hy)
        ctx.lineTo(hx + 90 * 0.86, hy - 90 * 0.5)
        ctx.stroke()
        ctx.fillStyle = star
        ctx.fillRect(Math.round(hx) - 1, Math.round(hy) - 1, 2.5, 2.5)
      }
      ctx.globalAlpha = 1
    }
    function frame(now) {
      raf = requestAnimationFrame(frame)
      const dt = now - last
      if (dt < 33) return // 30 帧够了
      last = now
      if (!meteor && (wait -= dt) < 0) {
        meteor = { x: w * (0.35 + Math.random() * 0.65), y: Math.random() * h * 0.35, life: 0 }
        wait = 4500 + Math.random() * 7000
      }
      if (meteor && (meteor.life += dt / 1000) >= 1) meteor = null
      draw(now)
    }
    // 离开视口、切到后台就停
    const start = () =>
      !on && !reduce && ((on = true), (last = performance.now()), (raf = requestAnimationFrame(frame)))
    const stop = () => on && ((on = false), cancelAnimationFrame(raf))
    new ResizeObserver(resize).observe(cv)
    new IntersectionObserver(([e]) => (e.isIntersecting && !document.hidden ? start() : stop())).observe(cv)
    document.addEventListener('visibilitychange', () =>
      document.hidden ? stop() : cv.getBoundingClientRect().bottom > 0 && start(),
    )
    addEventListener(
      'pointermove',
      e => ((m.tx = e.clientX / innerWidth - 0.5), (m.ty = e.clientY / innerHeight - 0.5)),
      {
        passive: true,
      },
    )
    return { recolor }
  }
  const skies = $$('canvas.stars').map(starfield)

  // ---------- 滚动：进度条、顶栏、大图放平、顶栏下载按钮、回到顶部 ----------
  let ticking = false
  const heroDl = $('.download-choices')
  function onScroll() {
    ticking = false
    const y = scrollY,
      max = document.documentElement.scrollHeight - innerHeight
    $('#progress').style.setProperty('--p', max > 0 ? (y / max).toFixed(4) : 0)
    $('#nav').classList.toggle('scrolled', y > 8)
    $('#totop').classList.toggle('show', y > innerHeight * 1.2)
    if (heroDl) {
      const past = heroDl.getBoundingClientRect().bottom < 64
      $('.nav-dl').classList.toggle('show', past)
      $('.nav-dl').tabIndex = past ? 0 : -1
      const bounds = $('#mobile').getBoundingClientRect()
      const edge = Math.min(innerHeight * 0.4, 270)
      markNav(bounds.top <= edge && bounds.bottom > edge ? 'mobile' : PAGE)
    }
  }
  addEventListener('scroll', () => !ticking && ((ticking = true), requestAnimationFrame(onScroll)), { passive: true })
  addEventListener('resize', onScroll)
  $('#totop').onclick = () => scrollTo({ top: 0 })

  // ---------- 顶栏：当前页高亮，悬停时滑过去 ----------
  const links = $$('#links a'),
    ind = $('#links .ind')
  let current
  function markNav(page) {
    const selected = links.find(a => a.dataset.to === page)
    if (current === selected) return
    current?.classList.remove('on')
    current?.removeAttribute('aria-current')
    current = selected
    current?.classList.add('on')
    current?.setAttribute('aria-current', page === PAGE ? 'page' : 'location')
    moveInd(current)
  }
  markNav(PAGE)
  addEventListener('resize', () => moveInd(current))
  function moveInd(a) {
    if (!a) return (ind.style.opacity = 0)
    ind.style.opacity = 1
    ind.style.left = a.offsetLeft + 'px'
    ind.style.width = a.offsetWidth + 'px'
  }
  links.forEach(a => a.addEventListener('mouseenter', () => moveInd(a)))
  $('#links').addEventListener('mouseleave', () => moveInd(current))

  // ---------- 滚动到时淡入 ----------
  const seen = new IntersectionObserver(
    es =>
      es.forEach(e => {
        if (!e.isIntersecting) return
        e.target.classList.add('in')
        seen.unobserve(e.target)
        // 依次出现完了，悬停效果不再带延迟
        if (e.target.classList.contains('stagger')) setTimeout(() => e.target.classList.add('done'), 1400)
      }),
    { rootMargin: '0px 0px -12% 0px' },
  )
  $$('.rv, .stagger').forEach(el => seen.observe(el))

  // ---------- 鼠标：光斑、截图倾斜 ----------
  document.addEventListener(
    'pointermove',
    e => {
      const g = e.target.closest?.('.glow, .pic')
      if (!g) return
      const r = g.getBoundingClientRect()
      g.style.setProperty('--mx', e.clientX - r.left + 'px')
      g.style.setProperty('--my', e.clientY - r.top + 'px')
    },
    { passive: true },
  )
  if (!reduce && matchMedia('(hover: hover)').matches)
    $$('.tilt').forEach(el => {
      el.addEventListener('pointermove', e => {
        const r = el.getBoundingClientRect(),
          x = (e.clientX - r.left) / r.width - 0.5,
          y = (e.clientY - r.top) / r.height - 0.5
        el.style.transform = `perspective(1400px) rotateY(${(x * 6).toFixed(2)}deg) rotateX(${(-y * 6).toFixed(2)}deg) translateY(-6px)`
      })
      el.addEventListener('pointerleave', () => (el.style.transform = ''))
    })

  applyTheme()
  render()
  onScroll()

  async function loadAndroid() {
    appState = 'loading'
    renderPhone()
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 12000)
    try {
      const response = await fetch(BASE + 'app/latest.json', { cache: 'no-cache', signal: controller.signal })
      if (!response.ok) throw new Error('manifest')
      android = androidRelease(await response.json())
      appState = android ? 'ready' : 'error'
    } catch {
      appState = 'error'
    } finally {
      clearTimeout(timeout)
      renderPhone()
    }
  }
  if ($('[data-android]')) loadAndroid()
  for (const b of $$('[data-retry]')) b.onclick = loadAndroid

  const previews = $$('[data-view]')
  for (const btn of previews)
    btn.onclick = () => {
      const view = btn.dataset.view
      const phone = $('.tour-screen img')
      for (const b of previews) b.setAttribute('aria-pressed', String(b === btn))
      for (const desc of $$('[data-text]')) desc.hidden = desc.dataset.text !== view
      for (const theme of ['light', 'dark'])
        phone.dataset[theme] = BASE + 'assets/mobile-' + view + '-' + theme + '.webp'
      phone.alt = btn.textContent.trim()
      phone.src = phone.dataset[document.documentElement.dataset.theme]
      if (!reduce)
        phone.animate(
          [
            { opacity: 0.55, transform: 'translateY(5px)' },
            { opacity: 1, transform: 'none' },
          ],
          { duration: 260, easing: EASE },
        )
    }
  const picture = $('.picture-view')
  if (picture) {
    for (const button of $$('[data-enlarge]'))
      button.onclick = () => {
        const img = button.querySelector('img')
        const selected = picture.querySelector('img')
        selected.src = img.currentSrc || img.src
        selected.alt = img.alt
        if (typeof picture.showModal === 'function') picture.showModal()
        else location.assign(selected.src)
      }
    picture.onclick = e => {
      if (e.target === picture || e.target.closest('button')) picture.close()
    }
  }

  // ---------- 读 GitHub（同一会话里缓存 10 分钟，翻页不重复请求） ----------
  const CACHE = 'ps-releases'
  const use = list => {
    if (!Array.isArray(list) || !list.length) return false
    const stable = channels(releases).stable
    if (stable && !channels(list).stable) list = [...list, stable]
    releases = list
    render()
    return true
  }
  try {
    const c = JSON.parse(sessionStorage.getItem(CACHE) || 'null')
    if (c && Date.now() - c.at < 600000) return use(c.list)
  } catch {}
  fetch(`https://api.github.com/repos/${REPO}/releases?per_page=30`, {
    headers: { Accept: 'application/vnd.github+json' },
  })
    .then(r => (r.ok ? r.json() : Promise.reject(r.status)))
    .then(list => {
      const got = fromGitHub(list)
      try {
        sessionStorage.setItem(CACHE, JSON.stringify({ at: Date.now(), list: got }))
      } catch {}
      use(got)
    })
    .catch(() => {})
})()
