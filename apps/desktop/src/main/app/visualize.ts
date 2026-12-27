import { net, protocol } from 'electron'
import { INLINE_VISUAL_FRAME, VISUAL_FRAME, VISUAL_SCHEME } from '../../shared/visualize'
import tokens from '../../shared/visualize.css?raw'
import template from './visualize.html?raw'
import comparison from './visualCompare.js?raw'

const page = template.replace('/* theme */', () => tokens).replace('/* components */', () => comparison)

export const VISUAL_PRIVILEGES: Electron.CustomScheme = {
  scheme: VISUAL_SCHEME,
  privileges: { standard: true, secure: true, corsEnabled: true, supportFetchAPI: true },
}

// 片段不能自己联网。仅代理当前 Visualize 使用的固定版本静态模块，地址、参数、请求头都不取自片段。
const cdn = 'https://persistent.oaistatic.com/plugins/visualize/'
const runtime = `${VISUAL_SCHEME}://runtime/`
const widgets = 'widgets/10fdc1db6858d60067d0af8f93712b0f725e61c2abc681b7a9e16afd7cae5861'
const modules = new Map(
  [
    'charts/1.13.7/plot.js',
    'charts/1.13.7/controls.js',
    ...['calendar', 'flame-chart', 'stack-trace', 'waterfall'].map(name => `${widgets}/${name}.js`),
  ].map(path => [runtime + path, cdn + path]),
)

const policy = (inline: boolean) =>
  [
    "default-src 'none'",
    'sandbox allow-scripts',
    inline ? "script-src 'unsafe-inline'" : `script-src 'unsafe-inline' ${runtime}`,
    "style-src 'unsafe-inline'",
    'img-src data: blob:',
    'font-src data:',
    "worker-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ')

export function registerVisualize(): void {
  protocol.handle(VISUAL_SCHEME, async req => {
    // 新的内联格式只用打包的组件，不放行旧版 Visualize 模块代理。
    const inline = req.url === INLINE_VISUAL_FRAME
    if (req.method === 'GET' && (inline || req.url === VISUAL_FRAME)) {
      return new Response(page, {
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'content-security-policy': policy(inline),
          'referrer-policy': 'no-referrer',
          'x-dns-prefetch-control': 'off',
        },
      })
    }
    const url = modules.get(req.url)
    if (!url || req.method !== 'GET') return new Response(null, { status: 404 })
    try {
      const response = await net.fetch(url, {
        credentials: 'omit',
        redirect: 'error',
        signal: AbortSignal.timeout(12_000),
      })
      if (response.ok && response.headers.get('content-type')?.includes('javascript')) {
        return new Response(await response.arrayBuffer(), {
          headers: { 'content-type': 'text/javascript', 'access-control-allow-origin': '*' },
        })
      }
    } catch {
      // 离线时仍保留图表自带的数值和交互，界面另附原文件入口。
    }
    return new Response(null, { status: 502 })
  })
}
