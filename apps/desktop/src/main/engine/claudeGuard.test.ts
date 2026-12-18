import { createServer } from 'node:http'
import { expect, it, vi } from 'vitest'
import { createClaudeGuard, probeEndpoint, selectedProxy, acceptsResponse } from './claudeGuard'

const env = { HTTPS_PROXY: 'http://127.0.0.1:7890', NO_PROXY: 'localhost,127.0.0.1,::1' }
it('只使用 CLI 进程的 HTTP 代理，不能确认时不直连', () => {
  expect(selectedProxy(env).port).toBe('7890')
  for (const e of [
    {},
    { ALL_PROXY: 'http://localhost' },
    { https_proxy: 'socks5://localhost' },
    { ...env, NO_PROXY: '*' },
    { ...env, no_proxy: 'localhost,.anthropic.com' },
    { ...env, HTTP_PROXY: 'http://localhost:9000' },
  ])
    expect(() => selectedProxy(e)).toThrow('拦截')
})
it('只认公开文件的正常响应和 API 明确的缺少密钥响应', () => {
  const plain = { 'content-type': 'text/plain; charset=utf-8' }
  const json = { 'content-type': 'application/json' }
  const error = JSON.stringify({
    type: 'error',
    error: { type: 'authentication_error', message: 'x-api-key header is required' },
  })
  expect(acceptsResponse('website', 200, plain, '')).toBe(true)
  expect(acceptsResponse('api', 401, json, error)).toBe(true)
  for (const code of [302, 403, 429, 500]) {
    expect(acceptsResponse('website', code, plain, '')).toBe(false)
    expect(acceptsResponse('api', code, json, error)).toBe(false)
  }
  for (const headers of [
    { 'cf-mitigated': 'challenge' },
    { location: 'https://example.org' },
    { 'content-type': 'text/html' },
  ]) {
    expect(acceptsResponse('website', 200, { ...plain, ...headers }, '')).toBe(false)
    expect(acceptsResponse('api', 401, { ...json, ...headers }, error)).toBe(false)
  }
  for (const body of ['{}', 'bad json', error.replace('x-api-key header is required', 'invalid key')])
    expect(acceptsResponse('api', 401, json, body)).toBe(false)
  expect(acceptsResponse('api', 200, json, error)).toBe(false)
})
it('未开系统代理或与现有 CLI 路线不符时不发请求', async () => {
  const probe = vi.fn(async () => {})
  for (const current of [null, 'http://localhost:9001']) {
    const guard = createClaudeGuard(async () => current, probe)
    await expect(guard(env)).rejects.toThrow('拦截')
  }
  expect(probe).not.toHaveBeenCalled()
})
it('并发检查合并，三项任一失败都拦截，下次操作会重新检查', async () => {
  let proxy: string | null = env.HTTPS_PROXY
  let failed = ''
  const probe = vi.fn(async (p: URL, kind: string) => {
    expect(p.port).toBe('7890')
    if (failed === kind) throw Error('offline')
  })
  const guard = createClaudeGuard(async () => proxy, probe)
  await Promise.all([guard(env), guard(env)])
  expect(probe.mock.calls.map(c => c[1])).toEqual(['website', 'api'])
  proxy = null
  await expect(guard(env)).rejects.toThrow('拦截')
  expect(probe).toHaveBeenCalledTimes(2)
  proxy = env.HTTPS_PROXY
  for (failed of ['website', 'api']) await expect(guard(env)).rejects.toThrow('offline')
  failed = ''
  await guard(env)
  expect(probe).toHaveBeenCalledTimes(8)
})
it('代理拒绝或超时都中止，CONNECT 不传账号信息', async () => {
  const server = createServer()
  const targets: string[] = []
  const headers: string[] = []
  server.on('connect', (req, socket) => {
    targets.push(req.url!)
    headers.push(...Object.keys(req.headers))
    if (targets.length === 1) socket.end('HTTP/1.1 403 Forbidden\r\n\r\n')
    else socket.on('end', () => socket.destroy())
  })
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('listen')
    const proxy = new URL('http://127.0.0.1:' + address.port)
    await expect(probeEndpoint(proxy, 'website', 1000)).rejects.toThrow('拦截')
    await expect(probeEndpoint(proxy, 'api', 200)).rejects.toThrow('拦截')
    expect(targets).toEqual(['claude.ai:443', 'api.anthropic.com:443'])
    expect(headers.every(h => ['connection', 'host'].includes(h))).toBe(true)
  } finally {
    server.close()
  }
})
