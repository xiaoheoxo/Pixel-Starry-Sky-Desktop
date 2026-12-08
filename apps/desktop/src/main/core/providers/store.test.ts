import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MASKED_SECRET } from '@pixelsky/engine'
import { normalizeBaseUrl, ProviderStore } from './store'
import {
  classifyStatus,
  fetchModels,
  probeProtocols,
  providerHeaders,
  smallModelOf,
  testProvider,
  upstreamUrl,
  type Fetch,
} from './upstream'

const KEY = 'sk-test-secret-a1b2'
const cipher = (available = true) => ({
  available: () => available,
  encrypt: (t: string) => 'enc:' + Buffer.from(t).toString('base64'),
  decrypt: (t: string) => Buffer.from(t.replace(/^enc:/, ''), 'base64').toString(),
})

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'providers-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const input = {
  name: 'DeepSeek 兼容',
  protocol: 'anthropic' as const,
  baseUrl: 'https://api.example.com/anthropic/v1/',
  apiKey: KEY,
  models: [{ id: 'deepseek-chat' }, 'deepseek-reasoner' as never],
  headers: { 'X-Org': 'org-secret-9' },
}

describe('自定义 API 配置存储（docs/ui/custom-api.md §4.2）', () => {
  it('模型的「看图」：存 true / false，自动（null）不存，别的值报错', () => {
    const store = new ProviderStore(dir, cipher())
    const view = store.save({
      ...input,
      models: [
        { id: 'grok-4', images: true },
        { id: 'grok-code', images: false },
        { id: 'auto', images: null },
      ],
    })
    expect(view.models).toEqual([{ id: 'grok-4', images: true }, { id: 'grok-code', images: false }, { id: 'auto' }])
    expect(() => store.save({ ...input, models: [{ id: 'x', images: 'yes' as never }] })).toThrow('看图设置不对')
  })

  it('模型资料（docs/magpie-learn.md 第 1 条）：运行时补上没填的项，手填的优先；查不到的保留，删掉的模型不复活', () => {
    const store = new ProviderStore(dir, cipher())
    const view = store.save({
      ...input,
      protocol: 'responses',
      baseUrl: 'https://api.example.com/v1',
      models: [{ id: 'omni', audio: false }, { id: 'plain' }, { id: 'gone' }],
    })
    // 查询期间用户删了 gone
    store.save({
      ...input,
      id: view.id,
      protocol: 'responses',
      baseUrl: 'https://api.example.com/v1',
      models: [{ id: 'omni', audio: false }, { id: 'plain' }],
    })
    expect(store.setModelInfo({ omni: { context: 64_000, images: true, audio: true }, gone: { context: 8000 } })).toBe(
      true,
    )
    const models = store.resolve(view.id)!.models
    expect(models.map(m => m.id)).toEqual(['omni', 'plain'])
    expect(models[0]).toMatchObject({ images: true, audio: false })
    expect(models[0].contextWindow).toBeUndefined()
    expect(models[0].info).toBeUndefined()
    expect(models[1]).toEqual({ id: 'plain' })
    // 没查到不清掉；同样的资料不重写；读回保留，坏格式丢掉不报错
    expect(store.setModelInfo({})).toBe(false)
    expect(store.setModelInfo({ omni: { context: 64_000, images: true, audio: true } })).toBe(false)
    expect(new ProviderStore(dir, cipher()).get(view.id)?.models[0].info).toEqual({
      context: 64_000,
      images: true,
      audio: true,
    })
    expect(store.save({ ...input, models: [{ id: 'x', info: { context: 'big' } as never }] }).models[0]).toEqual({
      id: 'x',
    })
  })

  it('费用倍率：0 到 10（0 = 免费分组）；1 和空存成 null；编辑时不给就沿用；读回保留', () => {
    const store = new ProviderStore(dir, cipher())
    const view = store.save({ ...input, costMultiplier: 0.3 })
    expect(view.costMultiplier).toBe(0.3)
    expect(store.save({ ...input, id: view.id, name: '改名' }).costMultiplier).toBe(0.3)
    expect(new ProviderStore(dir, cipher()).get(view.id)?.costMultiplier).toBe(0.3)
    expect(store.save({ ...input, id: view.id, costMultiplier: 1 }).costMultiplier).toBeNull()
    expect(store.save({ ...input, id: view.id, costMultiplier: null }).costMultiplier).toBeNull()
    expect(store.save({ ...input, id: view.id, costMultiplier: 0 }).costMultiplier).toBe(0)
    for (const bad of [-1, 11, Number.NaN])
      expect(() => store.save({ ...input, costMultiplier: bad })).toThrow('费用倍率')
  })

  it('Key 和请求头的值只在加密文件里：providers.json、返回给设置页的数据都没有', () => {
    const store = new ProviderStore(dir, cipher())
    const view = store.save(input)
    expect(view).toMatchObject({
      baseUrl: 'https://api.example.com/anthropic',
      auth: 'x-api-key',
      keyHint: 'a1b2',
      headerNames: ['X-Org'],
      models: [{ id: 'deepseek-chat' }, { id: 'deepseek-reasoner' }],
      modelFallback: true,
      insecure: false,
    })
    const plain = readFileSync(join(dir, 'providers.json'), 'utf8')
    const enc = readFileSync(join(dir, 'secrets.json'), 'utf8')
    for (const text of [plain, enc, JSON.stringify(view), JSON.stringify(store.state())]) {
      expect(text).not.toContain(KEY)
      expect(text).not.toContain('org-secret-9')
    }
    // 重启后读回，网关能拿到真实值
    const again = new ProviderStore(dir, cipher())
    expect(again.resolve(view.id)).toMatchObject({ apiKey: KEY, headers: { 'X-Org': 'org-secret-9' } })
  })

  it('后台小模型从列表里删掉后：保存成 null；旧配置里存着删掉的模型名，读回时也纠正', () => {
    const store = new ProviderStore(dir, cipher())
    const models = [{ id: 'review-main' }, { id: 'claude-haiku-retired' }]
    const saved = store.save({ ...input, models, smallModel: 'claude-haiku-retired' })
    expect(saved.smallModel).toBe('claude-haiku-retired')
    const edited = store.save({
      ...input,
      id: saved.id,
      models: [{ id: 'review-main' }],
      smallModel: 'claude-haiku-retired',
    })
    expect(edited.smallModel).toBeNull()
    expect(readFileSync(join(dir, 'providers.json'), 'utf8')).not.toContain('claude-haiku-retired')
    // 只改别的字段（不传 models / smallModel）时同样纠正
    expect(store.save({ ...input, id: saved.id, models: undefined, smallModel: undefined }).smallModel).toBeNull()

    // 旧版本存下来的坏配置
    const file = join(dir, 'providers.json')
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    raw.providers[0].smallModel = 'claude-haiku-retired'
    writeFileSync(file, JSON.stringify(raw))
    expect(new ProviderStore(dir, cipher()).resolve(saved.id)?.smallModel).toBeNull()
  })

  it('后台小模型只认列表里还有的，不然用列表第一个', () => {
    const models = [{ id: 'review-main' }, { id: 'lite' }]
    expect(smallModelOf({ models, smallModel: 'lite' })).toBe('lite')
    expect(smallModelOf({ models, smallModel: 'claude-haiku-retired' })).toBe('review-main')
    expect(smallModelOf({ models, smallModel: null })).toBe('review-main')
    expect(smallModelOf({ models: [], smallModel: 'x' })).toBeNull()
  })

  it('测试连接 / 读取模型用的草稿不要求名称；保存仍然要名称', () => {
    const store = new ProviderStore(dir, cipher())
    expect(store.draft({ ...input, name: '' })).toMatchObject({ name: '未命名接口', apiKey: KEY })
    expect(store.draft({ ...input, name: undefined as never }).name).toBe('未命名接口')
    expect(store.draft(input).name).toBe('DeepSeek 兼容')
    expect(() => store.save({ ...input, name: '  ' })).toThrow('请填写名称')
  })

  it('编辑时 Key 留空不改、请求头打码不改，没列出的请求头删掉；不能换协议', () => {
    const store = new ProviderStore(dir, cipher())
    const { id } = store.save(input)
    store.save({ ...input, id, apiKey: '', headers: { 'X-Org': MASKED_SECRET, 'X-New': 'v' } })
    expect(store.resolve(id)).toMatchObject({ apiKey: KEY, headers: { 'X-Org': 'org-secret-9', 'X-New': 'v' } })
    store.save({ ...input, id, apiKey: undefined, headers: {} })
    expect(store.resolve(id)?.headers).toEqual({})
    expect(() => store.save({ ...input, id, protocol: 'responses' })).toThrow('不能换协议')
    expect(() => store.save({ ...input, id: 'gone' })).toThrow('已经删除')
  })

  it('改了地址的主机：已存的 Key 和请求头不沿用，要重新填；同一主机换路径照常沿用', () => {
    const store = new ProviderStore(dir, cipher())
    const { id } = store.save(input)
    const relay = { ...input, id, baseUrl: 'https://relay.example.net/v1', apiKey: '' }
    expect(() => store.draft({ ...relay, headers: {} })).toThrow('重新填写 API Key')
    expect(() => store.save({ ...relay, apiKey: 'sk-relay-1', headers: { 'X-Org': MASKED_SECRET } })).toThrow('X-Org')
    store.save({ ...input, id, baseUrl: 'https://api.example.com/other/v1', apiKey: '' })
    expect(store.resolve(id)).toMatchObject({ apiKey: KEY, headers: { 'X-Org': 'org-secret-9' } })
    store.save({ ...relay, apiKey: 'sk-relay-1', headers: {} })
    expect(store.resolve(id)?.apiKey).toBe('sk-relay-1')
  })

  it('系统加密不可用时只放内存，不写 secrets.json；重启后 Key 没了', () => {
    const store = new ProviderStore(dir, cipher(false))
    const { id } = store.save(input)
    expect(store.state().persistent).toBe(false)
    expect(store.resolve(id)?.apiKey).toBe(KEY)
    expect(existsSync(join(dir, 'secrets.json'))).toBe(false)
    expect(new ProviderStore(dir, cipher(false)).resolve(id)?.apiKey).toBeNull()
  })

  it('删除接口连同密钥；坏的配置文件不覆盖、给提示', () => {
    const store = new ProviderStore(dir, cipher())
    const { id } = store.save(input)
    store.remove(id)
    expect(store.state().providers).toEqual([])
    expect(new ProviderStore(dir, cipher()).resolve(id)).toBeNull()
    writeFileSync(join(dir, 'providers.json'), '{bad')
    expect(new ProviderStore(dir, cipher()).state().warning).toContain('读不出来')
    expect(readFileSync(join(dir, 'providers.json'), 'utf8')).toBe('{bad')
  })

  it('接口地址：https 都行；http 只允许本机和内网；不能带账号、查询串', () => {
    expect(normalizeBaseUrl('https://api.openai.com/v1/', 'responses')).toBe('https://api.openai.com/v1')
    expect(normalizeBaseUrl('https://api.anthropic.com/v1', 'anthropic')).toBe('https://api.anthropic.com')
    for (const ok of [
      'http://localhost:8080',
      'http://127.0.0.1:3000/v1',
      'http://192.168.1.5',
      'http://10.0.0.2',
      'http://gpu-box',
      'http://[::1]:9000',
    ])
      expect(() => normalizeBaseUrl(ok, 'responses'), ok).not.toThrow()
    for (const bad of [
      'http://api.example.com',
      'http://8.8.8.8',
      'ftp://x',
      'https://u:p@x.com',
      'https://x.com/?k=1',
      'not a url',
    ])
      expect(() => normalizeBaseUrl(bad, 'responses'), bad).toThrow()
  })

  it('请求头：程序自己管的不能改、重复的拒绝', () => {
    const store = new ProviderStore(dir, cipher())
    expect(() => store.save({ ...input, headers: { Authorization: 'x' } })).toThrow('不能改')
    expect(() => store.save({ ...input, headers: { 'x-a': '1', 'X-A': '2' } })).toThrow('重复')
    expect(() => store.save({ ...input, headers: { 'bad name': '1' } })).toThrow('名称不对')
  })
})

