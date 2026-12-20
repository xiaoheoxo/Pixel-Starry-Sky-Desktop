import { request as httpRequest, type ClientRequest, type IncomingHttpHeaders } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { connect, type TLSSocket } from 'node:tls'

const blocked = (reason: string) =>
  new Error(
    'Claude 联网保护已拦截本次操作。' +
      reason +
      '请在恢复后手动重试，或在「设置 › 本机引擎 › Claude Code」关闭联网保护。',
  )

// Never fall back to a direct connection. An ambiguous route cannot establish reachability.
export function selectedProxy(env: NodeJS.ProcessEnv): URL {
  const proxies = new Set<string>()
  for (const [key, value] of Object.entries(env)) {
    if (!value) continue
    if (
      /^no_proxy$/i.test(key) &&
      value.split(',').some(entry => {
        const domain = entry
          .trim()
          .toLowerCase()
          .replace(/:\d+$/, '')
          .replace(/^\*?\./, '')
        return (
          domain &&
          (domain === '*' ||
            ['claude.ai', 'api.anthropic.com'].some(
              h =>
                h === domain ||
                h.endsWith('.' + domain) ||
                domain.endsWith('.claude.ai') ||
                domain.endsWith('.anthropic.com'),
            ))
        )
      })
    )
      throw blocked('代理例外包含 Claude 域名。')
    if (/^https?_proxy$/i.test(key)) proxies.add(value)
  }
  if (proxies.size !== 1) throw blocked('请确认已启用单一 HTTP 系统代理。')
  const url = URL.parse([...proxies][0])
  if (
    !url ||
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  )
    throw blocked('不支持此代理配置。')
  return url
}

type Check = 'website' | 'api'
const endpoints = {
  website: { host: 'claude.ai', path: '/robots.txt', accept: 'text/plain', label: 'Claude 网站公开资源' },
  api: { host: 'api.anthropic.com', path: '/v1/models?limit=1', accept: 'application/json', label: 'Claude API' },
}

// 不附带密钥时，只有 API 明确返回缺少密钥，才能证明请求到达了预期的认证接口。
export function acceptsResponse(check: Check, status: number, headers: IncomingHttpHeaders, body: string): boolean {
  if (headers.location !== undefined || headers['cf-mitigated'] !== undefined) return false
  const type = headers['content-type']?.split(';')[0].trim().toLowerCase()
  if (check === 'website') return status === 200 && type === 'text/plain'
  if (status !== 401 || type !== 'application/json') return false
  try {
    const reply = JSON.parse(body)
    return (
      reply?.type === 'error' &&
      reply.error?.type === 'authentication_error' &&
      reply.error.message === 'x-api-key header is required'
    )
  } catch {
    return false
  }
}

// 只通过指定代理的 CONNECT 隧道访问固定地址。两项都不用浏览器会话、Cookie 或账号凭据。
export function probeEndpoint(proxy: URL, check: Check, timeoutMs = 6500): Promise<void> {
  const { host, path, accept, label } = endpoints[check]
  return new Promise((resolve, reject) => {
    let secure: TLSSocket | undefined
    let query: ClientRequest | undefined
    let done = false
    const finish = (ok = false, reason = label + '连接失败。') => {
      if (done) return
      done = true
      clearTimeout(timer)
      query?.destroy()
      secure?.destroy()
      req.destroy()
      if (ok) resolve()
      else reject(blocked(reason))
    }
    const fail = () => finish()
    const request = proxy.protocol === 'https:' ? httpsRequest : httpRequest
    const req = request(proxy, {
      method: 'CONNECT',
      path: host + ':443',
      agent: false,
      rejectUnauthorized: true,
      headers: { Host: host + ':443' },
    })
    const timer = setTimeout(() => finish(false, label + '检查超时。'), timeoutMs)
    req.once('error', fail)
    req.once('response', fail)
    req.once('connect', (res, socket, head) => {
      if (done || res.statusCode !== 200 || head.length) {
        socket.destroy()
        return finish(false, '代理未能连接到' + label + '。')
      }
      socket.once('error', fail)
      const tunnel = (secure = connect({
        socket,
        servername: host,
        rejectUnauthorized: true,
        ALPNProtocols: ['http/1.1'],
      }))
      tunnel.once('error', fail)
      tunnel.once('secureConnect', () => {
        if (done) return
        // 复用已验证的隧道，由 Node 解析分块响应和 Content-Length，不跟随重定向。
        query = httpsRequest(
          {
            hostname: host,
            path,
            method: 'GET',
            createConnection: () => tunnel,
            headers: { Accept: accept, 'Cache-Control': 'no-cache', Connection: 'close' },
          },
          response => {
            const status = response.statusCode ?? 0
            const reason = label + '检查未通过（HTTP ' + status + '）。'
            response.once('error', fail)
            response.once('aborted', fail)
            if (check === 'website' || status !== 401)
              return finish(acceptsResponse(check, status, response.headers, ''), reason)
            let body = ''
            response.setEncoding('utf8')
            response.on('data', (chunk: string) => {
              body += chunk
              if (body.length > 8192) finish(false, reason)
            })
            response.once('end', () =>
              finish(response.complete && acceptsResponse(check, status, response.headers, body), reason),
            )
          },
        )
        query.once('error', fail)
        query.end()
      })
    })
    req.end()
  })
}

// 只合并同一路线正在进行的检查。下一次操作必须重新确认系统代理及两个站点。
export function createClaudeGuard(currentProxy: () => Promise<string | null>, probe = probeEndpoint) {
  const pending = new Map<string, Promise<void>>()
  const verify = async (proxy: URL) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const current = await Promise.race([
        currentProxy().catch(() => null),
        new Promise<null>(resolve => {
          timer = setTimeout(() => resolve(null), 3000)
        }),
      ])
      if (!current) throw blocked('未检测到可用的 HTTP 系统代理。')
      if (URL.parse(current)?.href !== proxy.href)
        throw blocked('系统代理与 Claude Code 当前使用的代理不一致。请重新打开会话。')
    } finally {
      clearTimeout(timer)
    }
    await Promise.all([probe(proxy, 'website'), probe(proxy, 'api')])
  }
  return async (env: NodeJS.ProcessEnv): Promise<void> => {
    const proxy = selectedProxy(env)
    let check = pending.get(proxy.href)
    if (!check) {
      check = verify(proxy).finally(() => pending.delete(proxy.href))
      pending.set(proxy.href, check)
    }
    await check
  }
}
