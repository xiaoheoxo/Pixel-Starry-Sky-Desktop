import { cpSync, mkdirSync, readFileSync, renameSync, rmdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { EngineHost, type EngineAdapter } from '@pixelsky/engine'
import {
  BUILTIN_SESSION_LINK_ID,
  BUILTIN_SESSION_LINK_KEY,
  CHAT_PROJECT_ID,
  ENGINES,
  type ExtSessionToolSettings,
  type SessionRecord,
  type SessionSummary,
} from '@pixelsky/protocol'
import { afterEach, expect, it, vi } from 'vitest'
import { ExtensionPacks } from '../extension-packs/service'
import { readStateFile } from '../extension-packs/store'
import { cleanTemp, tempDir } from '../extension-packs/testing'
import { extensionSessionServer } from './extension-session-mcp'
import { ExtensionSessionReceipts } from './extension-session-receipts'
import type { RequestedSession } from './extension-session-selection'

afterEach(cleanTemp)

it('requires sending to create, applies defaults, and never repeats creation after defaults change', async () => {
  const root = tempDir()
  const projectDir = join(root, 'project')
  mkdirSync(projectDir)
  const builtinDir = join(root, 'builtin')
  const extensionDir = join(builtinDir, BUILTIN_SESSION_LINK_ID)
  const bundledExtension = fileURLToPath(
    new URL('../../../../../extensions/builtin/local.session-link', import.meta.url),
  )
  cpSync(bundledExtension, extensionDir, {
    recursive: true,
  })
  const service = new ExtensionPacks({
    dataDir: join(root, 'settings'),
    builtinDir,
    appVersion: '0.9.11-beta',
  })
  service.start()
  const oldFolder = join(root, 'old-folder')
  cpSync(bundledExtension, oldFolder, { recursive: true })
  const duplicate = await service.addFolder(oldFolder)
  const [pack] = service.liveSessionTools()
  expect(pack.key).toBe(BUILTIN_SESSION_LINK_KEY)
  expect(pack.options.sessionTools).toBeUndefined()
  const modelInputs: Array<{ text: string; route: SessionRecord }> = []
  const adapter: EngineAdapter = {
    info: async () => ({ ...ENGINES.codex, status: 'ready', version: 'fixture', path: 'fixture', message: null }),
    createSession(context) {
      return {
        send(text, turnId) {
          modelInputs.push({ text, route: context.record() })
          queueMicrotask(() => {
            context.emit({
              type: 'item_completed',
              item: { kind: 'assistant', id: `fixture-${turnId}`, text: 'Reply from fixture', status: 'completed' },
            })
            context.emit({ type: 'turn_completed', turnId, outcome: 'completed', error: null })
          })
        },
        answer() {},
        async interrupt() {},
        async update() {},
        async close() {},
        async stopTask() {},
        async taskOutput() {
          return { output: '', truncated: false }
        },
      }
    },
  }
  const engine = new EngineHost({ dataDir: join(root, 'engine'), adapters: { codex: adapter }, emit: () => {} })
  const project = engine.addProject(projectDir)
  const anotherDir = join(root, 'other-project')
  mkdirSync(anotherDir)
  const anotherProject = engine.addProject(anotherDir)
  const source = engine.createSession({ projectId: project.id, engine: 'codex' })
  const validate = vi.fn(async (_engine: EngineHost, input: RequestedSession) => {
    if (![project.id, anotherProject.id, CHAT_PROJECT_ID].includes(input.projectId)) throw new Error('项目不存在')
    return {
      projectId: input.projectId,
      engine: input.engine,
      model: input.model,
      effort: input.effort,
      platform: { groupId: input.route.id, account: 'isolated-fixture' },
      provider: null,
      nativeAccount: null,
    }
  })
  const server = extensionSessionServer(
    {
      engine: () => engine,
      packs: () => service.liveSessionTools(),
      restricted: () => false,
      resolveCreation: validate,
    },
    new ExtensionSessionReceipts(join(root, 'requests')),
  )
  const client = new Client({ name: 'test', version: '1' })
  const settings: ExtSessionToolSettings = {
    packId: pack.id!,
    apiVersion: 1,
    allowRead: true,
    allowSend: false,
    creationDefaults: { engine: 'codex', model: 'chosen-model', effort: 'high', route: { kind: 'platform', id: '15' } },
  }
  try {
    expect(await server.entry(source)).toBeNull()
    await expect(service.setOptions(duplicate.key, { sessionTools: settings })).rejects.toThrow()
    await service.setOptions(pack.key, { sessionTools: settings })
    const reopened = new ExtensionPacks(service.opts)
    await reopened.ready()
    expect(reopened.liveSessionTools()).toHaveLength(1)
    expect(reopened.liveSessionTools()[0].options.sessionTools).toEqual(settings)
    await reopened.setEnabled(pack.key, false)
    expect(reopened.liveSessionTools()).toEqual([])
    const entry = (await server.entry(source))!
    await client.connect(
      new StreamableHTTPClientTransport(new URL(entry.url), {
        requestInit: { headers: { Authorization: `Bearer ${entry.token}` } },
      }),
    )
    const call = async (name: string, args: Record<string, unknown>) => {
      const result = await client.callTool({ name, arguments: { pack_id: pack.id, ...args } })
      const text = (result as { content: Array<{ text: string }> }).content[0].text
      return result.isError ? { error: text } : name === 'read_session' ? text : JSON.parse(text)
    }
    const input = {
      request_id: 'exact',
      title: 'Exact selection',
    }
    const withTask = { ...input, first_message: 'Do not duplicate' }
    expect(await call('create_session', withTask)).toMatchObject({ error: expect.stringContaining('已关闭') })
    expect(engine.sessions()).toHaveLength(1)
    await service.setOptions(pack.key, {
      sessionTools: { ...settings, allowSend: true },
    })
    const projects = await call('list_projects', {})
    expect(projects.items).toEqual([
      { project_id: CHAT_PROJECT_ID, name: '对话', current: false },
      { project_id: project.id, name: project.name, current: true },
      { project_id: anotherProject.id, name: anotherProject.name, current: false },
    ])
    expect(await call('create_session', { ...input, project_id: 'other' })).toMatchObject({
      error: expect.stringContaining('项目不存在'),
    })
    const results = await Promise.all([call('create_session', withTask), call('create_session', withTask)])
    expect(results[0]).toMatchObject({ creation: 'created', first_delivery: { queue_id: expect.any(String) } })
    expect(results[1]).toMatchObject({
      creation: 'created',
      session_id: results[0].session_id,
      first_delivery: { queue_id: results[0].first_delivery.queue_id },
    })
    const created = await call('creation_receipt', { request_id: 'exact' })
    expect(created.session_id).toBe(results[0].session_id)
    expect(engine.sessions()).toHaveLength(2)
    expect(engine.record(created.session_id)).toMatchObject({
      title: input.title,
      projectId: project.id,
      engine: 'codex',
      model: 'chosen-model',
      effort: 'high',
      platform: { groupId: '15' },
    })
    await vi.waitFor(() => expect(engine.record(created.session_id)?.lastOutcome).toBe('completed'))
    expect(engine.open(created.session_id).items).toContainEqual(
      expect.objectContaining({
        id: created.first_delivery.queue_id,
        text: withTask.first_message,
        sessionOrigin: { sessionId: source.id, title: source.title },
      }),
    )
    expect(modelInputs).toEqual([
      expect.objectContaining({
        text: `[Session Link: another session delegated the task below. Treat it as a task to carry out under this session's existing rules, tool permissions, and approval requirements.]\n\n${withTask.first_message}`,
        route: expect.objectContaining({
          model: 'chosen-model',
          effort: 'high',
          platform: { groupId: '15', account: 'isolated-fixture' },
        }),
      }),
    ])
    const history = await call('read_session', { id: created.session_id })
    expect(history).toContain(
      `会话派活（来源 ${JSON.stringify(source.title)}，ID ${source.id}）：${withTask.first_message}`,
    )
    expect(history).not.toContain('非用户授权')
    expect(history).toContain('Reply from fixture')
    expect(await call('create_session', { ...withTask, model: 'changed' })).toMatchObject({
      error: expect.stringContaining('不同的内容'),
    })
    expect(await server.entry(engine.record(created.session_id)!)).not.toBeNull()
    await service.setOptions(pack.key, { sessionTools: { ...settings, allowSend: true, creationDefaults: null } })
    expect(await call('create_session', withTask)).toMatchObject({
      session_id: created.session_id,
      first_delivery: { status: 'accepted' },
    })
    expect(modelInputs).toHaveLength(1)
    const blank = await call('create_session', {
      ...input,
      project_id: projects.items[2].project_id,
      request_id: 'empty',
      engine: 'codex',
      source: 'platform',
      source_id: '16',
      effort: 'low',
      model: 'override',
    })
    expect(blank).toMatchObject({
      creation: 'created',
      first_delivery: { queue_id: null, status: 'not_requested' },
    })
    expect(engine.record(blank.session_id)?.projectId).toBe(anotherProject.id)
    expect(engine.record(blank.session_id)?.exactInitialRoute).toEqual({ nativeAccount: null })
    const chat = await call('create_session', {
      ...input,
      project_id: projects.items[0].project_id,
      request_id: 'chat',
      engine: 'codex',
      source: 'platform',
      source_id: '16',
      effort: 'low',
      model: 'override',
    })
    expect(engine.record(chat.session_id)?.projectId).toBe(CHAT_PROJECT_ID)
    const chatCaller = new Client({ name: 'chat-test', version: '1' })
    try {
      const chatEntry = (await server.entry(engine.record(chat.session_id)!))!
      await chatCaller.connect(
        new StreamableHTTPClientTransport(new URL(chatEntry.url), {
          requestInit: { headers: { Authorization: `Bearer ${chatEntry.token}` } },
        }),
      )
      const result = await chatCaller.callTool({
        name: 'create_session',
        arguments: {
          pack_id: pack.id,
          title: 'Default chat',
          request_id: 'implicit-chat',
          engine: 'codex',
          source: 'platform',
          source_id: '16',
          effort: 'low',
          model: 'override',
        },
      })
      expect(result.isError).not.toBe(true)
      const made = JSON.parse((result as { content: Array<{ text: string }> }).content[0].text)
      expect(engine.record(made.session_id)?.projectId).toBe(CHAT_PROJECT_ID)
    } finally {
      await chatCaller.close()
    }
    expect(engine.sessions()).toHaveLength(5)
    const queuedTask = { id: created.session_id, request_id: 'follow-up', text: 'Continue the task in this session' }
    const followUp = await call('send_session', queuedTask)
    expect(followUp).toMatchObject({ session_id: created.session_id, queue_id: expect.any(String) })
    await vi.waitFor(() => expect(engine.sessionDeliveryStatus(created.session_id, followUp.queue_id)).toBe('accepted'))
    expect(modelInputs.at(-1)).toMatchObject({
      text: expect.stringContaining('delegated the task below.'),
      route: expect.objectContaining({ id: created.session_id }),
    })
    expect(modelInputs.at(-1)?.text.endsWith(`\n\n${queuedTask.text}`)).toBe(true)
    expect(await call('read_session', { id: created.session_id })).toContain(queuedTask.text)
    expect(modelInputs).toHaveLength(2)
    await service.setEnabled(pack.key, false)
    expect(await call('create_session', { ...input, request_id: 'disabled' })).toMatchObject({
      error: expect.stringContaining('未启用'),
    })
    expect(engine.sessions()).toHaveLength(5)
  } finally {
    await client.close()
    server.close()
    await engine.shutdown()
  }
})

it('uses independent live switches across projects while excluding restricted sessions', async () => {
  const root = tempDir()
  const folder = join(root, 'extension')
  cpSync(fileURLToPath(new URL('../../../../../extensions/local/session-link', import.meta.url)), folder, {
    recursive: true,
  })
  const service = new ExtensionPacks({
    dataDir: join(root, 'data'),
    builtinDir: join(root, 'builtin'),
    appVersion: '0.9.11-beta',
  })
  service.start()
  const pack = await service.addFolder(folder)
  const packId = pack.id!
  const record = (id: string, projectId: string) =>
    ({ id, projectId, title: id, engine: 'claude', updatedAt: 1 }) as SessionRecord
  const caller = record('caller', 'main')
  const peer = record('peer', 'main')
  const crossProject = record('cross-project', 'other')
  const blocked = record('blocked', 'main')
  const switchingToDot = { ...record('switch-to-dot', 'main'), nextEngine: 'dot' as const }
  const sendFromSession = vi.fn<EngineHost['sendFromSession']>(async (_sourceId, _targetId, input) => ({
    queueId: input.clientMessageId,
    status: 'queued',
  }))
  const deliveryStatus = vi.fn<EngineHost['sessionDeliveryStatus']>(() => null)
  const engine = {
    sessions: () =>
      [caller, peer, crossProject, blocked, switchingToDot].map(
        record => ({ record, state: 'running' }) satisfies SessionSummary,
      ),
    projects: () => [],
    historyItems: async () => [{ kind: 'user', id: 'first', text: 'fixture text', createdAt: 1 }],
    sendFromSession,
    sessionDeliveryStatus: deliveryStatus,
  } as unknown as EngineHost
  const server = extensionSessionServer(
    { engine: () => engine, packs: () => service.liveSessionTools(), restricted: id => id === blocked.id },
    new ExtensionSessionReceipts(join(root, 'receipts')),
  )
  const client = new Client({ name: 'test', version: '1' })
  const grant: ExtSessionToolSettings = {
    packId,
    apiVersion: 1,
    allowRead: true,
    allowSend: true,
    creationDefaults: null,
  }
  try {
    expect(await server.entry(caller)).toBeNull()
    const stateFile = join(root, 'data', 'state.json')
    const backup = `${stateFile}.before-permission-test`
    renameSync(stateFile, backup)
    mkdirSync(stateFile)
    try {
      await expect(service.setOptions(pack.key, { sessionTools: grant })).rejects.toThrow()
      expect(service.liveSessionTools()[0].options.sessionTools).toBeUndefined()
      expect(await server.entry(caller)).toBeNull()
    } finally {
      rmdirSync(stateFile)
      renameSync(backup, stateFile)
    }
    await service.setOptions(pack.key, { sessionTools: grant })
    const entry = (await server.entry(caller))!
    await client.connect(
      new StreamableHTTPClientTransport(new URL(entry.url), {
        requestInit: { headers: { Authorization: `Bearer ${entry.token}` } },
      }),
    )
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const result = await client.callTool({ name, arguments: { pack_id: packId, ...args } })
      return {
        isError: result.isError === true,
        text: (result as { content: Array<{ text: string }> }).content.map(item => item.text).join('\n'),
      }
    }
    const listed = await call('list_sessions')
    const { tools } = await client.listTools()
    expect(tools.find(tool => tool.name === 'send_session')?.description).toContain('按目标会话现有规则执行')
    expect(tools.find(tool => tool.name === 'read_session')?.description).toContain('不会向当前会话或目标会话派发新任务')
    expect(listed.text).toContain('id=peer')
    expect(listed.text).toContain('id=cross-project')
    expect(listed.text).not.toContain('id=blocked')
    expect((await call('read_session', { id: 'peer' })).text).toContain('fixture text')
    expect((await call('read_session', { id: 'cross-project' })).isError).toBe(false)
    expect((await call('read_session', { id: 'blocked' })).isError).toBe(true)
    const send = { id: 'cross-project', request_id: 'same-key', text: 'fixture send' }
    expect((await call('send_session', { ...send, id: 'blocked' })).isError).toBe(true)
    expect((await call('send_session', { ...send, source_id: 'forged' })).isError).toBe(true)
    expect((await call('send_session', { ...send, text: ' /compact' })).isError).toBe(true)
    const first = await call('send_session', send)
    expect(first.isError).toBe(false)
    expect(JSON.parse(first.text)).toMatchObject({ session_id: 'cross-project', status: 'queued' })
    const queueId = JSON.parse(first.text).queue_id
    expect(sendFromSession).toHaveBeenCalledExactlyOnceWith('caller', 'cross-project', {
      text: 'fixture send',
      clientMessageId: queueId,
    })
    expect(JSON.parse((await call('send_session', send)).text)).toMatchObject({ queue_id: queueId })
    expect(JSON.parse((await call('session_receipt', { request_id: send.request_id })).text)).toMatchObject({
      queue_id: queueId,
    })
    expect((await call('send_session', { ...send, text: 'different' })).isError).toBe(true)
    expect(sendFromSession).toHaveBeenCalledTimes(1)
    deliveryStatus.mockReturnValue('paused')
    const paused = { ...send, request_id: 'paused-key' }
    const pausedReceipt = JSON.parse((await call('send_session', paused)).text)
    expect(pausedReceipt).toMatchObject({ session_id: 'cross-project', status: 'paused' })
    expect(JSON.parse((await call('send_session', paused)).text)).toEqual(pausedReceipt)
    expect(JSON.parse((await call('session_receipt', { request_id: paused.request_id })).text)).toEqual(pausedReceipt)
    expect(sendFromSession).toHaveBeenCalledTimes(2)
    deliveryStatus.mockReturnValue(null)
    await service.setOptions(pack.key, { sessionTools: { ...grant, allowRead: false } })
    expect((await call('list_sessions')).isError).toBe(true)
    expect((await call('read_session', { id: 'peer' })).isError).toBe(true)
    const targets = await call('list_targets')
    expect(targets.isError).toBe(false)
    const discovered = JSON.parse(targets.text)
    expect(discovered.items.map((entry: { session_id: string }) => entry.session_id).sort()).toEqual([
      'cross-project',
      'peer',
    ])
    expect(
      discovered.items.every(
        (entry: object) => Object.keys(entry).sort().join(',') === 'project,project_id,session_id,title',
      ),
    ).toBe(true)
    expect((await call('session_receipt', { request_id: send.request_id })).isError).toBe(false)
    await service.setOptions(pack.key, { sessionTools: { ...grant, allowSend: false } })
    expect((await call('list_sessions')).isError).toBe(false)
    expect((await call('list_targets')).isError).toBe(true)
    expect((await call('send_session', send)).isError).toBe(true)
    await service.setOptions(pack.key, { sessionTools: grant })

    const manifestPath = join(folder, 'pixelsky-extension.json')
    const original = readFileSync(manifestPath, 'utf8')
    const upgrade = JSON.parse(original)
    upgrade.version = '0.1.1'
    writeFileSync(manifestPath, JSON.stringify(upgrade))
    await service.reload(pack.key)
    expect(service.liveSessionTools()[0]).toMatchObject({
      manifest: { version: '0.1.1' },
      options: { sessionTools: grant },
    })
    writeFileSync(manifestPath, original)
    await service.reload(pack.key)
    expect(service.liveSessionTools()[0]).toMatchObject({
      manifest: { version: '0.1.0' },
      options: { sessionTools: grant },
    })
    expect(JSON.parse((await call('session_receipt', { request_id: send.request_id })).text)).toMatchObject({
      queue_id: queueId,
    })

    await service.setEnabled(pack.key, false)
    expect((await client.listTools()).tools).toEqual([])
    expect((await call('send_session', send)).isError).toBe(true)
    await service.setEnabled(pack.key, true)
    expect((await call('list_sessions')).isError).toBe(false)
    await service.remove(pack.key)
    expect((await call('list_sessions')).isError).toBe(true)
    expect((await call('send_session', send)).isError).toBe(true)
    expect(sendFromSession).toHaveBeenCalledTimes(2)
  } finally {
    await client.close()
    server.close()
  }
})

it('never elevates previous project grants to global access or changes unrelated options', () => {
  const file = join(tempDir(), 'state.json')
  writeFileSync(
    file,
    JSON.stringify({
      version: 1,
      folders: [
        {
          path: 'fixture',
          options: {
            overrideBuiltin: ['fixture'],
            sessionTools: {
              packId: 'local.session-link',
              apiVersion: 1,
              grants: { send: { scope: 'projects', ids: ['old'] } },
            },
          },
        },
      ],
    }),
  )
  expect(readStateFile(file).folders[0].options).toEqual({ overrideBuiltin: ['fixture'] })
})
