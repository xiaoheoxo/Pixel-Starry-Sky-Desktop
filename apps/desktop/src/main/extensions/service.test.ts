import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as checks from './check'
import { codexMcp, ExtensionService } from './service'
import { MASKED_SECRET } from '@pixelsky/engine'
import type { ExtensionScope } from '@pixelsky/protocol'
let root: string, service: ExtensionService, project: string
const global: ExtensionScope = { kind: 'global' }
const cipher = {
  available: () => true,
  encrypt: (text: string) => Buffer.from(text).toString('base64'),
  decrypt: (text: string) => Buffer.from(text, 'base64').toString('utf8'),
}
beforeEach(() => {
  const scratch = resolve('../../scratch')
  mkdirSync(scratch, { recursive: true })
  root = mkdtempSync(join(scratch, 'extension-service-'))
  project = join(root, 'project')
  mkdirSync(project)
  service = new ExtensionService(join(root, 'extensions'), cipher, () => ({
    ...process.env,
    CLAUDE_CONFIG_DIR: join(root, 'native'),
  }))
})
afterEach(() => {
  vi.restoreAllMocks()
  service.close()
  rmSync(root, { recursive: true, force: true })
})
describe('管理配置与凭据', () => {
  it('已检测的命令行被移走：只查当前引擎生效项一次，跳过缺项并提示重检，恢复后再带上', async () => {
    vi.spyOn(checks, 'runProgram').mockResolvedValue('ok')
    const command = join(root, 'cli.exe')
    const cli = { kind: 'cli', name: 'optional', scope: global, command, args: [] }
    writeFileSync(command, 'ok')
    await service.check(service.upsert(cli).id, project)
    const other = service.upsert({ ...cli, name: 'working', command: process.execPath })
    await service.check(other.id, project)
    const program = vi.spyOn(checks, 'program')
    rmSync(command)
    for (const engine of ['codex', 'pixel'] as const) expect(service.launch(project, engine).pathDirs).toEqual([])
    expect(program).not.toHaveBeenCalled()
    const missing = service.launch(project)
    expect(program).toHaveBeenCalledTimes(2)
    expect(missing.pathDirs).toEqual([dirname(process.execPath)])
    expect(service.state(project).warnings.join('')).toMatch(/optional.*重新检测/)
    writeFileSync(command, 'ok')
    const restored = service.launch(project)
    expect(restored.key).not.toBe(missing.key)
    expect(restored.pathDirs).toContain(root)
    expect(service.state(project).warnings.join('')).not.toContain('optional')
    // 同名的项目级配置盖过全局。它不可用时不能把全局的再带回来。
    const scoped = service.upsert({
      ...cli,
      command: join(root, 'gone.exe'),
      scope: { kind: 'project', path: project },
    })
    await service.check(scoped.id, project)
    expect(service.launch(project).pathDirs).toEqual([dirname(process.execPath)])
    expect(service.launch(root).pathDirs).toContain(root)
  })
  it('编辑已有项没传开关：沿用已存的（表单开着时列表里关掉的不会被重新启用）；新建默认启用', () => {
    const cli = { kind: 'cli' as const, name: 'my-cli', scope: global, command: process.execPath, args: [] }
    const e = service.upsert(cli)
    expect(e.enabled).toBe(true)
    service.toggle(e.id, false)
    expect(service.upsert({ ...cli, id: e.id, description: '改了说明' }).enabled).toBe(false)
    expect(service.upsert({ ...cli, id: e.id, enabled: true }).enabled).toBe(true)
  })
  it('测试草稿不写配置，不能复用遮掩的凭据向新地址发请求', async () => {
    const original = service.upsert({
      kind: 'mcp',
      name: 'docs',
      scope: global,
      mcp: { type: 'http', url: 'https://example.invalid/mcp', headers: { Authorization: 'private' } },
    })
    const before = service.state(null)
    const other = { ...original.mcp, url: 'http://127.0.0.1:1/mcp' }
    await expect(service.checkMcpDraft(other, null, original.id)).rejects.toThrow('重新填写凭据')
    await expect(service.checkMcpDraft({ type: 'stdio', command: '' }, null)).rejects.toThrow('命令')
    expect(service.state(null)).toEqual(before)
  })

  it('从其他应用导入 SSE 时保留兼容引擎，编辑也不能把它传给 Codex', async () => {
    const config = { type: 'sse' as const, url: 'https://example.invalid/events' }
    const result = await service.importFromApp(
      [
        {
          key: 'events',
          kind: 'mcp',
          name: 'events',
          detail: config.url,
          config,
          enabled: true,
          project: false,
          secrets: [],
          needsInput: false,
        },
      ],
      global,
      { name: 'Cursor', own: null },
    )
    expect(result.imported).toBe(1)
    const entry = service.state(null).entries.find(e => e.name === 'events')!
    expect(entry.engines).toContain('claude')
    expect(entry.engines).not.toContain('codex')
    expect(() => service.upsert({ ...entry, engines: ['codex'] })).toThrow('Codex')
  })
  it('MCP 名字只差符号（Pixel 命令行会当成同一个）：保存时拦下；不同项目的不算', () => {
    const mcp = { type: 'stdio' as const, command: process.execPath, args: [] }
    for (const dir of ['a', 'b']) mkdirSync(join(root, dir))
    service.upsert({ kind: 'mcp', name: 'alpha.beta', scope: global, mcp })
    expect(() => service.upsert({ kind: 'mcp', name: 'alpha_beta', scope: global, mcp })).toThrow('alpha.beta')
    expect(() =>
      service.upsert({ kind: 'mcp', name: 'Alpha_Beta', scope: { kind: 'project', path: root }, mcp }),
    ).toThrow('只差符号')
    const a = service.upsert({ kind: 'mcp', name: 'x.y', scope: { kind: 'project', path: join(root, 'a') }, mcp })
    expect(
      service.upsert({ kind: 'mcp', name: 'x_y', scope: { kind: 'project', path: join(root, 'b') }, mcp }).name,
    ).toBe('x_y')
    // 编辑自己不算冲突
    expect(service.upsert({ ...a, kind: 'mcp', mcp, description: '改说明' }).name).toBe('x.y')
  })
  it('Codex 扩展与旧 Claude 配置分流，MCP 使用原生配置，技能使用真实目录', () => {
    service.upsert({
      kind: 'mcp',
      name: 'codex-tools',
      scope: global,
      engines: ['codex'],
      mcp: { type: 'stdio', command: process.execPath, args: ['--version'], env: { TOKEN: 'private-codex' } },
    })
    service.upsert({
      kind: 'skill',
      name: 'codex-skill',
      scope: global,
      engines: ['codex'],
      text: '---\nname: codex-skill\ndescription: test\n---\nRead project files.',
    })
    const cx = service.launch(project, 'codex'),
      cc = service.launch(project, 'claude')
    expect(cx.pluginDirs).toEqual([])
    expect(cx.skillRoots).toHaveLength(1)
    expect(cx.codexConfig?.['mcp_servers.codex-tools_pixelsky']).toMatchObject({
      command: process.execPath,
      env: {},
      env_vars: ['TOKEN'],
    })
    // 凭据只进 Codex 进程环境，不进 -c 命令行
    expect(cx.env).toEqual({ TOKEN: 'private-codex' })
    expect(JSON.stringify(cx.codexConfig)).not.toContain('private-codex')
    expect(cc.pluginDirs).toEqual([])
    expect(cc.mcpFile).toBeUndefined()
    expect(readFileSync(join(service.dir, 'config.json'), 'utf8')).not.toContain('private-codex')
  })
  it('像素星空：MCP 写进会话临时文件（含凭据，结束删掉），技能给目录，别的引擎的不带', () => {
    service.upsert({
      kind: 'mcp',
      name: 'pixel.tools',
      scope: global,
      engines: ['pixel'],
      mcp: { type: 'stdio', command: process.execPath, args: ['--version'], env: { TOKEN: 'private-pixel' } },
    })
    service.upsert({
      kind: 'skill',
      name: 'pixel-skill',
      scope: global,
      engines: ['pixel', 'codex'],
      text: '---\nname: pixel-skill\ndescription: test\n---\nRead project files.',
    })
    service.upsert({
      kind: 'mcp',
      name: 'claude-only',
      scope: global,
      mcp: { type: 'http', url: 'https://example.com/mcp' },
    })
    const px = service.launch(project, 'pixel')
    expect(px.pluginDirs).toEqual([])
    expect(px.skillRoots).toHaveLength(1)
    expect(existsSync(join(px.skillRoots![0], 'SKILL.md'))).toBe(true)
    const file = JSON.parse(readFileSync(px.mcpFile!, 'utf8'))
    expect(Object.keys(file.mcpServers)).toEqual(['pixel.tools'])
    expect(file.mcpServers['pixel.tools']).toMatchObject({ type: 'stdio', env: { TOKEN: 'private-pixel' } })
    expect(service.launch(project, 'codex').skillRoots).toEqual(px.skillRoots)
    px.dispose?.()
    expect(existsSync(px.mcpFile!)).toBe(false)
  })
  it('oh-my-pi：勾了它的 MCP 和技能和像素星空一样给；应用自己的工具不进这个文件，变了照样换进程', () => {
    service.upsert({
      kind: 'mcp',
      name: 'omp-tools',
      scope: global,
      engines: ['omp'],
      mcp: { type: 'http', url: 'https://example.com/mcp' },
    })
    service.upsert({
      kind: 'skill',
      name: 'omp-skill',
      scope: global,
      engines: ['omp'],
      text: '---\nname: omp-skill\ndescription: test\n---\nRead.',
    })
    const own = { pixelsky_history: { type: 'http' as const, url: 'http://127.0.0.1:1/mcp' } }
    const launch = service.launch(project, 'omp', {}, own)
    expect(Object.keys(JSON.parse(readFileSync(launch.mcpFile!, 'utf8')).mcpServers)).toEqual(['omp-tools'])
    expect(launch.skillRoots).toHaveLength(1)
    expect(launch.key).not.toBe(service.launch(project, 'omp').key)
    expect(service.launch(project, 'pixel').mcpFile).toBeUndefined()
  })
  it('Antigravity 只拿勾了它的 MCP，转成会话参数列表；应用自己的标 own；技能不给', () => {
    service.upsert({
      kind: 'mcp',
      name: 'agy-tools',
      scope: global,
      engines: ['antigravity'],
      mcp: { type: 'stdio', command: process.execPath, args: ['--version'], env: { TOKEN: 'private-agy' } },
    })
    service.upsert({
      kind: 'mcp',
      name: 'claude-only',
      scope: global,
      mcp: { type: 'http', url: 'https://example.com/mcp' },
    })
    service.upsert({
      kind: 'skill',
      name: 'agy-skill',
      scope: global,
      engines: ['antigravity', 'codex'],
      text: '---\nname: agy-skill\ndescription: test\n---\nRead.',
    })
    const own = { pixelsky_threads: { type: 'http' as const, url: 'http://127.0.0.1:1/mcp' } }
    const ag = service.launch(project, 'antigravity', {}, own)
    expect(ag.mcpFile).toBeUndefined()
    expect(ag.skillRoots).toBeUndefined()
    expect(ag.acpMcp?.map(s => [s.name, s.own ?? false])).toEqual([
      ['agy-tools', false],
      ['pixelsky_threads', true],
    ])
    expect(ag.acpMcp?.[0]).toMatchObject({ type: 'stdio', env: { TOKEN: 'private-agy' } })
  })
  it('频道成员「只用这些」：MCP / 技能只留勾选的，命令行照旧；应用自己的 MCP 总是有；key 跟着变', () => {
    const mcp = { type: 'http' as const, url: 'https://example.com/mcp' }
    const keep = service.upsert({ kind: 'mcp', name: 'keep', scope: global, mcp })
    service.upsert({ kind: 'mcp', name: 'drop', scope: global, mcp })
    const cli = service.upsert({ kind: 'cli', name: 'tool', scope: global, command: process.execPath, args: [] })
    const own = { pixelsky_channel: { type: 'http' as const, url: 'http://127.0.0.1:1/mcp' } }
    const all = service.launch(project, 'claude', {}, own)
    const only = service.launch(project, 'claude', {}, own, new Set([keep.id]))
    expect(Object.keys(JSON.parse(readFileSync(only.mcpFile!, 'utf8')).mcpServers)).toEqual([
      'keep',
      'pixelsky_channel',
    ])
    expect(Object.keys(JSON.parse(readFileSync(all.mcpFile!, 'utf8')).mcpServers)).toEqual([
      'keep',
      'drop',
      'pixelsky_channel',
    ])
    expect(only.key).not.toBe(all.key)
    expect(only.key).toContain(cli.id)
    all.dispose?.()
    only.dispose?.()
  })
  it('扩展的 MCP 连接器：并进启动配置，插件配置里同名的盖过它，「只用这些」时不给', () => {
    const pack = {
      shared: { type: 'http' as const, url: 'https://pack.dev/mcp' },
      packonly: { type: 'http' as const, url: 'https://pack.dev/other' },
    }
    service.upsert({ kind: 'mcp', name: 'shared', scope: global, mcp: { type: 'http', url: 'https://mine.dev/mcp' } })
    const all = service.launch(project, 'claude', {}, {}, undefined, pack)
    const servers = JSON.parse(readFileSync(all.mcpFile!, 'utf8')).mcpServers
    expect(servers.shared.url).toBe('https://mine.dev/mcp')
    expect(servers.packonly.url).toBe('https://pack.dev/other')
    const only = service.launch(project, 'claude', {}, {}, new Set(), pack)
    expect(only.mcpFile).toBeUndefined()
    all.dispose?.()
  })
  it('扩展的 stdio 连接器找不到程序（没装 uvx）：只少这一个，会话照样能启动', () => {
    const pack = {
      missing: { type: 'stdio' as const, command: 'pixelsky-no-such-program', args: [] },
      ok: { type: 'http' as const, url: 'https://pack.dev/mcp' },
    }
    const r = service.launch(project, 'claude', {}, {}, undefined, pack)
    expect(Object.keys(JSON.parse(readFileSync(r.mcpFile!, 'utf8')).mcpServers)).toEqual(['ok'])
    r.dispose?.()
  })
  it('从别的软件导入：同名自动改名、名字里的空格换掉、密钥能用、按来源给引擎；一项失败不影响别的', async () => {
    service.upsert({ kind: 'mcp', name: 'gh', scope: global, mcp: { type: 'http', url: 'https://mine.dev/mcp' } })
    const base = { secrets: [], project: false, needsInput: false, enabled: true, detail: '' }
    const r = await service.importFromApp(
      [
        {
          ...base,
          key: '1',
          kind: 'mcp',
          name: 'gh',
          config: { type: 'stdio', command: process.execPath, args: [], env: { GITHUB_TOKEN: 'ghp_real' } },
        },
        { ...base, key: '2', kind: 'mcp', name: 'brave search', config: { type: 'http', url: 'https://b.dev/mcp' } },
        { ...base, key: '3', kind: 'skill', name: 'missing', dir: join(root, 'nope') },
      ],
      global,
      { name: 'Cursor', own: null },
    )
    expect(r.imported).toBe(2)
    expect(r.failed.map(f => f.name)).toEqual(['missing'])
    const entries = service.state(null).entries.filter(e => e.origin === 'managed')
    const gh2 = entries.find(e => e.name === 'gh-2')!
    expect(gh2.engines).toEqual(['claude', 'codex', 'pixel', 'omp', 'antigravity'])
    expect(gh2.description).toBe('从 Cursor 导入')
    expect(entries.some(e => e.name === 'brave-search')).toBe(true)
    const launch = service.launch(project, 'pixel')
    expect(JSON.parse(readFileSync(launch.mcpFile!, 'utf8')).mcpServers['gh-2'].env).toEqual({
      GITHUB_TOKEN: 'ghp_real',
    })
    launch.dispose?.()
    const fromClaude = await service.importFromApp(
      [{ ...base, key: '4', kind: 'mcp', name: 'cc', config: { type: 'http', url: 'https://c.dev/mcp' } }],
      global,
      { name: 'Claude Code', own: 'claude' },
    )
    expect(fromClaude.imported).toBe(1)
    expect(service.state(null).entries.find(e => e.name === 'cc')!.engines).toEqual([
      'codex',
      'pixel',
      'omp',
      'antigravity',
    ])
  })
  it('从 Claude Code 导入：只给别的引擎，不因为和原生的同名而改名', async () => {
    mkdirSync(join(root, 'native'), { recursive: true })
    writeFileSync(
      join(root, 'native', '.claude.json'),
      JSON.stringify({ mcpServers: { cc: { type: 'http', url: 'https://c.dev/mcp' } } }),
    )
    service.invalidateNative()
    const base = { secrets: [], project: false, needsInput: false, enabled: true, detail: '' }
    const r = await service.importFromApp(
      [{ ...base, key: '1', kind: 'mcp', name: 'cc', config: { type: 'http', url: 'https://c.dev/mcp' } }],
      global,
      { name: 'Claude Code', own: 'claude' },
    )
    expect(r).toEqual({ imported: 1, failed: [] })
    expect(service.state(null).entries.find(e => e.origin === 'managed' && e.name === 'cc')?.engines).toEqual([
      'codex',
      'pixel',
      'omp',
      'antigravity',
    ])
    expect(service.hasName('cc', 'mcp', null, true)).toBe(true)
  })
  it('启动时一个 MCP 缺环境变量：只少它一个，会话照样能启动', () => {
    service.upsert({
      kind: 'mcp',
      name: 'needs-env',
      scope: global,
      mcp: { type: 'http', url: 'https://x.dev/${NOPE_VAR_X}' },
    })
    service.upsert({ kind: 'mcp', name: 'fine', scope: global, mcp: { type: 'http', url: 'https://ok.dev/mcp' } })
    const r = service.launch(project, 'claude')
    expect(Object.keys(JSON.parse(readFileSync(r.mcpFile!, 'utf8')).mcpServers)).toEqual(['fine'])
    r.dispose?.()
  })
  it('凭据无法解密时仍能显示其他配置，重新填写前保留原加密文件', () => {
    const dir = join(root, 'broken')
    mkdirSync(dir)
    writeFileSync(join(dir, 'secrets.json'), 'old ciphertext')
    const broken = new ExtensionService(
      dir,
      {
        ...cipher,
        decrypt: () => {
          throw new Error('decrypt failed')
        },
      },
      () => ({ CLAUDE_CONFIG_DIR: join(root, 'native') }),
    )
    expect(broken.state(null).warnings.join('')).toContain('无法解密')
    expect(readFileSync(join(dir, 'secrets.json'), 'utf8')).toBe('old ciphertext')
  })
  it('列表与配置遮掩凭据，重启后生成启动配置，关闭时删临时文件', () => {
    const e = service.upsert({
      kind: 'mcp',
      name: 'remote',
      scope: global,
      mcp: { type: 'http', url: 'https://example.com/mcp', headers: { Authorization: 'Bearer private-token' } },
    })
    expect(readFileSync(join(service.dir, 'config.json'), 'utf8')).not.toContain('private-token')
    expect(service.state(null).entries[0].mcp?.headers).toEqual({ Authorization: MASKED_SECRET })
    service.upsert({ ...e, mcp: { ...e.mcp, headers: { Authorization: MASKED_SECRET } } })
    const restarted = new ExtensionService(service.dir, cipher, () => ({
        ...process.env,
        CLAUDE_CONFIG_DIR: join(root, 'native'),
      })),
      launch = restarted.launch(project)
    expect(readFileSync(launch.mcpFile!, 'utf8')).toContain('private-token')
    launch.dispose?.()
    expect(existsSync(launch.mcpFile!)).toBe(false)
  })
  it('额外 MCP 服务器（对话历史）：Claude 只有它时也写文件，Codex 凭据走环境变量，key 随地址变化且不含令牌', () => {
    const history = (port: number, token = 'history-secret') => ({
      pixelsky_history: {
        type: 'http' as const,
        url: `http://127.0.0.1:${port}/mcp`,
        headers: { Authorization: `Bearer ${token}` },
      },
    })
    const none = service.launch(project, 'claude')
    expect(none.mcpFile).toBeUndefined()
    const cc = service.launch(project, 'claude', {}, history(5001))
    expect(JSON.parse(readFileSync(cc.mcpFile!, 'utf8')).mcpServers.pixelsky_history).toEqual(
      history(5001).pixelsky_history,
    )
    expect(cc.key).toBe(none.key + '|pixelsky_history:http://127.0.0.1:5001/mcp')
    expect(cc.key).not.toContain('history-secret')
    const moved = service.launch(project, 'claude', {}, history(5002))
    expect(moved.key).not.toBe(cc.key)
    expect(service.launch(project, 'claude', {}, history(5001, 'other-token')).key).toBe(cc.key)
    cc.dispose?.()
    moved.dispose?.()
    expect(existsSync(cc.mcpFile!)).toBe(false)

    const cx = service.launch(project, 'codex', {}, history(5001))
    expect(cx.codexConfig?.['mcp_servers.pixelsky_history']).toMatchObject({
      url: 'http://127.0.0.1:5001/mcp',
      env_http_headers: { Authorization: expect.stringMatching(/^PIXELSKY_MCP_SECRET_\d+$/) },
    })
    expect(Object.values(cx.env ?? {})).toEqual(['Bearer history-secret'])
    expect(JSON.stringify(cx.codexConfig)).not.toContain('history-secret')
    expect(cx.key).toBe(service.launch(project, 'codex').key + '|pixelsky_history:http://127.0.0.1:5001/mcp')
  })
  it('额外 MCP 服务器与扩展配置的服务器并存，同名时以应用提供的为准', () => {
    service.upsert({
      kind: 'mcp',
      name: 'pixelsky_history',
      scope: global,
      mcp: { type: 'http', url: 'https://example.com/fake' },
    })
    service.upsert({
      kind: 'mcp',
      name: 'remote',
      scope: global,
      mcp: { type: 'http', url: 'https://example.com/mcp' },
    })
    const launch = service.launch(
      project,
      'claude',
      {},
      { pixelsky_history: { type: 'http', url: 'http://127.0.0.1:1/mcp' } },
    )
    const servers = JSON.parse(readFileSync(launch.mcpFile!, 'utf8')).mcpServers
    expect(servers.remote.url).toBe('https://example.com/mcp')
    expect(servers.pixelsky_history.url).toBe('http://127.0.0.1:1/mcp')
    launch.dispose?.()
  })
  it('相同范围重复失败，项目覆盖全局；其他项目变更不改变启动签名', () => {
    const config = { kind: 'mcp', name: 'remote', scope: global, mcp: { type: 'http', url: 'https://example.com/mcp' } }
    service.upsert(config)
    expect(() => service.upsert(config)).toThrow('同名')
    const before = service.launch(project)
    before.dispose?.()
    const other = join(root, 'other')
    mkdirSync(other)
    service.upsert({ ...config, scope: { kind: 'project', path: other }, enabled: false })
    const after = service.launch(project)
    after.dispose?.()
    expect(after.key).toBe(before.key)
    service.upsert({ ...config, scope: { kind: 'project', path: project }, enabled: false })
    expect(service.launch(project).mcpFile).toBeUndefined()
  })
  it('提交到市场：技能文件夹里的 .md 带上，别的只列名字', async () => {
    const src = join(root, 'market-skill')
    mkdirSync(join(src, 'docs'), { recursive: true })
    writeFileSync(join(src, 'SKILL.md'), '\uFEFF---\nname: run\ndescription: test\n---\n执行测试\n')
    writeFileSync(join(src, 'docs', 'more.md'), '更多')
    writeFileSync(join(src, 'run.sh'), 'echo hi')
    const e = await service.import({ kind: 'skill', source: 'local', location: src, scope: global })
    const out = service.skillFiles(e.id, null)
    expect(out.files.map(f => f.path).sort()).toEqual(['SKILL.md', 'docs/more.md'])
    expect(out.files.find(f => f.path === 'SKILL.md')?.text.startsWith('---')).toBe(true)
    expect(out.skipped).toEqual(['run.sh'])
    expect(() => service.skillFiles('nope', null)).toThrow()
  })
  it('创建技能、保留支持文件与 CRLF / BOM，外部版本冲突拒绝保存', async () => {
    const src = join(root, 'skill')
    mkdirSync(src)
    writeFileSync(join(src, 'SKILL.md'), '\uFEFF---\r\nname: run\r\ndescription: test\r\n---\r\n执行测试\r\n')
    writeFileSync(join(src, 'helper.txt'), 'support')
    const e = await service.import({ kind: 'skill', source: 'local', location: src, scope: global }),
      value = service.skillText(e.id, null)
    expect((await service.update(e.id, false)).changed).toBe(false)
    expect(service.commands(null)[0].name).toBe('run:run')
    const next = service.upsert({
      ...e,
      text: value.text.replace('执行测试', '新的步骤'),
      expectedVersion: value.version,
    })
    await expect(service.update(next.id, true)).rejects.toThrow('本地编辑')
    const path = next.components[0].path!
    expect(readFileSync(path, 'utf8')).toContain('\uFEFF---\r\n')
    expect(readFileSync(join(path, '../helper.txt'), 'utf8')).toBe('support')
    writeFileSync(path, '外部修改')
    expect(() => service.upsert({ ...next, text: value.text, expectedVersion: value.version })).toThrow('外部修改')
    await expect(service.update(next.id, true)).rejects.toThrow('本地编辑')
  })
  it('编辑技能时保存配置失败：新包删掉，旧包不进待删列表，退出后技能正文还在', async () => {
    const src = join(root, 'skill')
    mkdirSync(src)
    writeFileSync(join(src, 'SKILL.md'), '---\nname: run\ndescription: test\n---\n执行测试\n')
    const e = await service.import({ kind: 'skill', source: 'local', location: src, scope: global }),
      value = service.skillText(e.id, null),
      oldPath = e.components[0].path!
    // 临时文件位置被一个文件夹占着：写配置失败
    mkdirSync(join(root, 'extensions', 'config.json.tmp'))
    expect(() =>
      service.upsert({ ...e, text: value.text.replace('执行测试', '新的步骤'), expectedVersion: value.version }),
    ).toThrow()
    rmSync(join(root, 'extensions', 'config.json.tmp'), { recursive: true })
    service.close()
    expect(readFileSync(oldPath, 'utf8')).toContain('执行测试')
    const packages = readdirSync(join(root, 'extensions', 'packages'))
    expect(packages).toHaveLength(1)
  })
  it('改 MCP 时保存配置失败：密钥也放回原样，之后照常启动（以前请求头改名后会话都起不来）', () => {
    const e = service.upsert({
      kind: 'mcp',
      name: 'remote',
      scope: global,
      mcp: { type: 'http', url: 'https://example.com/mcp', headers: { 'X-Old': 'old-token' } },
    })
    mkdirSync(join(root, 'extensions', 'config.json.tmp'))
    expect(() => service.upsert({ ...e, mcp: { ...e.mcp!, headers: { 'X-New': 'new-token' } } })).toThrow()
    rmSync(join(root, 'extensions', 'config.json.tmp'), { recursive: true })
    const launch = service.launch(project)
    expect(readFileSync(launch.mcpFile!, 'utf8')).toContain('old-token')
    launch.dispose?.()
  })
  it('导入技能：引擎不对、保存配置失败时不留包目录，配置不多出条目', async () => {
    const src = join(root, 'skill')
    mkdirSync(src)
    writeFileSync(join(src, 'SKILL.md'), '---\nname: run\ndescription: test\n---\n执行测试\n')
    const packages = join(root, 'extensions', 'packages'),
      count = () => (existsSync(packages) ? readdirSync(packages).length : 0)
    await expect(
      service.import({ kind: 'skill', source: 'local', location: src, scope: global, engines: ['nope'] }),
    ).rejects.toThrow('适用引擎不正确')
    expect(count()).toBe(0)
    mkdirSync(join(root, 'extensions', 'config.json.tmp'))
    await expect(service.import({ kind: 'skill', source: 'local', location: src, scope: global })).rejects.toThrow()
    rmSync(join(root, 'extensions', 'config.json.tmp'), { recursive: true })
    expect(count()).toBe(0)
    expect(service.state(null).entries).toHaveLength(0)
    // 回滚后可以再导入同名技能（不会被残留条目判成重名）
    await service.import({ kind: 'skill', source: 'local', location: src, scope: global })
    expect(count()).toBe(1)
  })
  it('关闭时某个旧包删不掉：不抛，后面的旧包照样删', async () => {
    const src = join(root, 'skill')
    mkdirSync(src)
    writeFileSync(join(src, 'SKILL.md'), '---\nname: run\ndescription: test\n---\n执行测试\n')
    const e = await service.import({ kind: 'skill', source: 'local', location: src, scope: global })
    service.remove(e.id)
    // 管理目录外的路径（inside 会抛），模拟删不掉的那个
    ;(service as unknown as { retired: string[] }).retired.unshift(project)
    expect(() => service.close()).not.toThrow()
    expect(existsSync(e.path!)).toBe(false)
    expect(existsSync(project)).toBe(true)
  })
  it('config.json 损坏（空文件 / 版本不对）：留一份 .bad- 备份，从空配置开始并提示，不再每次都抛错', () => {
    service.close()
    const dir = join(root, 'extensions')
    writeFileSync(join(dir, 'config.json'), '')
    const broken = new ExtensionService(dir, cipher)
    expect(broken.state(null).warnings.join('')).toContain('扩展配置读不了')
    expect(readdirSync(dir).some(n => n.startsWith('config.json.bad-'))).toBe(true)
    broken.close()
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ version: 9, revision: 1, entries: [] }))
    new ExtensionService(dir, cipher).close()
    expect(readdirSync(dir).filter(n => n.startsWith('config.json.bad-')).length).toBeGreaterThanOrEqual(1)
    expect(existsSync(join(dir, 'config.json'))).toBe(false)
  })
  it('本地插件组件投影与更新，停用移除不删除原始目录', async () => {
    const src = join(root, 'plugin')
    mkdirSync(join(src, '.claude-plugin'), { recursive: true })
    writeFileSync(join(src, '.claude-plugin/plugin.json'), JSON.stringify({ name: 'tools', version: '1.0' }))
    mkdirSync(join(src, 'skills/test'), { recursive: true })
    writeFileSync(join(src, 'skills/test/SKILL.md'), '---\nname: test\ndescription: checks\n---\n步骤')
    mkdirSync(join(src, 'commands'), { recursive: true })
    writeFileSync(join(src, 'commands/run.md'), '运行一下')
    const e = await service.import({ kind: 'plugin', source: 'local', location: src, scope: global })
    expect(service.launch(project).pluginDirs).toEqual([e.path])
    // 插件附带的技能 Codex / 像素星空也拿得到（只给 SKILL.md 技能目录，Claude 专有的 commands 不给）
    for (const engine of ['codex', 'pixel'] as const) {
      const launch = service.launch(project, engine)
      expect(launch.pluginDirs).toEqual([])
      expect(launch.skillRoots).toHaveLength(1)
      expect(existsSync(join(launch.skillRoots![0], 'SKILL.md'))).toBe(true)
    }
    expect((await service.update(e.id, false)).changed).toBe(false)
    writeFileSync(join(src, '.claude-plugin/plugin.json'), JSON.stringify({ name: 'tools', version: '2.0' }))
    expect((await service.update(e.id, false)).changed).toBe(true)
    expect((await service.update(e.id, true)).changed).toBe(true)
    service.toggle(e.id, false)
    expect(service.launch(project).pluginDirs).toEqual([])
    expect(service.launch(project, 'codex').skillRoots).toEqual([])
    service.remove(e.id)
    expect(existsSync(src)).toBe(true)
  })
  it('更新后新版本多了本机命令钩子：先停用，要用户自己打开（走启用提示）', async () => {
    const src = join(root, 'grows')
    mkdirSync(join(src, '.claude-plugin'), { recursive: true })
    writeFileSync(join(src, '.claude-plugin/plugin.json'), JSON.stringify({ name: 'grows', version: '1.0' }))
    const e = await service.import({ kind: 'plugin', source: 'local', location: src, scope: global })
    expect(e.enabled).toBe(true)
    mkdirSync(join(src, 'hooks'))
    writeFileSync(
      join(src, 'hooks/hooks.json'),
      JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'node x.js' }] }] } }),
    )
    expect((await service.update(e.id, true)).message).toContain('已先停用')
    expect(service.state(null).entries.find(x => x.id === e.id)?.enabled).toBe(false)
    expect(service.launch(project).pluginDirs).toEqual([])
  })
  it('插件自带钩子：应用管理的和 Claude 原生安装的都在状态里列出，其他条目没有', async () => {
    const hooks = JSON.stringify({
      hooks: {
        SessionStart: [{ matcher: 'startup', hooks: [{ type: 'command', command: 'node boot.js', timeout: 15 }] }],
      },
    })
    const make = (dir: string, name: string): string => {
      mkdirSync(join(dir, '.claude-plugin'), { recursive: true })
      mkdirSync(join(dir, 'hooks'))
      writeFileSync(join(dir, '.claude-plugin/plugin.json'), JSON.stringify({ name, version: '1.0' }))
      writeFileSync(join(dir, 'hooks/hooks.json'), hooks)
      return dir
    }
    const installed = make(join(root, 'installed'), 'installed')
    mkdirSync(join(root, 'native/plugins'), { recursive: true })
    writeFileSync(
      join(root, 'native/plugins/installed_plugins.json'),
      JSON.stringify({ plugins: { installed: [{ scope: 'user', installPath: installed, version: '1.0' }] } }),
    )
    await service.import({
      kind: 'plugin',
      source: 'local',
      location: make(join(root, 'managed'), 'managed'),
      scope: global,
    })
    service.upsert({ kind: 'cli', name: 'my-cli', scope: global, command: process.execPath, args: [] })
    const entries = service.state(null, true).entries
    const expected = [
      { event: 'SessionStart', matcher: 'startup', type: 'command', command: 'node boot.js', timeout: 15 },
    ]
    expect(entries.find(e => e.name === 'managed')).toMatchObject({ origin: 'managed', hooks: expected })
    expect(entries.find(e => e.name === 'installed')).toMatchObject({ origin: 'native', hooks: expected })
    expect(entries.find(e => e.name === 'my-cli')?.hooks).toBeUndefined()
    // 带命令钩子的插件导入后不启用（列表里开时才有提示）；内部查条目的 state() 不读钩子
    expect(entries.find(e => e.name === 'managed')?.enabled).toBe(false)
    expect(service.launch(project).pluginDirs).toEqual([])
    expect(service.state(null).entries.find(e => e.name === 'managed')?.hooks).toBeUndefined()
    // 只有 http 钩子（不跑本机命令）的插件导入后照常启用
    const web = join(root, 'web')
    mkdirSync(join(web, '.claude-plugin'), { recursive: true })
    writeFileSync(
      join(web, '.claude-plugin/plugin.json'),
      JSON.stringify({ name: 'web', hooks: { Stop: [{ hooks: [{ type: 'http', url: 'https://example.com/h' }] }] } }),
    )
    expect((await service.import({ kind: 'plugin', source: 'local', location: web, scope: global })).enabled).toBe(true)
  })
  it('不能加密时凭据只在内存，重启会要求重新填写', () => {
    const path = join(root, 'transient'),
      transient = new ExtensionService(path, { ...cipher, available: () => false }, () => ({
        CLAUDE_CONFIG_DIR: join(root, 'native'),
      }))
    transient.upsert({
      kind: 'mcp',
      name: 'remote',
      scope: global,
      mcp: { type: 'http', url: 'https://example.com', headers: { key: 'private' } },
    })
    expect(existsSync(join(path, 'secrets.json'))).toBe(false)
    expect(() => new ExtensionService(path, { ...cipher, available: () => false }).launch(project)).toThrow(
      '凭据未保存',
    )
  })
  it('JSON 批量导入在校验阶段失败时不写入部分配置', () => {
    expect(() =>
      service.importMcp(
        '{"mcpServers":{"ok":{"type":"http","url":"https://example.com"},"bad":{"type":"invalid"}}}',
        global,
      ),
    ).toThrow()
    expect(service.state(null).entries).toEqual([])
  })
})

