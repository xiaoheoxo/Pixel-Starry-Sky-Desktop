// Antigravity 回退 / 分叉走「新会话 + 交接」（docs/ui/antigravity-rewind.md）：ACP 没有截断接口，
// 应用截掉自己的对话、换新的 agy 会话，下一条消息带上保留下来的对话
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { EngineInfo, HostEvent } from '@pixelsky/protocol'
import { EngineHost } from '../src'
import type { EngineAdapter, EngineSession, SessionContext } from '../src/adapter'
import { ENGINES } from '../src/registry'
import { makeTmp, removeTmp } from './helpers/tmp'

let root: string
let events: HostEvent[]
let hosts: EngineHost[]

beforeEach(() => {
  root = makeTmp('agy-rewind')
  events = []
  hosts = []
})
afterEach(async () => {
  await Promise.all(hosts.map(h => h.shutdown()))
  removeTmp(root)
})

/** 假 agy：自己挑会话 id（agy-1、agy-2…），没有 rewindAnchor；记下每条发出去的原文和所在会话 */
class StubAgy implements EngineAdapter {
  readonly enginePicksSessionId = true
  readonly sent: { session: string; text: string }[] = []
  private sessions = 0
  async info(): Promise<EngineInfo> {
    return { ...ENGINES.antigravity, status: 'ready', version: 'stub', path: 'stub', message: null }
  }
  createSession(ctx: SessionContext): EngineSession {
    let n = 0
    return {
      send: (text, turnId) => {
        if (!ctx.record().engineSessionId) ctx.setEngineSessionId(`agy-${++this.sessions}`)
        this.sent.push({ session: ctx.record().engineSessionId!, text })
        setTimeout(() => {
          ctx.emit({
            type: 'item_completed',
            item: { kind: 'assistant', id: `ag-${ctx.record().id}-${++n}`, text: `agy:${text}`, status: 'completed' },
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

async function waitFor<T>(pick: () => T | undefined | null | false, timeoutMs = 10_000): Promise<T> {
  const start = Date.now()
  for (;;) {
    const v = pick()
    if (v) return v
    if (Date.now() - start > timeoutMs) throw new Error('等待超时')
    await new Promise(r => setTimeout(r, 20))
  }
}

const turnsDone = (id: string): number =>
  events.filter(e => e.kind === 'session' && e.sessionId === id && e.event.type === 'turn_completed').length

async function setup() {
  const agy = new StubAgy()
  const host = new EngineHost({
    dataDir: join(root, 'data'),
    emit: e => events.push(e),
    idleMs: 60_000,
    adapters: { antigravity: agy },
  })
  hosts.push(host)
  const project = host.addProject(mkdtempSync(join(root, 'proj-')))
  const record = host.createSession({ projectId: project.id, engine: 'antigravity' })
  const say = async (id: string, text: string, clientMessageId: string) => {
    const before = turnsDone(id)
    await host.send(id, { text, clientMessageId })
    await waitFor(() => turnsDone(id) === before + 1)
  }
  for (const [i, text] of ['第一句', '第二句', '第三句'].entries()) await say(record.id, text, `m${i}`)
  return { agy, host, id: record.id, say }
}

describe('Antigravity 交接式回退 / 分叉', () => {
  it('回退对话：截掉应用里的对话、换新的 agy 会话，下一条消息带保留下来的对话；撤销接回原会话', async () => {
    const { agy, host, id, say } = await setup()
    expect(host.open(id).record.engineSessionId).toBe('agy-1')

    const result = await host.rewind(id, 'm1', { conversation: true, code: false })
    expect(result.text).toBe('第二句')
    const after = host.open(id)
    expect(after.items.filter(i => i.kind === 'user').map(i => i.kind === 'user' && i.text)).toEqual(['第一句'])
    expect(after.record.engineSessionId).toBeNull()
    expect(after.record.engineSessions?.antigravity).toEqual({ id: null, seen: null })
    expect(after.items.at(-1)).toMatchObject({ kind: 'notice', text: expect.stringContaining('不能在原会话里回退') })

    // 撤销回退：放回截掉的条目、接回 agy-1
    await host.undoRewind(id)
    expect(host.open(id).record.engineSessionId).toBe('agy-1')
    expect(host.open(id).items.filter(i => i.kind === 'user')).toHaveLength(3)

    // 再回退一次，接着发：新会话 agy-2，第一条带交接（有第一句、没有被回退的第二、三句）
    await host.rewind(id, 'm1', { conversation: true, code: false })
    await say(id, '换个说法', 'm9')
    const last = agy.sent.at(-1)!
    expect(last.session).toBe('agy-2')
    expect(last.text).toContain('第一句')
    expect(last.text).toContain('换个说法')
    expect(last.text).not.toContain('第二句')
    expect(last.text).not.toContain('第三句')
  })

  it('分叉：新会话是新的 agy 会话，第一条消息带分叉点之前的对话；原会话不变', async () => {
    const { agy, host, id, say } = await setup()
    const { record, text } = await host.forkSession(id, 'm2')
    expect(text).toBe('第三句')
    expect(record.engineSessionId).toBeNull()
    expect(record.pendingFork).toBeNull()
    expect(host.open(record.id).items.at(-1)).toMatchObject({
      kind: 'notice',
      level: 'info',
      text: expect.stringContaining('不能从原会话分叉'),
    })
    await say(record.id, '分出去问', 'f0')
    const last = agy.sent.at(-1)!
    expect(last.session).toBe('agy-2')
    expect(last.text).toContain('第二句')
    expect(last.text).toContain('分出去问')
    expect(last.text).not.toContain('第三句')
    expect(host.open(id).record.engineSessionId).toBe('agy-1')
  })
})