describe('Gemini 协议（docs/ui/custom-api.md §15）', () => {
  const g = {
    id: 'g1',
    name: 'Studio',
    template: 'google' as const,
    protocol: 'gemini' as const,
    baseUrl: 'https://gemini.example.com',
    auth: 'x-api-key' as const,
    models: [{ id: 'gemini-3.1-pro' }],
    smallModel: null,
    modelFallback: true,
    headerNames: [],
    createdAt: 0,
    updatedAt: 0,
    apiKey: KEY,
    headers: {},
  }
  it('地址去掉结尾的 /v1beta、/v1；存下来读回仍是 gemini 和 google 模板，不存后台小模型', () => {
    expect(normalizeBaseUrl('https://generativelanguage.googleapis.com/v1beta/', 'gemini')).toBe(
      'https://generativelanguage.googleapis.com',
    )
    expect(normalizeBaseUrl('https://relay.example.com/gemini/v1', 'gemini')).toBe('https://relay.example.com/gemini')
    const store = new ProviderStore(dir, cipher())
    const view = store.save({
      name: 'Studio',
      template: 'google',
      protocol: 'gemini',
      baseUrl: 'https://gemini.example.com/v1beta',
      apiKey: KEY,
      models: [{ id: 'gemini-3.1-pro' }],
      smallModel: 'gemini-3.1-pro',
    })
    expect(view).toMatchObject({ protocol: 'gemini', template: 'google', auth: 'x-api-key', smallModel: null })
    expect(new ProviderStore(dir, cipher()).resolve(view.id)).toMatchObject({
      protocol: 'gemini',
      template: 'google',
      baseUrl: 'https://gemini.example.com',
    })
  })
  it('Key 放 x-goog-api-key（不管认证方式），路径原样拼', () => {
    expect(providerHeaders({ ...g, auth: 'bearer' })).toEqual({ 'x-goog-api-key': KEY })
    expect(upstreamUrl(g, '/v1beta/models/gemini-3.1-pro:generateContent')).toBe(
      'https://gemini.example.com/v1beta/models/gemini-3.1-pro:generateContent',
    )
    expect(classifyStatus(404, 'Not Found', g, null).message).toContain('/v1beta 前面')
  })
  it('读取模型：翻页、去掉 models/ 前缀、只留能 generateContent 的', async () => {
    const urls: string[] = []
    const fetch: Fetch = async url => {
      urls.push(url)
      return new Response(
        JSON.stringify(
          url.includes('pageToken')
            ? { models: [{ name: 'models/gemini-3.8-flash' }] }
            : {
                models: [
                  { name: 'models/gemini-3.1-pro', supportedGenerationMethods: ['generateContent', 'countTokens'] },
                  { name: 'models/text-embedding-004', supportedGenerationMethods: ['embedContent'] },
                ],
                nextPageToken: 'n 2',
              },
        ),
      )
    }
    expect(await fetchModels(g, fetch)).toEqual(['gemini-3.1-pro', 'gemini-3.8-flash'])
    expect(urls).toEqual([
      'https://gemini.example.com/v1beta/models?pageSize=1000',
      'https://gemini.example.com/v1beta/models?pageSize=1000&pageToken=n%202',
    ])
  })
  it('测试连接：generateContent，Key 在头里不在 URL 里', async () => {
    let seen: { url: string; init: RequestInit } | null = null
    const fetch: Fetch = async (url, init) => {
      seen = { url, init }
      return new Response('{}')
    }
    expect(await testProvider(g, fetch)).toEqual({ ok: true, status: 200, model: 'gemini-3.1-pro' })
    expect(seen!.url).toBe('https://gemini.example.com/v1beta/models/gemini-3.1-pro:generateContent')
    expect(new Headers(seen!.init.headers).get('x-goog-api-key')).toBe(KEY)
    expect(JSON.parse(String(seen!.init.body))).toMatchObject({ generationConfig: { maxOutputTokens: 16 } })
  })

  // 用户反馈：本地 router 是 OpenAI 兼容接口，选了 Gemini 协议只得到「地址不对：404」
  const router: Fetch = async (url, init) => {
    const headers = new Headers(init.headers)
    if (!url.includes('/v1/models')) return new Response('Not Found', { status: 404 })
    if (headers.get('authorization') !== `Bearer ${KEY}`) return new Response('{}', { status: 401 })
    return new Response(JSON.stringify({ data: [{ id: 'a' }, { id: 'b' }] }))
  }
  const probes = [
    { protocol: 'gemini', status: 404, models: null, baseUrl: 'http://127.0.0.1:3065' },
    { protocol: 'chat', status: 200, models: 2, baseUrl: 'http://127.0.0.1:3065/v1' },
    { protocol: 'anthropic', status: 401, models: null, baseUrl: 'http://127.0.0.1:3065' },
  ]
  it('测试连接 404：按三种协议各读一次模型列表，告诉界面它其实是哪种接口', async () => {
    const local = { ...g, baseUrl: 'http://127.0.0.1:3065' }
    expect(await probeProtocols(local, router)).toEqual(probes)
    // 没填模型（读模型列表 404）和填了模型（对话请求 404）都带上
    expect(await testProvider({ ...local, models: [] }, router)).toMatchObject({ ok: false, probe: probes })
    expect(await testProvider(local, router)).toMatchObject({
      ok: false,
      status: 404,
      problem: 'not_found',
      probe: probes,
    })
    // 原来填的是 OpenAI 协议的地址（带 /v1）：从同一个根上试，改用后的地址不重复加 /v1
    expect((await probeProtocols({ ...local, baseUrl: 'http://127.0.0.1:3065/v1' }, router))[1]).toEqual(probes[1])
  })
  it('不是 404 不探测：Key 不对时原来的提示就够了；对任何路径都回网页的面板不算读到', async () => {
    let sent = 0
    const denied: Fetch = async () => (sent++, new Response('{}', { status: 401 }))
    expect(await testProvider({ ...g, models: [] }, denied)).not.toHaveProperty('probe')
    expect(await testProvider(g, denied)).not.toHaveProperty('probe')
    // 各只发了原来那一个请求，没把 Key 再按别的协议发三遍
    expect(sent).toBe(2)
    const page: Fetch = async () => new Response('<!doctype html><title>panel</title>')
    expect((await probeProtocols(g, page)).map(x => x.models)).toEqual([null, null, null])
  })
})