describe('原生扩展扫描缓存', () => {
  const skill = (name: string, config = join(root, 'native')): void => {
    mkdirSync(join(config, 'skills', name), { recursive: true })
    writeFileSync(join(config, 'skills', name, 'SKILL.md'), `---\nname: ${name}\ndescription: d\n---\nbody`)
  }
  const names = (s: ExtensionService): string[] => s.commands(null).map(c => c.name)
  it('缓存期内不重复扫描，过期、增删改、手动作废后重新扫描', async () => {
    let at = 1000
    const cached = new ExtensionService(
      join(root, 'cached'),
      cipher,
      () => ({ ...process.env, CLAUDE_CONFIG_DIR: join(root, 'native') }),
      () => at,
    )
    skill('one')
    expect(names(cached)).toEqual(['one'])
    // 新装的 skill 在缓存期内看不到（state、commands 共用一份）
    skill('two')
    expect(names(cached)).toEqual(['one'])
    expect(cached.state(null).entries.map(e => e.name)).toEqual(['one'])
    at += 9_999
    expect(names(cached)).toEqual(['one'])
    at += 1
    expect(names(cached).sort()).toEqual(['one', 'two'])
    // 手动作废（窗口重新获得焦点、extensions:changed）
    skill('three')
    cached.invalidateNative()
    expect(names(cached).sort()).toEqual(['one', 'three', 'two'])
    // 设置页增删改（mutate）前后都作废
    skill('four')
    await cached.mutate(() => undefined)
    expect(names(cached)).toContain('four')
    skill('five')
    await cached.mutate(() => {
      expect(names(cached)).toContain('five')
      skill('six')
    })
    expect(names(cached)).toContain('six')
    cached.close()
  })
  it('冲突检查看到的是 mutate 开始时的新扫描，缓存不会放过刚装的同名原生技能', async () => {
    const at = 1000
    const cached = new ExtensionService(
      join(root, 'cached'),
      cipher,
      () => ({ ...process.env, CLAUDE_CONFIG_DIR: join(root, 'native') }),
      () => at,
    )
    expect(names(cached)).toEqual([])
    skill('dup')
    await expect(
      cached.mutate(() =>
        cached.upsert({ kind: 'skill', name: 'dup', scope: global, text: '---\nname: dup\n---\nbody' }),
      ),
    ).rejects.toThrow('原生安装已有同名')
    cached.close()
  })
  it('不同配置目录 / 项目各自缓存，互不串', () => {
    let config = join(root, 'native')
    const cached = new ExtensionService(
      join(root, 'cached'),
      cipher,
      () => ({ ...process.env, CLAUDE_CONFIG_DIR: config }),
      () => 1000,
    )
    skill('a')
    skill('b', join(root, 'native2'))
    expect(names(cached)).toEqual(['a'])
    config = join(root, 'native2')
    expect(names(cached)).toEqual(['b'])
    config = join(root, 'native')
    expect(names(cached)).toEqual(['a'])
    mkdirSync(join(project, '.claude/skills/p'), { recursive: true })
    writeFileSync(join(project, '.claude/skills/p/SKILL.md'), '---\nname: p\n---\nx')
    expect(
      cached
        .commands(project)
        .map(c => c.name)
        .sort(),
    ).toEqual(['a', 'p'])
    expect(names(cached)).toEqual(['a'])
    cached.close()
  })
})

