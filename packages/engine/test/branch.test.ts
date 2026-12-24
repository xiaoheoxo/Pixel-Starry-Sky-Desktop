// 回退恢复代码 / 撤销、分叉、旁聊（docs/ui/rewind-fork-sidechat.md），用假 Claude（模拟记录链和 rewind_files）
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { EngineId, EngineInfo, HostEvent, Item } from '@pixelsky/protocol'
import { ClaudeAdapter, EngineHost } from '../src'
import type { EngineAdapter, EngineSession, SessionContext } from '../src/adapter'
import { ENGINES } from '../src/registry'
import { helpersExited, parseRewindReply, parseSideAnswer, readRule, sideQuestionArgs } from '../src/claude/helper'
import { claudeArgs } from '../src/claude/session'
import { sidePrompt, sideTranscript } from '../src/host/branch'
import { codexAnchor, type CodexTurnInfo } from '../src/codex/branch'

const FAKE = fileURLToPath(new URL('./fakes/fake-claude.mjs', import.meta.url))

let root: string
let events: HostEvent[]
let hosts: EngineHost[]

function makeHost(
  extraEnv: NodeJS.ProcessEnv = {},
  extraAdapters: Partial<Record<EngineId, EngineAdapter>> = {},
): EngineHost {
  const projectsDir = join(root, 'claude-projects')
  const adapter = new ClaudeAdapter({
    launcher: { command: process.execPath, args: [FAKE] },
    projectsDir,
    env: {
      ...process.env,
      FAKE_CLAUDE_PROJECTS: projectsDir,
      FAKE_CLAUDE_LOG: join(root, 'argv.log'),
      FAKE_CLAUDE_CHAIN: '1',
      FAKE_CLAUDE_CHAIN_LOG: join(root, 'chain.log'),
      ...extraEnv,
    },
  })
  const host = new EngineHost({
    dataDir: join(root, 'data'),
    emit: e => events.push(e),
    idleMs: 60_000,
    adapters: { claude: adapter, ...extraAdapters },
  })
  hosts.push(host)
  return host
}

class StubCodex implements EngineAdapter {
  readonly enginePicksSessionId = true
  async info(): Promise<EngineInfo> {
    return { ...ENGINES.codex, status: 'ready', version: 'stub', path: 'stub', message: null }
  }
  createSession(ctx: SessionContext): EngineSession {
    let n = 0
    return {
      send(text, turnId) {
        if (!ctx.record().engineSessionId) ctx.setEngineSessionId('codex-thread')
        setTimeout(() => {
          ctx.emit({
            type: 'item_completed',
            item: { kind: 'assistant', id: `cx-${++n}`, text: `codex:${text}`, status: 'completed' },
          })
          ctx.emit({ type: 'turn_completed', turnId, outcome: 'completed', error: null })
        }, 0)
      },
      async interrupt() {},
      answer() {},
      async update() {},
      async close() {},
    }
  }
}

/** 带轮次的假 Codex：每条消息一轮（turn-1、turn-2…，clientId 是我们的条目 id），截断点按真的 codexAnchor 算 */
class ThreadCodex extends StubCodex {
  readonly turns: CodexTurnInfo[] = []
  readonly sent: string[] = []
  createSession(ctx: SessionContext): EngineSession {
    const inner = super.createSession(ctx)
    return {
      ...inner,
      send: (text, turnId, userItemId, ...rest) => {
        this.sent.push(text)
        this.turns.push({ id: `turn-${this.turns.length + 1}`, clientIds: [userItemId] })
        inner.send(text, turnId, userItemId, ...rest)
      },
    }
  }
  rewindAnchor(
    _record: unknown,
    userItemIds: string[],
  ): ReturnType<typeof codexAnchor> | Promise<ReturnType<typeof codexAnchor>> {
    return codexAnchor(this.turns, userItemIds)
  }
}