describe('发往接口的请求', () => {
  const p = {
    id: 'p1',
    name: '中转',
    template: 'custom' as const,
    protocol: 'responses' as const,
    baseUrl: 'https://relay.example.com/v1',
    auth: 'bearer' as const,
    models: [{ id: 'gpt-5' }],
    smallModel: null,
    modelFallback: true,
    headerNames: [],
    createdAt: 0,
    updatedAt: 0,
    apiKey: KEY,
    headers: {},
  }
  it('地址拼法和认证头', () => {
    expect(upstreamUrl(p, '/v1/responses')).toBe('https://relay.example.com/v1/responses')
    expect(upstreamUrl({ protocol: 'anthropic', baseUrl: 'https://api.anthropic.com' }, '/v1/messages')).toBe(
      'https://api.anthropic.com/v1/messages',
    )
    expect(providerHeaders(p)).toEqual({ authorization: `Bearer ${KEY}` })
    expect(providerHeaders({ ...p, protocol: 'anthropic', auth: 'x-api-key' })).toEqual({
      'x-api-key': KEY,
      'anthropic-version': '2023-06-01',
    })
  })

  it('用户在接口设置里写的头优先、不分大小写：透传的 user-agent 不和用户写的 User-Agent 拼在一起', () => {
    const headers = providerHeaders(
      { ...p, headers: { 'User-Agent': 'MyRelayClient/1.0' } },
      { 'user-agent': 'codex_cli_rs/0.169.0', originator: 'codex_cli_rs' },
    )
    expect(headers).toEqual({
      'User-Agent': 'MyRelayClient/1.0',
      originator: 'codex_cli_rs',
      authorization: `Bearer ${KEY}`,
    })
    // 用户没写：透传的照常带上
    expect(providerHeaders(p, { 'user-agent': 'codex_cli_rs/0.169.0' })['user-agent']).toBe('codex_cli_rs/0.169.0')
  })

  it('错误翻成人话，接口回显的 Key 打码', () => {
    expect(classifyStatus(401, `{"error":{"message":"bad key ${KEY}"}}`, p, 'gpt-5')).toEqual({
      problem: 'auth',
      message: '自定义接口「中转」拒绝了这个 Key（401）：bad key ••••',
    })
    expect(classifyStatus(404, '{"error":{"message":"model gpt-9 not found"}}', p, 'gpt-9').problem).toBe('model')
    expect(classifyStatus(404, 'Not Found', p, null).message).toContain('/v1')
    expect(classifyStatus(429, '{"error":"quota exceeded"}', p, null)).toEqual({
      problem: 'quota',
      message: 'quota exceeded',
    })
  })

  it('测试连接和读取模型：不跟随跳转，超时分类', async () => {
    const calls: { url: string; init: RequestInit }[] = []
    const ok: Fetch = async (url, init) => {
      calls.push({ url, init })
      return new Response(url.endsWith('/models') ? '{"data":[{"id":"b"},{"id":"a"},{"id":"a"}]}' : '{}', {
        status: 200,
      })
    }
    expect(await testProvider(p, ok)).toEqual({ ok: true, status: 200, model: 'gpt-5' })
    expect(JSON.parse(String(calls[0].init.body))).toMatchObject({ model: 'gpt-5', input: 'ping' })
    expect(calls[0].init.redirect).toBe('error')
    expect(await fetchModels(p, ok)).toEqual(['a', 'b'])
    const timeout: Fetch = async () => {
      throw Object.assign(new Error('timed out'), { name: 'TimeoutError' })
    }
    expect(await testProvider(p, timeout)).toMatchObject({ ok: false, problem: 'timeout' })
    const refused: Fetch = async () => {
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } })
    }
    await expect(fetchModels(p, refused)).rejects.toThrow('连接被拒绝')
  })

  it('Anthropic 地址以 /anthropic 结尾：读取模型 404 时去掉 /anthropic 再取，404 提示写明 /anthropic', async () => {
    const deepseek = { ...p, protocol: 'anthropic' as const, baseUrl: 'https://api.deepseek.com/anthropic' }
    const urls: string[] = []
    const fake: Fetch = async url => {
      urls.push(url)
      return url === 'https://api.deepseek.com/v1/models'
        ? new Response('{"data":[{"id":"deepseek-chat"}]}', { status: 200 })
        : new Response('Not Found', { status: 404 })
    }
    expect(await fetchModels(deepseek, fake)).toEqual(['deepseek-chat'])
    expect(urls).toEqual(['https://api.deepseek.com/anthropic/v1/models', 'https://api.deepseek.com/v1/models'])
    // 根上也取不到（404，或根上不认这个 Key）：直说没有模型列表，不说地址不对
    const none: Fetch = async () => new Response('Not Found', { status: 404 })
    await expect(fetchModels(deepseek, none)).rejects.toThrow('没有提供模型列表')
    const rootAuth: Fetch = async url =>
      new Response('{"error":"bad key"}', { status: url.includes('/anthropic/') ? 404 : 401 })
    await expect(fetchModels(deepseek, rootAuth)).rejects.toThrow('没有提供模型列表')
    expect(classifyStatus(404, 'Not Found', deepseek, null).message).toContain('/anthropic 结尾')
    // 别的协议不回退，提示照旧
    urls.length = 0
    await expect(fetchModels({ ...p, baseUrl: 'https://x.example.com/anthropic' }, fake)).rejects.toThrow('/v1')
    expect(urls).toHaveLength(1)
    expect(classifyStatus(404, 'Not Found', p, null).message).not.toContain('/anthropic')
  })
})
