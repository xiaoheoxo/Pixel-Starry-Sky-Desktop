// 官网的纯函数（不碰页面）：安装包识别、大小、更新说明的 Markdown。
// 浏览器里由构建脚本和 i18n.js、site.js 拼成一个文件；测试在 node:vm 里加载，取 globalThis.PSLib。
;(root => {
  /** 各系统的安装包，按文件名认（electron-builder 的 artifactName，见 apps/desktop/electron-builder.yml） */
  const PLATFORMS = {
    win: { icon: 'win', zh: 'Windows', en: 'Windows', match: /setup\.exe$/ },
    'mac-arm': { icon: 'apple', zh: 'macOS · Apple 芯片', en: 'macOS · Apple silicon', match: /mac-arm64\.dmg$/ },
    'mac-x64': { icon: 'apple', zh: 'macOS · Intel', en: 'macOS · Intel', match: /mac-x64\.dmg$/ },
    appimage: { icon: 'linux', zh: 'Linux · AppImage', en: 'Linux · AppImage', match: /\.AppImage$/ },
    deb: { icon: 'linux', zh: 'Linux · deb（Ubuntu / Debian）', en: 'Linux · deb (Ubuntu / Debian)', match: /\.deb$/ },
  }

  /** 手机端和桌面安装包使用不同的版本通道。iPad 的桌面模式可能报告 MacIntel。 */
  function mobileOS({ platform = '', userAgent = '', maxTouchPoints = 0 }) {
    if (/Android/i.test(userAgent + platform)) return 'android'
    if (/iPhone|iPad|iPod|iOS/i.test(userAgent + platform) || (/^MacIntel$/i.test(platform) && maxTouchPoints > 1))
      return 'ios'
    return null
  }

  /** 安卓清单只接受项目发布脚本生成的版本和对应文件。 */
  function androidRelease(m) {
    if (!m || typeof m.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(m.version)) return null
    if (m.file !== 'pixelsky-' + m.version + '.apk' || !Number.isSafeInteger(m.size) || m.size < 1) return null
    return {
      file: m.file,
      version: m.version,
      size: m.size,
      date: /^\d{4}-\d{2}-\d{2}$/.test(m.date) ? m.date : '',
      notes: typeof m.notes === 'string' ? m.notes.trim() : '',
    }
  }

  /**
   * 访问者的系统。浏览器不直接告诉 Mac 的芯片：看显卡名字，Intel / AMD 的是 Intel Mac，其余（Apple、看不出来）按 Apple 芯片。
   * @param {{ platform?: string, userAgent?: string, renderer?: string }} env
   */
  function detect(env) {
    const ua = env.userAgent || '',
      p = env.platform || ''
    if (mobileOS(env)) return null
    if (/Win/i.test(p) || /Windows/i.test(ua)) return 'win'
    if (/Mac/i.test(p) || /Mac OS X/.test(ua))
      return env.renderer && /Intel|AMD|Radeon/i.test(env.renderer) ? 'mac-x64' : 'mac-arm'
    if (/Linux|X11/i.test(p + ua)) return 'appimage'
    return 'win'
  }

  /** 某一版里某个系统的安装包：[文件名, 字节数]，没有时 undefined */
  const fileOf = (rel, key) => rel.assets.find(([n]) => PLATFORMS[key].match.test(n))

  const mb = n => `${Math.round(n / 1048576)} MB`

  /** GitHub API 的 releases 列表 → 页面用的精简结构（去掉草稿、blockmap / 更新清单；预发布标 pre） */
  const fromGitHub = list =>
    list
      .filter(r => !r.draft)
      .map(r => ({
        tag: r.tag_name,
        date: (r.published_at || '').slice(0, 10),
        body: r.body || '',
        assets: (r.assets || []).filter(a => !/\.(blockmap|yml)$/.test(a.name)).map(a => [a.name, a.size]),
        pre: !!r.prerelease,
      }))

  /** 两个通道各自的最新一版（列表从新到旧）：测试版只在比最新正式版还新时才有，否则 null */
  const channels = list => ({ stable: list.find(r => !r.pre) || null, beta: list[0]?.pre ? list[0] : null })

  /** 首页顶部小标签：更新说明里第一条加粗的要点（「新功能」下的第一条），去掉末尾标点；没有时 null */
  function headline(body) {
    const m = /^\s*[-*]\s+\*\*(.+?)\*\*/m.exec(body || '')
    return m ? m[1].replace(/[：:，,。.]+$/, '') : null
  }

  /** 更新说明的 Markdown：只认这几种（## 标题、- 列表含两级、**粗体**、`代码`），其余按段落，全部先转义 */
  function md(src) {
    const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
    const inline = s =>
      esc(s)
        .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
        .replace(/`([^`]+)`/g, '<code>$1</code>')
    let html = '',
      depth = 0
    for (const line of (src || '').split(/\r?\n/)) {
      const h = /^#{1,4}\s+(.*)/.exec(line)
      const li = /^(\s*)[-*]\s+(.*)/.exec(line)
      if (h || (!li && line.trim())) {
        html += '</ul>'.repeat(depth)
        depth = 0
        html += h ? `<h2>${inline(h[1])}</h2>` : `<p>${inline(line)}</p>`
      } else if (li) {
        const d = li[1].length >= 2 ? 2 : 1
        if (depth < d) html += '<ul>'.repeat(d - depth)
        if (depth > d) html += '</ul>'.repeat(depth - d)
        depth = d
        html += `<li>${inline(li[2])}</li>`
      }
    }
    html += '</ul>'.repeat(depth)
    return html
  }

  root.PSLib = { PLATFORMS, mobileOS, androidRelease, detect, fileOf, mb, fromGitHub, channels, headline, md }
})(globalThis)