const spawnArgs = (): string[][] =>
  readFileSync(join(root, 'argv.log'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map(l => JSON.parse(l) as string[])
const visible = (): string[][] =>
  readFileSync(join(root, 'chain.log'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map(l => JSON.parse(l) as string[])
const turnsDone = (id: string): number =>
  events.filter(e => e.kind === 'session' && e.sessionId === id && e.event.type === 'turn_completed').length
const userTexts = (host: EngineHost, id: string): string[] =>
  host.open(id).items.flatMap(i => (i.kind === 'user' ? [i.text] : []))

async function waitFor<T>(pick: () => T | undefined | null | false, timeoutMs = 10_000): Promise<T> {
  const start = Date.now()
  for (;;) {
    const v = pick()
    if (v) return v
    if (Date.now() - start > timeoutMs) throw new Error('等待超时')
    await new Promise(r => setTimeout(r, 20))
  }
}

async function conversation(host: EngineHost, texts: string[]) {
  const project = host.addProject(mkdtempSync(join(root, 'proj-')))
  const record = host.createSession({ projectId: project.id, permissionMode: 'ask', effort: 'high' })
  for (const [i, text] of texts.entries()) {
    await host.send(record.id, { text, clientMessageId: `m${i}` })
    await waitFor(() => turnsDone(record.id) === i + 1)
  }
  return { record, cwd: project.path }
}

/** 在记录末尾加一条压缩分界，之前的条目 Claude Code 就加载不到了；返回记录文件 */
function compact(cwd: string, sid: string): string {
  const file = join(root, 'claude-projects', cwd.replace(/[^A-Za-z0-9]/g, '-'), `${sid}.jsonl`)
  appendFileSync(
    file,
    JSON.stringify({ type: 'system', subtype: 'compact_boundary', uuid: 'b1', parentUuid: null }) + '\n',
  )
  return file
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'pixelsky-branch-'))
  events = []
  hosts = []
})

afterEach(async () => {
  await Promise.all(hosts.map(h => h.shutdown()))
  await helpersExited()
  rmSync(root, { recursive: true, force: true })
})

describe('辅助进程的参数和回复', () => {
  it('rewind_files 回复：文件列表、没有检查点、其他失败', () => {
    expect(parseRewindReply({ canRewind: true, filesChanged: ['/a', 3], insertions: 2, deletions: 1 })).toEqual({
      ok: true,
      files: ['/a'],
      insertions: 2,
      deletions: 1,
    })
    expect(parseRewindReply({ canRewind: false, error: 'No file checkpoint found for this message.' })).toMatchObject({
      ok: false,
      reason: 'no-checkpoint',
    })
    expect(parseRewindReply({ canRewind: false, error: 'disk full' })).toMatchObject({ ok: false, reason: 'failed' })
  })

  it('旁聊：不保存、没有工具、带模型；结果 JSON，is_error 当错误', () => {
    expect(sideQuestionArgs(['--resume', 's'], 'opus')).toEqual([
      '-p',
      '--output-format',
      'json',
      '--resume',
      's',
      '--fork-session',
      '--no-session-persistence',
      '--tools',
      '',
      '--model',
      'opus',
    ])
    expect(parseSideAnswer('noise\n{"type":"result","result":"好","is_error":false}\n')).toBe('好')
    expect(() => parseSideAnswer('{"result":"额度用完","is_error":true}')).toThrow('额度用完')
    expect(sidePrompt('再问', [{ question: '先问', answer: '先答' }])).toMatch(/问：先问\n答：先答\n\n问：再问$/)
  })

  it('旁聊能查东西时：工具是只读白名单、不起 MCP、按每次询问（没人答就是拒绝），项目外只放行用户附上的文件', () => {
    const args = sideQuestionArgs(['--resume', 's'], null, { paths: ['D:\\下载\\a (1)[2].txt'] })
    expect(args[args.indexOf('--tools') + 1]).toBe('Read,Grep,Glob,WebSearch,WebFetch')
    expect(args[args.indexOf('--permission-mode') + 1]).toBe('default')
    expect(args).toContain('--strict-mcp-config')
    expect(args.slice(args.indexOf('--allowedTools') + 1)).toEqual([
      'WebSearch',
      'WebFetch',
      'Read(//d/下载/a (1)?2?.txt)',
    ])
    expect(readRule('/home/me/a.txt')).toBe('Read(//home/me/a.txt)')
    expect(parseSideAnswer('{"type":"assistant"}\n{"type":"result","result":"好"}\n{"type":"system"}\n')).toBe('好')
  })

  it('分叉的启动参数：从原会话的截断点复制，用新 id 保存', () => {
    const settings = {
      model: null,
      effort: null,
      permissionMode: 'ask' as const,
      ultracode: false,
      fast: false,
      thinkingSummaries: true,
    }
    const args = claudeArgs(settings, 'new', false, undefined, null, { from: 'old', at: 'u1' })
    expect(args.slice(-6)).toEqual([
      '--resume',
      'old',
      '--fork-session',
      '--session-id',
      'new',
      '--resume-session-at=u1',
    ])
  })
})

describe('回退：对话 / 代码 / 两者，撤销', () => {
  it('预览列出要还原的文件；两者都恢复后文件和对话都回去，撤销后都回来', async () => {
    const file = join(root, 'a.txt')
    const host = makeHost({ FAKE_CLAUDE_REWIND: JSON.stringify({ file, content: 'old' }) })
    const { record } = await conversation(host, ['一', '二', '三'])
    writeFileSync(file, 'new')
    const preview = await host.rewindPreview(record.id, 'm1')
    expect(preview.code).toEqual({ ok: true, files: [file], insertions: 1, deletions: 2, undoable: true })

    const result = await host.rewind(record.id, 'm1', { conversation: true, code: true })
    expect(result).toEqual({ text: '二', filesRestored: 1, undoable: true })
    expect(readFileSync(file, 'utf8')).toBe('old')
    expect(userTexts(host, record.id)).toEqual(['一'])
    expect(host.open(record.id).record.pendingRewind).toBeTruthy()
    // 列表里的「最后一句回复」退回到保留的最后一轮
    expect(host.open(record.id).record.lastReply).toBe('收到：一')

    await host.undoRewind(record.id)
    expect(readFileSync(file, 'utf8')).toBe('new')
    expect(userTexts(host, record.id)).toEqual(['一', '二', '三'])
    expect(host.open(record.id).record.pendingRewind).toBeNull()
    expect(host.open(record.id).record.lastReply).toBe('收到：三')
    // 撤销后接着聊，上下文是完整的
    await host.send(record.id, { text: '四', clientMessageId: 'm3' })
    await waitFor(() => turnsDone(record.id) === 4)
    expect(visible().at(-1)).toEqual(['一', '二', '三'])
    await expect(host.undoRewind(record.id)).rejects.toThrow('不能撤销')
  })

  it('辅助进程不加载 hook / 插件 / MCP；还原只起一个进程；拿到回复就返回，不等进程退出（GitHub #35）', async () => {
    const file = join(root, 'c.txt')
    const host = makeHost({
      FAKE_CLAUDE_REWIND: JSON.stringify({ file, content: 'old' }),
      FAKE_CLAUDE_HELPER_LINGER: '1',
    })
    const { record } = await conversation(host, ['一', '二'])
    writeFileSync(file, 'new')
    const helpers = (): string[][] => spawnArgs().filter(a => a.includes('--bare'))
    const started = Date.now()
    await expect(host.rewindPreview(record.id, 'm1')).resolves.toMatchObject({ code: { ok: true, files: [file] } })
    // 辅助进程关了 stdin 也不退（3 秒后才被强制结束），预览不等它
    expect(Date.now() - started).toBeLessThan(2_500)
    expect(helpers()).toHaveLength(1)
    expect(helpers()[0]).toEqual(expect.arrayContaining(['--strict-mcp-config', '--resume']))
    const result = await host.rewind(record.id, 'm1', { conversation: false, code: true })
    expect(result).toMatchObject({ filesRestored: 1, undoable: true })
    expect(readFileSync(file, 'utf8')).toBe('old')
    expect(helpers()).toHaveLength(2)
    await host.undoRewind(record.id)
    expect(readFileSync(file, 'utf8')).toBe('new')
  }, 20_000)

  it('只恢复代码：对话不动；还原时文件不存在，撤销时删掉', async () => {
    const file = join(root, 'b.txt')
    const host = makeHost({ FAKE_CLAUDE_REWIND: JSON.stringify({ file, content: 'restored' }) })
    const { record } = await conversation(host, ['一', '二'])
    const result = await host.rewind(record.id, 'm1', { conversation: false, code: true })
    expect(result).toEqual({ text: '', filesRestored: 1, undoable: true })
    expect(userTexts(host, record.id)).toEqual(['一', '二'])
    expect(readFileSync(file, 'utf8')).toBe('restored')
    await host.undoRewind(record.id)
    expect(existsSync(file)).toBe(false)
  })

  it('删除会话时放掉它的撤销记录', async () => {
    const file = join(root, 'c.txt')
    const host = makeHost({ FAKE_CLAUDE_REWIND: JSON.stringify({ file, content: 'restored' }) })
    const { record } = await conversation(host, ['一', '二'])
    await host.rewind(record.id, 'm1', { conversation: true, code: true })
    const undo = (host as unknown as { m: { branch: { undo: Map<string, unknown> } } }).m.branch.undo
    expect(undo.has(record.id)).toBe(true)
    await host.deleteSession(record.id)
    expect(undo.has(record.id)).toBe(false)
  })

  it('没有检查点：预览说明原因；只恢复代码时报错且什么都不改，同时回退对话时对话照样回退（GitHub #82）', async () => {
    const host = makeHost()
    const { record } = await conversation(host, ['一', '二'])
    await expect(host.rewindPreview(record.id, 'm1')).resolves.toMatchObject({
      code: { ok: false, reason: 'no-checkpoint' },
    })
    await expect(host.rewind(record.id, 'm1', { conversation: false, code: true })).rejects.toThrow('检查点')
    expect(userTexts(host, record.id)).toEqual(['一', '二'])
    const result = await host.rewind(record.id, 'm1', { conversation: true, code: true })
    expect(result).toMatchObject({ text: '二', undoable: true, codeSkipped: expect.stringContaining('检查点') })
    expect(result.filesRestored).toBeUndefined()
    expect(userTexts(host, record.id)).toEqual(['一'])
    await host.undoRewind(record.id)
    expect(userTexts(host, record.id)).toEqual(['一', '二'])
  })

  it('辅助进程按当前分支读：记录的 last-prompt 指向当前末端；回退了还没发时截到回退点（GitHub #82）', async () => {
    const file = join(root, 'd.txt')
    const host = makeHost({ FAKE_CLAUDE_REWIND: JSON.stringify({ file, content: 'old' }) })
    const { record, cwd } = await conversation(host, ['一', '二', '三'])
    const sid = host.open(record.id).record.engineSessionId!
    const transcript = join(root, 'claude-projects', cwd.replace(/[^A-Za-z0-9]/g, '-'), `${sid}.jsonl`)
    const entries = (): { type?: string; uuid?: string; leafUuid?: string; lastPrompt?: string }[] =>
      readFileSync(transcript, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map(l => JSON.parse(l))
    const leaf = (): string => entries().findLast(e => e.type === 'user' || e.type === 'assistant')!.uuid!
    const lastPrompts = () => entries().filter(e => e.type === 'last-prompt')
    const atArg = (): string | undefined =>
      spawnArgs()
        .filter(a => a.includes('--bare'))
        .at(-1)
        ?.find(a => a.startsWith('--resume-session-at='))

    await host.rewindPreview(record.id, 'm2')
    expect(atArg()).toBeUndefined()
    expect(lastPrompts().at(-1)).toMatchObject({ leafUuid: leaf(), sessionId: sid })
    // 已经指着当前末端：不重复写
    await host.rewindPreview(record.id, 'm1')
    expect(lastPrompts()).toHaveLength(1)

    // 回退了还没发：截到回退点，不动 last-prompt（回退时会话进程退出，自己记了一条旧分支的末端）
    await host.rewind(record.id, 'm1')
    const pending = host.open(record.id).record.pendingRewind!
    const written = lastPrompts().length
    await host.rewindPreview(record.id, 'm0')
    expect(atArg()).toBe(`--resume-session-at=${pending}`)
    expect(lastPrompts()).toHaveLength(written)

    // 接着聊（会话进程还开着）：新分支写在旧分支后面，last-prompt 改指新分支的末端
    await host.send(record.id, { text: '六', clientMessageId: 'm6' })
    await waitFor(() => turnsDone(record.id) === 4)
    await host.rewindPreview(record.id, 'm6')
    expect(atArg()).toBeUndefined()
    expect(lastPrompts().at(-1)?.leafUuid).toBe(leaf())
    expect(lastPrompts()).toHaveLength(written + 1)
  })

  it('这条消息在上下文压缩之前：预览写明是压缩的缘故，同时回退对话时对话照样回退（GitHub #82）', async () => {
    const host = makeHost()
    const { record, cwd } = await conversation(host, ['一', '二'])
    const file = compact(cwd, host.open(record.id).record.engineSessionId!)
    // 压缩之后 Claude Code 会接着写一条摘要
    appendFileSync(file, JSON.stringify({ type: 'user', uuid: 's1', parentUuid: 'b1', isCompactSummary: true }) + '\n')
    await expect(host.rewindPreview(record.id, 'm0')).resolves.toMatchObject({
      code: { ok: false, reason: 'compacted' },
    })
    const result = await host.rewind(record.id, 'm1', { conversation: true, code: true })
    expect(result.codeSkipped).toContain('上下文压缩之前')
    expect(userTexts(host, record.id)).toEqual(['一'])
  })

  it('截断点在上下文压缩之前：复制记录到截断点，换新的引擎会话接上，原记录不动（§2.4）', async () => {
    const host = makeHost()
    const { record, cwd } = await conversation(host, ['一', '二', '三'])
    const sid = host.open(record.id).record.engineSessionId!
    const source = compact(cwd, sid)
    const before = readFileSync(source, 'utf8')
    await host.rewind(record.id, 'm1')
    await host.send(record.id, { text: '改', clientMessageId: 'x' })
    await waitFor(() => turnsDone(record.id) === 4)
    expect(visible().at(-1)).toEqual(['一'])
    const after = host.open(record.id)
    expect(after.record.engineSessionId).not.toBe(sid)
    expect(after.record.pendingRewind).toBeNull()
    expect(after.items.some(i => i.kind === 'notice')).toBe(false)
    // 原记录的消息一条不动（会话进程退出时 Claude Code 自己会在末尾记一条 last-prompt）
    const messages = (text: string): string[] => text.split('\n').filter(l => l && !l.includes('"last-prompt"'))
    expect(messages(readFileSync(source, 'utf8'))).toEqual(messages(before))
  })

  it('回退后发了新消息就不能撤销', async () => {
    const host = makeHost()
    const { record } = await conversation(host, ['一', '二'])
    await host.rewind(record.id, 'm1')
    await host.send(record.id, { text: '改', clientMessageId: 'x' })
    await waitFor(() => turnsDone(record.id) === 3)
    await expect(host.undoRewind(record.id)).rejects.toThrow('不能撤销')
    expect(userTexts(host, record.id)).toEqual(['一', '改'])
  })
})

describe('分叉', () => {
  it('新会话带上这条消息之前的对话，引擎从截断点复制，原会话不变', async () => {
    const host = makeHost()
    const { record } = await conversation(host, ['一', '二', '三'])
    const forked = await host.forkSession(record.id, 'm2')
    expect(forked.text).toBe('三')
    const title = host.open(record.id).record.title
    expect(forked.record).toMatchObject({ title: `${title}（分支）`, forkedFrom: { sessionId: record.id, title } })
    expect(forked.record.pendingFork?.from).toBe(host.open(record.id).record.engineSessionId)
    expect(userTexts(host, forked.record.id)).toEqual(['一', '二'])
    expect(userTexts(host, record.id)).toEqual(['一', '二', '三'])
    // 预览用截断点之前最后一轮的回复，不沿用原会话的
    expect(forked.record.lastReply).toBe('收到：二')
    expect(host.open(record.id).record.lastReply).toBe('收到：三')

    await host.send(forked.record.id, { text: '另一条路', clientMessageId: 'f1' })
    await waitFor(() => turnsDone(forked.record.id) === 1)
    const args = spawnArgs().at(-1)!
    expect(args).toContain('--fork-session')
    expect(args).toContain('--session-id')
    expect(visible().at(-1)).toEqual(['一', '二'])
    expect(host.open(forked.record.id).record.pendingFork).toBeNull()
    expect(userTexts(host, forked.record.id)).toEqual(['一', '二', '另一条路'])
  })

  it('截断点在上下文压缩之前：自己复制记录到截断点，用 --resume 接上（§2.4）', async () => {
    const host = makeHost()
    const { record, cwd } = await conversation(host, ['一', '二', '三'])
    const source = compact(cwd, host.open(record.id).record.engineSessionId!)
    const before = readFileSync(source, 'utf8')
    const forked = await host.forkSession(record.id, 'm2')
    await host.send(forked.record.id, { text: '另一条路', clientMessageId: 'f1' })
    await waitFor(() => turnsDone(forked.record.id) === 1)
    const args = spawnArgs().at(-1)!
    expect(args).not.toContain('--fork-session')
    expect(args.slice(args.indexOf('--resume'), args.indexOf('--resume') + 2)).toEqual([
      '--resume',
      forked.record.engineSessionId,
    ])
    expect(visible().at(-1)).toEqual(['一', '二'])
    expect(host.open(forked.record.id).record.pendingFork).toBeNull()
    expect(host.open(forked.record.id).items.some(i => i.kind === 'notice')).toBe(false)
    expect(readFileSync(source, 'utf8')).toBe(before)
  })

  it('分叉第一条消息：空的新会话，不带截断点', async () => {
    const host = makeHost()
    const { record } = await conversation(host, ['一'])
    const forked = await host.forkSession(record.id, 'm0')
    expect(host.open(forked.record.id).items).toEqual([])
    expect(forked.record.pendingFork).toBeNull()
    expect(forked.record.lastReply).toBeNull()
  })
})

describe('开分支（docs/ui/branch-merge.md）', () => {
  const branch = { copyId: 'copy-1', gitBranch: 'pixelsky/try', baseBranch: 'main', startCommit: 'abc' }

  it('带上整个会话：截在记录末端，输入框是空的', async () => {
    const host = makeHost()
    const { record } = await conversation(host, ['一', '二'])
    const forked = await host.forkSession(record.id, null, '整个')
    expect(forked.text).toBe('')
    expect(userTexts(host, forked.record.id)).toEqual(['一', '二'])
    expect(forked.record.pendingFork?.at).toBeTruthy()
    await host.send(forked.record.id, { text: '接着', clientMessageId: 'f1' })
    await waitFor(() => turnsDone(forked.record.id) === 1)
    expect(visible().at(-1)).toEqual(['一', '二'])
  })

  it('回退了还没发就带上整个会话：截在回退点，不带刚回退掉的轮次', async () => {
    const host = makeHost()
    const { record } = await conversation(host, ['一', '二', '三'])
    await host.rewind(record.id, 'm2')
    const pending = host.open(record.id).record.pendingRewind
    expect(pending).toBeTruthy()
    const forked = await host.forkSession(record.id, null, '整个')
    expect(forked.record.pendingFork).toEqual({ from: host.open(record.id).record.engineSessionId, at: pending })
    expect(userTexts(host, forked.record.id)).toEqual(['一', '二'])
    await host.send(forked.record.id, { text: '接着', clientMessageId: 'f1' })
    await waitFor(() => turnsDone(forked.record.id) === 1)
    expect(visible().at(-1)).toEqual(['一', '二'])
  })

  it('带上整个会话：直接复制来源的条目文件，不重新序列化（同一条目写过的几行也照原样带过去）', async () => {
    const codex = new ThreadCodex()
    const host = makeHost({}, { codex })
    const project = host.addProject(mkdtempSync(join(root, 'proj-')))
    const record = host.createSession({ projectId: project.id, engine: 'codex' })
    for (const [i, text] of ['一', '二'].entries()) {
      await host.send(record.id, { text, clientMessageId: `m${i}` })
      await waitFor(() => turnsDone(record.id) === i + 1)
    }
    const file = (id: string) => join(root, 'data', 'sessions', id, 'items.jsonl')
    // 真实文件里同一条目开始、完成各写一行：重新序列化会去重，复制的才逐字节相同
    const last = readFileSync(file(record.id), 'utf8').trimEnd().split('\n').at(-1)!
    appendFileSync(file(record.id), last + '\n')
    const forked = await host.forkSession(record.id, null, '整个')
    expect(readFileSync(file(forked.record.id), 'utf8')).toBe(readFileSync(file(record.id), 'utf8'))
    expect(host.open(forked.record.id).items).toEqual(host.open(record.id).items)
  })

  it('带上整个会话、找截断点的期间来源又发了消息：只带分叉时的条目，不复制变了的文件', async () => {
    class SlowAnchor extends ThreadCodex {
      during: (() => Promise<void>) | null = null
      async rewindAnchor(record: unknown, userItemIds: string[]) {
        const run = this.during
        this.during = null
        await run?.()
        return super.rewindAnchor(record, userItemIds)
      }
    }
    const codex = new SlowAnchor()
    const host = makeHost({}, { codex })
    const project = host.addProject(mkdtempSync(join(root, 'proj-')))
    const record = host.createSession({ projectId: project.id, engine: 'codex' })
    for (const [i, text] of ['一', '二'].entries()) {
      await host.send(record.id, { text, clientMessageId: `m${i}` })
      await waitFor(() => turnsDone(record.id) === i + 1)
    }
    codex.during = async () => {
      await host.send(record.id, { text: '三', clientMessageId: 'm2' })
      await waitFor(() => turnsDone(record.id) === 3)
    }
    const forked = await host.forkSession(record.id, null, '整个')
    expect(userTexts(host, record.id)).toEqual(['一', '二', '三'])
    expect(userTexts(host, forked.record.id)).toEqual(['一', '二'])
  })

  it('Codex：回退了还没发就带上整个会话，截在回退点（线程现在的最后一轮是刚回退掉的）', async () => {
    const codex = new ThreadCodex()
    const host = makeHost({}, { codex })
    const project = host.addProject(mkdtempSync(join(root, 'proj-')))
    const record = host.createSession({ projectId: project.id, engine: 'codex' })
    for (const [i, text] of ['一', '二', '三'].entries()) {
      await host.send(record.id, { text, clientMessageId: `m${i}` })
      await waitFor(() => turnsDone(record.id) === i + 1)
    }
    await host.rewind(record.id, 'm2')
    expect(host.open(record.id).record.pendingRewind).toBe('turn-2')
    const forked = await host.forkSession(record.id, null, '整个')
    expect(forked.record.pendingFork).toEqual({ from: 'codex-thread', at: 'turn-2' })
    expect(forked.record.engineSessions?.codex?.seen).not.toBeNull()
    // 从某条消息开分支照常按线程的轮次找
    const fromItem = await host.forkSession(record.id, 'm1')
    expect(fromItem.record.pendingFork).toEqual({ from: 'codex-thread', at: 'turn-1' })
  })

  it('合并摘要不加在斜杠命令前面：命令原样发，摘要留给下一条普通消息', async () => {
    const codex = new ThreadCodex()
    const host = makeHost({}, { codex })
    const project = host.addProject(mkdtempSync(join(root, 'proj-')))
    const record = host.createSession({ projectId: project.id, engine: 'codex' })
    await host.send(record.id, { text: '一', clientMessageId: 'm0' })
    await waitFor(() => turnsDone(record.id) === 1)
    const forked = await host.forkSession(record.id, null, '试试', { branch: { ...branch, copyId: null } })
    host.recordMerge(
      forked.record.id,
      {
        sessionId: forked.record.id,
        title: '试试',
        summary: '· 改成短信验证码',
        code: 'none',
        files: [],
        copyRemoved: false,
        gitBranch: null,
      },
      {},
    )
    await host.send(record.id, { text: '  /compact', clientMessageId: 'c1' })
    await waitFor(() => turnsDone(record.id) === 2)
    expect(codex.sent.at(-1)?.trim()).toBe('/compact')
    expect(host.open(record.id).record.pendingMerge).toMatchObject({ title: '试试' })
    await host.send(record.id, { text: '接着做后端', clientMessageId: 'n1' })
    await waitFor(() => turnsDone(record.id) === 3)
    expect(codex.sent.at(-1)).toMatch(/^\[分支合并\][\s\S]*改成短信验证码[\s\S]*\n\n接着做后端$/)
    expect(host.open(record.id).record.pendingMerge).toBeNull()
  })

  it('换了工作目录：原记录复制进新目录对应的文件夹，用 --resume 接上；branch 记下起点', async () => {
    const host = makeHost()
    const { record } = await conversation(host, ['一', '二'])
    const other = mkdtempSync(join(root, 'copy-'))
    const forked = await host.forkSession(record.id, null, '副本里', { cwd: other, branch })
    const items = host.open(record.id).items
    expect(forked.record.cwd).toBe(other)
    expect(forked.record.branch).toEqual({ ...branch, startAfter: items.at(-1)!.id, mergedAt: null })
    expect(host.branchItems(forked.record.id)).toEqual([])
    await host.send(forked.record.id, { text: '在副本里改', clientMessageId: 'f1' })
    await waitFor(() => turnsDone(forked.record.id) === 1)
    const args = spawnArgs().at(-1)!
    expect(args).not.toContain('--fork-session')
    expect(args.slice(args.indexOf('--resume'), args.indexOf('--resume') + 2)).toEqual([
      '--resume',
      forked.record.engineSessionId,
    ])
    expect(visible().at(-1)).toEqual(['一', '二'])
    const moved = join(
      root,
      'claude-projects',
      other.replace(/[^A-Za-z0-9]/g, '-'),
      `${forked.record.engineSessionId}.jsonl`,
    )
    expect(existsSync(moved)).toBe(true)
    expect(host.open(forked.record.id).items.some(i => i.kind === 'notice')).toBe(false)
    expect(host.branchItems(forked.record.id).map(i => i.kind)).toContain('user')
  })

  it('合并回来：上级加卡片、下一条消息前面带上摘要（条目里仍是原文），发出后清掉', async () => {
    const host = makeHost()
    const { record, cwd } = await conversation(host, ['一'])
    const forked = await host.forkSession(record.id, null, '试试', { branch: { ...branch, copyId: null } })
    host.recordMerge(
      forked.record.id,
      {
        sessionId: forked.record.id,
        title: '试试',
        summary: '· 改成短信验证码',
        code: 'none',
        files: [],
        copyRemoved: false,
        gitBranch: null,
      },
      { copyRemoved: false },
    )
    const parent = host.open(record.id)
    expect(parent.items.at(-1)).toMatchObject({ kind: 'notice', merge: { title: '试试', code: 'none' } })
    expect(parent.record.pendingMerge).toEqual({
      sessionId: forked.record.id,
      title: '试试',
      summary: '· 改成短信验证码',
    })
    expect(host.open(forked.record.id).record.branch?.mergedAt).toBeTypeOf('number')

    await host.send(record.id, { text: '接着做后端', clientMessageId: 'n1' })
    await waitFor(() => turnsDone(record.id) === 2)
    expect(userTexts(host, record.id).at(-1)).toBe('接着做后端')
    expect(host.open(record.id).record.pendingMerge).toBeNull()
    const sid = host.open(record.id).record.engineSessionId!
    const transcript = readFileSync(
      join(root, 'claude-projects', cwd.replace(/[^A-Za-z0-9]/g, '-'), `${sid}.jsonl`),
      'utf8',
    )
    expect(transcript).toContain('[分支合并]')
    expect(transcript).toContain('改成短信验证码')
  })

  it('这次不带摘要；不是开分支开出的会话不能记合并', async () => {
    const host = makeHost()
    const { record } = await conversation(host, ['一'])
    const forked = await host.forkSession(record.id, null, '试试', { branch: { ...branch, copyId: null } })
    const merge = {
      sessionId: forked.record.id,
      title: '试试',
      summary: 'S',
      code: 'none' as const,
      files: [],
      copyRemoved: false,
      gitBranch: null,
    }
    host.recordMerge(forked.record.id, merge, {})
    // 上一份还没带给 AI 又合并了一个分支：两份接在一起，不覆盖
    const second = await host.forkSession(record.id, null, '再试', { branch: { ...branch, copyId: null } })
    host.recordMerge(second.record.id, { ...merge, sessionId: second.record.id, title: '再试', summary: 'T' }, {})
    expect(host.open(record.id).record.pendingMerge).toMatchObject({ title: '试试」「再试' })
    expect(host.open(record.id).record.pendingMerge!.summary).toMatch(/^S\n\n.*再试.*\nT$/)
    host.dropPendingMerge(record.id)
    expect(host.open(record.id).record.pendingMerge).toBeNull()
    const plain = await host.forkSession(record.id, 'm0')
    expect(() => host.recordMerge(plain.record.id, merge, {})).toThrow('不是开分支')
  })
})

describe('图片数据留在磁盘：回退、撤销、分叉（docs/session-memory.md 第 2 期）', () => {
  const png = (name: string, fill: number) => ({
    id: name.replace(/\W/g, '-'),
    name,
    mediaType: 'image/png' as const,
    bytes: 16,
    width: 1,
    height: 1,
    dataBase64: Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.alloc(8, fill)]).toString(
      'base64',
    ),
  })
  const itemsFile = (id: string, name = 'items.jsonl') => join(root, 'data', 'sessions', id, name)
  /** 条目文件读出来的样子（同一 id 第一次的位置、最后一次的内容），不截 */
  const onDisk = (id: string): Record<string, unknown>[] => {
    const byId = new Map<string, Record<string, unknown>>()
    for (const line of readFileSync(itemsFile(id), 'utf8').split('\n'))
      if (line) {
        const item = JSON.parse(line) as Record<string, unknown>
        byId.set(item.id as string, item)
      }
    return [...byId.values()]
  }
  /** 三轮，每条用户消息带一张图 */
  async function withImages(host: EngineHost) {
    const project = host.addProject(mkdtempSync(join(root, 'proj-')))
    const record = host.createSession({ projectId: project.id, permissionMode: 'ask', effort: 'high' })
    for (const [i, text] of ['一', '二', '三'].entries()) {
      await host.send(record.id, { text, clientMessageId: `m${i}`, attachments: [png(`${i}.png`, i + 1)] })
      await waitFor(() => turnsDone(record.id) === i + 1)
    }
    return record
  }

  it('回退再撤销：条目文件和回退前一致、图片完整；回退放回输入框的图片带数据；撤销后回退前的文件删掉', async () => {
    const host = makeHost()
    const record = await withImages(host)
    const before = onDisk(record.id)
    expect(before.find(i => i.id === 'm1')).toMatchObject({ attachments: [png('1.png', 2)] })
    expect(host.open(record.id).items.find(i => i.id === 'm1')).toMatchObject({ cut: true })
    const result = await host.rewind(record.id, 'm1')
    expect(result.attachments).toEqual([png('1.png', 2)])
    expect(existsSync(itemsFile(record.id, 'items.undo.jsonl'))).toBe(true)
    await host.undoRewind(record.id)
    expect(onDisk(record.id)).toEqual(before)
    expect(readFileSync(itemsFile(record.id), 'utf8')).not.toContain('"cut"')
    expect(existsSync(itemsFile(record.id, 'items.undo.jsonl'))).toBe(false)
    expect(host.item(record.id, 'm2')).toMatchObject({ attachments: [png('2.png', 3)] })
  })

  it('不能再撤销时删掉回退前的文件：新的一轮开始、重新载入；重新载入后图片照样按 id 补回', async () => {
    const host = makeHost()
    const record = await withImages(host)
    const undo = itemsFile(record.id, 'items.undo.jsonl')
    await host.rewind(record.id, 'm2')
    expect(existsSync(undo)).toBe(true)
    await host.send(record.id, { text: '改', clientMessageId: 'x' })
    await waitFor(() => turnsDone(record.id) === 4)
    expect(existsSync(undo)).toBe(false)
    await host.rewind(record.id, 'x')
    expect(existsSync(undo)).toBe(true)
    await host.shutdown()
    const again = makeHost()
    expect(again.open(record.id).items.find(i => i.id === 'm1')).toMatchObject({ cut: true })
    expect(existsSync(undo)).toBe(false)
    expect(again.item(record.id, 'm1')).toMatchObject({ attachments: [png('1.png', 2)] })
  })

  it('从某条消息分叉：新会话的条目文件带完整图片，放回输入框的图片带数据', async () => {
    const host = makeHost()
    const record = await withImages(host)
    const before = onDisk(record.id)
    const forked = await host.forkSession(record.id, 'm2')
    expect(forked.attachments).toEqual([png('2.png', 3)])
    expect(onDisk(forked.record.id)).toEqual(
      before.slice(
        0,
        before.findIndex(i => i.id === 'm2'),
      ),
    )
    expect(host.item(forked.record.id, 'm1')).toMatchObject({ attachments: [png('1.png', 2)] })
  })
})

