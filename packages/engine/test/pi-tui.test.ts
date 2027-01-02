import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { EngineInfo, SessionRecord, TuiMark } from '@pixelsky/protocol'
import type { EngineAdapter, EngineSession, SessionContext, TuiLaunch } from '../src/adapter'
import { EngineHost } from '../src/host'
import type { NativeRead, NativeSessionList, NewerTurns } from '../src/native/types'
import { entries } from '../src/pi/agents'
import { leafOf, markOfFile, readSinceMark, sinceLeaf } from '../src/pi/tui'
import { ENGINES } from '../src/registry'

type Entry = Record<string, unknown>
const msg = (id: string, parentId: string | null, role: string, content: unknown): Entry => ({
  type: 'message',
  id,
  parentId,
  timestamp: '2026-11-16T00:00:00.000Z',
  message: { role, content },
})
const u = (id: string, parent: string | null, text: string) => msg(id, parent, 'user', [{ type: 'text', text }])
const a = (id: string, parent: string, text: string) => msg(id, parent, 'assistant', [{ type: 'text', text }])

describe('leafOf / sinceLeaf（沿 parentId 从当前叶子走回切过去时的叶子）', () => {
  const before = [{ type: 'session', id: 'hdr' }, u('u1', null, '第一句'), a('a1', 'u1', '答一')]
  const mark: TuiMark = { leaf: 'a1' }

  it('直线：记下的叶子之后的都是终端里新聊的', () => {
    expect(leafOf(before)).toBe('a1')
    const after = [...before, u('u2', 'a1', '终端里问的'), a('a2', 'u2', '终端里答的')]
    const r = sinceLeaf(after, mark, 'D:\\p')
    expect(r?.items.map(i => [i.kind, 'text' in i ? i.text : ''])).toEqual([
      ['user', '终端里问的'],
      ['assistant', '终端里答的'],
    ])
    expect(r).toMatchObject({ turns: 1, shown: 1, gap: 0 })
    expect(r?.items[0]!.id).toBe('px-tui-u2-u')
  })
  it('终端里没说话：没有可补的', () => {
    expect(sinceLeaf(before, mark, '')).toMatchObject({ items: [], turns: 0 })
  })
  it('终端里 /tree 回到更早的地方接着聊：不经过记下的叶子，对不上', () => {
    const after = [...before, u('u2', 'u1', '换了个分支'), a('a2', 'u2', 'x')]
    expect(sinceLeaf(after, mark, '')).toBeNull()
  })
  it('记下的叶子不在文件里（文件被换掉）：对不上', () => {
    expect(sinceLeaf([u('x1', null, '别的'), a('x2', 'x1', 'y')], mark, '')).toBeNull()
  })
  it('新对话（叶子为空）：全部算新的；不是 Pi 的位置不认', () => {
    expect(sinceLeaf(before, { leaf: '' }, '')?.turns).toBe(1)
    expect(sinceLeaf(before, { users: 0, last: '' }, '')).toBeNull()
  })
  it('工具调用和结果合成一张卡', () => {
    const list = [
      ...before,
      u('u2', 'a1', '看看'),
      msg('a2', 'u2', 'assistant', [{ type: 'toolCall', id: 'c1', name: 'read', arguments: { path: 'x.ts' } }]),
      {
        ...msg('r1', 'a2', 'toolResult', [{ type: 'text', text: 'ok' }]),
        message: { role: 'toolResult', toolCallId: 'c1', content: [{ type: 'text', text: 'ok' }] },
      },
    ]
    const items = sinceLeaf(list, mark, 'D:\\p')!.items
    expect(items).toHaveLength(2)
    expect(items[1]).toMatchObject({ status: 'completed' })
  })
})

// ---- 宿主：切过去记叶子，切回沿 parentId 补 ----

let root: string
let hosts: EngineHost[]
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'pixelsky-omp-tui-'))
  hosts = []
})
afterEach(async () => {
  await Promise.all(hosts.map(h => h.shutdown()))
  rmSync(root, { recursive: true, force: true })
})

const until = async (fn: () => boolean) => {
  for (let i = 0; i < 200; i++) {
    if (fn()) return
    await new Promise(r => setTimeout(r, 5))
  }
  throw new Error('timeout')
}

const lines = (list: Entry[]) => list.map(e => JSON.stringify(e)).join('\n') + '\n'

class FakeSession implements EngineSession {
  active: string | null = null
  constructor(
    readonly engine: 'omp',
    private readonly ctx: SessionContext,
    private readonly file: string,
  ) {}
  send(text: string, turnId: string): void {
    this.active = turnId
    this.ctx.setEngineSessionId(this.file)
    setTimeout(() => {
      this.active = null
      this.ctx.emit({
        type: 'item_completed',
        item: { kind: 'assistant', id: 'a-' + turnId, text: 'ok:' + text, status: 'completed' },
      })
      this.ctx.emit({ type: 'turn_completed', turnId, outcome: 'completed', error: null })
    }, 0)
  }
  async interrupt(): Promise<void> {}
  answer(): void {}
  async update(): Promise<void> {}
  async close(): Promise<void> {}
}