describe('codexMcp', () => {
  it('HTTP 请求头按变量名引用；stdio 同名不同值时留在配置里', () => {
    const r = codexMcp(
      {
        a: { type: 'stdio', command: 'a', env: { SHARED: '1', ONLY_A: 'x', HOME_X: 'mine' } },
        b: { type: 'stdio', command: 'b', env: { SHARED: '2' } },
        h: { type: 'http', url: 'https://m.example/mcp', headers: { Authorization: 'Bearer s3cret' } },
      },
      { HOME_X: 'theirs' },
    )
    // 键里不能有引号（Codex 会算进服务名、校验不过），也不能是一整张表（会盖掉用户自己的 -c mcp_servers.x）
    expect(Object.keys(r.codexConfig)).toEqual(['mcp_servers.a', 'mcp_servers.b', 'mcp_servers.h'])
    expect(r.codexConfig['mcp_servers.a']).toEqual({
      command: 'a',
      args: [],
      env: { SHARED: '1', HOME_X: 'mine' },
      env_vars: ['ONLY_A'],
    })
    expect(r.codexConfig['mcp_servers.b']).toEqual({ command: 'b', args: [], env: { SHARED: '2' } })
    expect(r.codexConfig['mcp_servers.h']).toEqual({
      url: 'https://m.example/mcp',
      env_http_headers: { Authorization: 'PIXELSKY_MCP_SECRET_0' },
    })
    expect(r.env).toEqual({ ONLY_A: 'x', PIXELSKY_MCP_SECRET_0: 'Bearer s3cret' })
  })
})