describe('旁聊', () => {
  it('带着主对话的上下文，没有工具，不写记录、不进主对话', async () => {
    const host = makeHost()
    const { record } = await conversation(host, ['一', '二'])
    const before = host.open(record.id).items.length
    const answer = await host.sideQuestion(record.id, '这是什么', [{ question: '前一问', answer: '前一答' }])
    expect(answer).toBe('问：这是什么｜工具=[]｜看到=一,二')
    expect(host.open(record.id).items).toHaveLength(before)
    const args = spawnArgs().at(-1)!
    expect(args).toEqual(expect.arrayContaining(['--fork-session', '--no-session-persistence', '--tools', '']))
  })

  it('回退后接着聊、会话进程还开着时，看到的是新分支（GitHub #82）', async () => {
    const host = makeHost()
    const { record } = await conversation(host, ['一', '二', '三'])
    await host.rewind(record.id, 'm1')
    await host.send(record.id, { text: '六', clientMessageId: 'm6' })
    await waitFor(() => turnsDone(record.id) === 4)
    const answer = await host.sideQuestion(record.id, '现在呢', [])
    expect(answer).toBe('问：现在呢｜工具=[]｜看到=一,六')
  })

  it('引擎分叉不了会话时带的对话文字：旁聊的开头说明，不说别的引擎交接过来；没内容时为 null', () => {
    const items = [
      { kind: 'user', id: 'u1', text: '把登录页改成深色', attachments: [], createdAt: 0, mode: 'normal' },
      { kind: 'assistant', id: 'a1', text: '已改好 login.css', createdAt: 0, status: 'completed' },
    ] as unknown as Item[]
    const text = sideTranscript(items, 'antigravity', 's1')!
    expect(text).toContain('你和用户在像素星空里正在进行的对话')
    expect(text).toContain('把登录页改成深色')
    expect(text).toContain('已改好 login.css')
    expect(text).not.toContain('处理过')
    expect(sideTranscript([], 'antigravity', 's1')).toBeNull()
  })

  it('还没发过消息时不能用', async () => {
    const host = makeHost()
    const project = host.addProject(mkdtempSync(join(root, 'proj-')))
    const record = host.createSession({ projectId: project.id, permissionMode: 'ask' })
    await expect(host.sideQuestion(record.id, '问', [])).rejects.toThrow('先在主对话里发一条消息')
  })
})