/** 会话文件是真文件，tuiMark / newerSinceMark 照实际 Pi 会话 读它 */
class FakeOmp implements EngineAdapter {
  readonly engine = 'omp' as const
  constructor(readonly file: string) {}
  async info(): Promise<EngineInfo> {
    return { ...ENGINES.omp, status: 'ready', version: '0', path: null, message: null }
  }
  createSession(ctx: SessionContext): FakeSession {
    return new FakeSession('omp', ctx, this.file)
  }
  async nativeSessions(): Promise<NativeSessionList> {
    return { sessions: [] } as unknown as NativeSessionList
  }
  async readNativeSession(): Promise<NativeRead | null> {
    return null
  }
  hasNativeSession(r: SessionRecord): boolean {
    return !r.engineSessionId || entries(r.engineSessionId).length > 0
  }
  async tuiMark(_cwd: string, file: string): Promise<TuiMark | null> {
    return markOfFile(file)
  }
  async newerSinceMark(cwd: string, file: string, mark: TuiMark): Promise<NewerTurns | null> {
    return readSinceMark(file, mark, cwd)
  }
  tuiLaunch(r: SessionRecord): TuiLaunch {
    const file = r.engineSessionId ?? this.file
    return { command: 'omp', args: ['--session', file], env: {}, cwd: r.cwd, engineSessionId: file }
  }
}

function setup() {
  mkdirSync(join(root, 'sessions'), { recursive: true })
  const file = join(root, 'sessions', 's.jsonl')
  const omp = new FakeOmp(file)
  const host = new EngineHost({ dataDir: join(root, 'data'), adapters: { omp }, emit: () => {} })
  hosts.push(host)
  const project = host.addProject(root)
  const rec = host.createSession({ projectId: project.id, engine: 'omp', model: null, effort: null })
  return { file, host, rec }
}

describe('markOfFile / readSinceMark（回归：大会话不整份解析，只读切过去之后追加的）', () => {
  const base = [{ type: 'session', id: 'hdr' }, u('u1', null, '第一句'), a('a1', 'u1', '答一')]
  it('只读追加的那段：补上新聊的；没追加＝没有可补的，不算对不上', () => {
    const file = join(root, 's.jsonl')
    writeFileSync(file, lines(base))
    const mark = markOfFile(file)
    expect(mark).toEqual({ leaf: 'a1', size: Buffer.byteLength(lines(base)) })
    expect(readSinceMark(file, mark, '')).toMatchObject({ items: [], turns: 0 })
    appendFileSync(file, lines([u('u2', 'a1', '终端'), a('a2', 'u2', 't')]))
    expect(readSinceMark(file, mark, '')?.turns).toBe(1)
  })
  it('终端里 /tree 回到以前的条目接着聊：父条目在读的那段之前，对不上', () => {
    const file = join(root, 's.jsonl')
    writeFileSync(file, lines(base))
    const mark = markOfFile(file)
    appendFileSync(file, lines([u('u2', 'u1', '换分支'), a('a2', 'u2', 'x')]))
    expect(readSinceMark(file, mark, '')).toBeNull()
  })
  it('文件变小了（被重写过）：整份读；没有文件：叶子为空', () => {
    const file = join(root, 's.jsonl')
    writeFileSync(file, lines(base))
    expect(readSinceMark(file, { leaf: 'a1', size: 1e9 }, '')).toMatchObject({ turns: 0 })
    expect(markOfFile(join(root, 'none.jsonl'))).toEqual({ leaf: '', size: 0 })
  })
})

describe('宿主：oh-my-pi 切终端', () => {
  it('能切；切过去记下叶子，切回补上之后的', async () => {
    const { file, host, rec } = setup()
    await host.send(rec.id, { text: '界面里问的', clientMessageId: 'm1' })
    await until(() => host.open(rec.id).state === 'idle' && host.open(rec.id).items.some(i => i.kind === 'assistant'))
    writeFileSync(file, lines([u('u1', null, '界面里问的'), a('a1', 'u1', 'ok')]))
    expect(host.tuiBlock(rec.id)).toBeNull()
    await host.prepareTui(rec.id)
    expect(host.open(rec.id).record.tui?.mark).toMatchObject({ leaf: 'a1' })

    writeFileSync(
      file,
      lines([u('u1', null, '界面里问的'), a('a1', 'u1', 'ok'), u('u2', 'a1', '终端里问的'), a('a2', 'u2', '答')]),
    )
    expect(await host.syncFromTui(rec.id)).toEqual({ added: 1, mismatched: false })
    expect(host.open(rec.id).items.at(-2)).toMatchObject({ kind: 'user', text: '终端里问的', source: 'tui' })
    host.clearTui(rec.id)
  })

  it('新对话还没有会话文件时不允许切到终端', () => {
    const { host, rec } = setup()
    expect(host.tuiBlock(rec.id)).toBe('freshOmp')
  })
})
