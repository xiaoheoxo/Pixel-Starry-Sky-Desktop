import { afterEach, describe, expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { EngineConfig, SessionRecord } from '@pixelsky/protocol'
import { decodeWrapUp } from '../../shared/wrapUp'
import { turnEnabled, turnServer, type TurnServer } from './turn-mcp'

const ID = '11111111-1111-4111-8111-111111111111'
const record = (engine = 'claude', id = ID) => ({ id, engine }) as unknown as SessionRecord
const config = (askQuestions: boolean) =>
  ({ claude: { askQuestions }, codex: { askQuestions: true }, omp: {} }) as unknown as EngineConfig

let server: TurnServer | null = null
afterEach(() => server?.close())

describe('下一步框的 MCP 服务', () => {
  it('跟着「任务进行中允许提问」；远端会话、没有设置时不挂', () => {
    expect(turnEnabled(record(), config(true))).toBe(true)
    expect(turnEnabled(record(), config(false))).toBe(false)
    expect(turnEnabled(record('omp'), config(false))).toBe(true)
    expect(turnEnabled(record('claude', `ssh-abc~${ID}`), config(true))).toBe(false)
    expect(turnEnabled(record(), null)).toBe(false)
  })

  it('wrap_up：有 ask 时结果里带回内容，没有 ask 不带，参数不对报错', async () => {
    server = turnServer({ engine: { engineConfig: () => config(true) } })
    const entry = (await server.entry(record()))!
    const client = new Client({ name: 't', version: '1' })
    await client.connect(
      new StreamableHTTPClientTransport(new URL(entry.url), {
        requestInit: { headers: { Authorization: `Bearer ${entry.token}` } },
      }),
    )
    const call = async (args: Record<string, unknown>) => {
      const r = await client.callTool({ name: 'wrap_up', arguments: args })
      return { text: (r.content as { text: string }[])[0]!.text, isError: !!r.isError }
    }
    const shown = await call({ recap: '改好了，没提交。', ask: '要提交吗？', actions: ['提交', '先别提交'] })
    expect(decodeWrapUp('mcp__pixelsky_turn__wrap_up', shown.text)).toEqual({
      recap: '改好了，没提交。',
      ask: '要提交吗？',
      actions: ['提交', '先别提交'],
    })
    expect(decodeWrapUp('mcp__pixelsky_turn__wrap_up', (await call({ recap: '做完了。' })).text)).toBeNull()
    expect(await call({ recap: 'a', ask: 'b', actions: ['/clear'] })).toMatchObject({ isError: true })
    await client.close()
    expect(await turnServer({ engine: { engineConfig: () => config(false) } }).entry(record())).toBeNull()
  })
})