describe('跨引擎接力带图片到 Claude', () => {
  const png = (name: string) => ({
    id: name.replace(/\W/g, '-'),
    name,
    mediaType: 'image/png' as const,
    bytes: 16,
    width: 1,
    height: 1,
    dataBase64: Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.alloc(8)]).toString('base64'),
  })
  const sent = (): { types: string[]; text: string; images: unknown[] }[] =>
    readFileSync(join(root, 'images.jsonl'), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map(l => JSON.parse(l))

  it('写进记录的用户消息带图片块：Claude 恢复时看得到，回退截断点照样找得到', async () => {
    const host = makeHost({ FAKE_CLAUDE_IMAGES: join(root, 'images.jsonl') }, { codex: new StubCodex() })
    const { record, cwd } = await conversation(host, ['一'])
    await host.update(record.id, { engine: 'codex' })
    const b = '11111111-2222-4333-8444-555555555555'
    await host.send(record.id, { text: '看这张图', clientMessageId: b, attachments: [png('a.png')] })
    await waitFor(() => turnsDone(record.id) === 2)
    await host.update(record.id, { engine: 'claude' })
    await host.send(record.id, { text: '三', clientMessageId: 'c' })
    await waitFor(() => turnsDone(record.id) === 3)
    const sid = host.open(record.id).record.engineSessionId!
    const file = join(root, 'claude-projects', cwd.replace(/[^A-Za-z0-9]/g, '-'), `${sid}.jsonl`)
    const entry = readFileSync(file, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map(l => JSON.parse(l))
      .find(e => e.uuid === b)
    expect(entry.message.content).toEqual([
      { type: 'text', text: '看这张图（附：a.png）' },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: png('a.png').dataBase64 } },
    ])
    // 注入成功：当前这条消息不带交接材料和图片
    expect(sent().at(-1)).toMatchObject({ types: ['string'], text: '三', images: [] })
    // 回退到这条消息之前：截断点是它前一条
    await host.rewind(record.id, b)
    expect(host.open(record.id).record.pendingRewind).toBe(entry.parentUuid)
    expect(userTexts(host, record.id)).toEqual(['一'])
  })

  it('没能写进记录（有待执行的回退）：退回文字交接，更早消息的图片排在当前消息图片前面一起发', async () => {
    const host = makeHost({ FAKE_CLAUDE_IMAGES: join(root, 'images.jsonl') }, { codex: new StubCodex() })
    const { record } = await conversation(host, ['一', '二'])
    await host.rewind(record.id, 'm1')
    await host.update(record.id, { engine: 'codex' })
    await host.send(record.id, { text: '三', clientMessageId: 'b', attachments: [png('old.png')] })
    await waitFor(() => turnsDone(record.id) === 3)
    await host.update(record.id, { engine: 'claude' })
    await host.send(record.id, { text: '四', clientMessageId: 'c', attachments: [png('new.png')] })
    await waitFor(() => turnsDone(record.id) === 4)
    const last = sent().at(-1)!
    expect(last.types).toEqual(['text', 'image', 'image'])
    expect(last.images).toHaveLength(2)
    expect(last.text).toContain('下面第 1 张图是之前「三」那条消息附的 old.png')
    expect(last.text.endsWith('\n\n四')).toBe(true)
  })
})
