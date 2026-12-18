import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { it, expect, vi } from 'vitest'
import type { SessionRecord } from '@pixelsky/protocol'
import { ClaudeAdapter, type SessionContext } from '../src'

const fake = fileURLToPath(new URL('./fakes/fake-claude.mjs', import.meta.url))
it('新进程、复用进程、两种额度读取均需通过检查，拦截后不重发，恢复后可发新消息', async () => {
  const root = mkdtempSync(join(tmpdir(), 'claude-guard-'))
  const log = join(root, 'argv.log')
  const inputs = join(root, 'inputs.log')
  let online = false
  const guard = vi.fn(async () => {
    if (!online) throw Error('guard blocked')
  })
  const adapter = new ClaudeAdapter({
    launcher: { command: process.execPath, args: [fake] },
    projectsDir: join(root, 'projects'),
    env: {
      ...process.env,
      CLAUDE_CONFIG_DIR: root,
      FAKE_CLAUDE_LOG: log,
      FAKE_CLAUDE_IMAGES: inputs,
      FAKE_CLAUDE_QUOTA: '1',
    },
    networkGuard: guard,
  })
  await adapter.info()
  const outcomes: string[] = []
  const record = {
    id: 's',
    projectId: 'p',
    cwd: root,
    engine: 'claude',
    permissionMode: 'ask',
    effort: 'high',
    model: null,
  } as SessionRecord
  const session = adapter.createSession({
    record: () => record,
    emit: (e: { type: string; outcome: string }) => {
      if (e.type === 'turn_completed') outcomes.push(e.outcome)
    },
    setEngineSessionId: () => {},
    setPermissionMode: () => {},
    setUltracode: () => {},
    setFast: () => {},
  } as unknown as SessionContext)
  try {
    await expect(adapter.accountQuota()).rejects.toThrow('guard blocked')
    await expect(adapter.accountProbe(null)).rejects.toThrow('guard blocked')
    await expect(adapter.accountLogout(null)).rejects.toThrow('guard blocked')
    await expect(adapter.accountLogin(null, 'browser', () => {})).rejects.toThrow('guard blocked')
    expect(() => adapter.tuiLaunch(record)).toThrow('界面模式')
    const send = async (n: number) => {
      session.send('message' + n, 'turn' + n, 'user' + n)
      await vi.waitFor(() => expect(outcomes).toHaveLength(n), { timeout: 4000 })
    }
    await send(1)
    expect(existsSync(log)).toBe(false)
    online = true
    await send(2)
    online = false
    await expect(session.accountQuota!()).rejects.toThrow('guard blocked')
    await send(3)
    expect(readFileSync(join(root, 'argv.control.log'), 'utf8')).not.toContain('get_usage')
    online = true
    await send(4)
    expect(outcomes).toEqual(['failed', 'completed', 'failed', 'completed'])
    expect(
      readFileSync(inputs, 'utf8')
        .trim()
        .split('\n')
        .map(l => JSON.parse(l).text),
    ).toEqual(['message2', 'message4'])
    expect(readFileSync(log, 'utf8').trim().split('\n')).toHaveLength(1)

    // 在等待检查时按停止，随后即便页面恢复也不能写入 CLI。
    let release!: () => void
    const promise = new Promise<void>(r => {
      release = r
    })
    guard.mockImplementationOnce(() => promise)
    session.send('cancelled', 'turn5', 'user5')
    await session.interrupt()
    release()
    await vi.waitFor(() => expect(outcomes).toHaveLength(5))
    expect(readFileSync(inputs, 'utf8')).not.toContain('cancelled')
  } finally {
    await session.close()
    await adapter.close()
    rmSync(root, { recursive: true, force: true })
  }
}, 20000)
