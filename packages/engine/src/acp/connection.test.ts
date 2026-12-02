import { describe, expect, it } from 'vitest'
import { AcpConnection, AcpError, agentInfo } from './connection'

// agy 1.5.9 实测的 initialize 回包（test/antigravity-tools.ndjson 第 2 行）的要紧部分
const AGY = {
  protocolVersion: 1,
  agentCapabilities: {
    loadSession: true,
    promptCapabilities: { image: true, audio: false },
    sessionCapabilities: { resume: {}, close: {}, load: {}, list: {} },
  },
  agentInfo: { name: 'Antigravity ACP Server', version: '1.5.9' },
}

describe('ACP initialize 回包', () => {
  it('读出对方的能力和版本', () => {
    expect(agentInfo(AGY)).toEqual({
      protocolVersion: 1,
      loadSession: true,
      resume: true,
      image: true,
      name: 'Antigravity ACP Server',
      version: '1.5.9',
    })
  })

  it('没报的能力按不支持算', () => {
    expect(agentInfo({ protocolVersion: 1 })).toMatchObject({ loadSession: false, resume: false, image: false })
  })

  it('协议版本不是 1 时报错，说清两边的版本', () => {
    expect(() => agentInfo({ ...AGY, protocolVersion: 2 })).toThrow(AcpError)
    expect(() => agentInfo({ ...AGY, protocolVersion: 2 })).toThrow(/协议版本是 2.*只支持 1/)
    expect(() => agentInfo({})).toThrow(/未知/)
  })
})

describe('ACP 连接', () => {
  it('对方一直不换行时断开，不让缓冲区无限长', async () => {
    // 不停写不带换行的字符，超过上限后应被结束
    const script = `const s = 'x'.repeat(1 << 20); setInterval(() => process.stdout.write(s), 1)`
    let exited = ''
    const conn = new AcpConnection(
      { command: process.execPath, args: ['-e', script] },
      [],
      process.cwd(),
      process.env,
      {
        exit: (_code, stderr) => (exited = stderr),
      },
    )
    const pending = conn.request('initialize', {}, 60_000)
    await expect(pending).rejects.toThrow(/超过 64 MB/)
    expect(exited).toMatch(/已断开/)
  }, 60_000)
})
