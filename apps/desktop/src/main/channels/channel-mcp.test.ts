import { afterEach, describe, expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { SessionRecord } from '@pixelsky/protocol'
import type { Channels } from '../core/channels/service'
import { channelToolsServer, type ChannelToolsServer } from './channel-mcp'

let server: ChannelToolsServer | null = null
const clients: Client[] = []
afterEach(async () => {
  for (const c of clients.splice(0)) await c.close().catch(() => {})
  server?.close()
  server = null
})

/** 只实现工具要用的几个方法：记下调用 */
function fakeChannels(calls: unknown[][]): Channels {
  return {
    toolScope: () => 'shared',
    sessionMember: (id: string) => (id === 's1' ? { memberId: 'm1', tools: { mode: 'only', ids: ['x'] } } : null),
    toolRead: (...args: unknown[]) => (calls.push(['read', ...args]), '读到了'),
    toolThread: (...args: unknown[]) => (calls.push(['thread', ...args]), '串'),
    toolSessionRead: async (...args: unknown[]) => (calls.push(['sessionRead', ...args]), '对话原文'),
    toolReply: async (...args: unknown[]) => (calls.push(['reply', ...args]), '已发'),
    toolQuota: async (...args: unknown[]) => (calls.push(['quota', ...args]), '共用额度'),
    toolDraftFlow: async (...args: unknown[]) => (calls.push(['draft', ...args]), '草稿'),
    toolReassignStep: async (...args: unknown[]) => (calls.push(['move', ...args]), '已改派'),
    toolPropose: async (...args: unknown[]) => (calls.push(['propose', ...args]), '已提议'),
    toolAttachments: async () => ({ text: '1 张图片', images: [{ dataBase64: 'QUJD', mediaType: 'image/png' }] }),
    toolHandover: async () => {
      throw new Error('没有打开互相派活')
    },
    toolWakeup: (...args: unknown[]) => (calls.push(['wakeup', ...args]), '已挂上'),
  } as unknown as Channels
}

const record = (id: string) => ({ id }) as SessionRecord

describe('频道工具 MCP（docs/ui/channels-collab-v2.md §1）', () => {
  it('只给本机的频道会话；令牌认出调用方会话，参数传给频道服务，出错变成工具错误', async () => {
    const calls: unknown[][] = []
    const channels = fakeChannels(calls)
    server = channelToolsServer(() => channels)
    expect(await server.forSession(record('other'))).toBeNull()
    expect(await server.forSession(record('ssh-ab~s1'))).toBeNull()
    const own = await server.forSession(record('s1'))
    expect(own?.tools).toEqual({ mode: 'only', ids: ['x'] })
    const client = new Client({ name: 'test', version: '1' })
    await client.connect(
      new StreamableHTTPClientTransport(new URL(own!.entry!.url), {
        requestInit: { headers: { Authorization: `Bearer ${own!.entry!.token}` } },
      }),
    )
    clients.push(client)
    const { tools } = await client.listTools()
    expect(tools.map(t => t.name)).toEqual([
      'channel_read',
      'thread_read',
      'session_read',
      'channel_reply',
      'get_quota',
      'draft_flow',
      'reassign_step',
      'assign_task',
      'send_message',
      'get_status',
      'read_conversation',
      'wait',
      'stop',
      'update_plan',
      'task_propose',
      'task_handover',
      'member_list',
      'member_update',
      'member_remove',
      'task_done',
      'member_ask',
      'user_ask',
      'attachment_read',
      'schedule_wakeup',
    ])
    // Claude 靠这个把工具直接声明给模型，不藏进 ToolSearch
    expect(tools.every(t => t._meta?.['anthropic/alwaysLoad'] === true)).toBe(true)
    expect(tools.find(t => t.name === 'channel_read')?.annotations?.readOnlyHint).toBe(true)
    expect(tools.find(t => t.name === 'member_list')?.annotations?.readOnlyHint).toBe(true)
    channels.toolScope = () => 'lead'
    const leadTools = (await client.listTools()).tools.map(t => t.name)
    expect(leadTools).toEqual(
      expect.arrayContaining(['member_list', 'draft_flow', 'assign_task', 'update_plan', 'user_ask']),
    )
    expect(leadTools).not.toContain('task_done')
    expect(leadTools).not.toContain('task_handover')
    channels.toolScope = () => 'member'
    const peerTools = (await client.listTools()).tools.map(t => t.name)
    expect(peerTools).toContain('task_propose')
    expect(peerTools).not.toContain('stop')
    expect(peerTools).not.toContain('assign_task')
    expect(peerTools).not.toContain('reassign_step')
    expect(leadTools).toContain('reassign_step')
    expect(peerTools).not.toContain('draft_flow')
    expect(peerTools).not.toContain('get_quota')
    channels.toolScope = () => 'flow'
    const stepTools = (await client.listTools()).tools
    const fields = stepTools.find(t => t.name === 'task_done')!.inputSchema.properties!
    expect(Object.keys(fields)).toEqual(
      expect.arrayContaining(['summary', 'points', 'files', 'open', 'verdict', 'issues']),
    )
    expect(fields).not.toHaveProperty('steps')
    expect(fields).not.toHaveProperty('template')
    expect(stepTools.map(t => t.name)).toEqual(expect.arrayContaining(['member_ask', 'user_ask', 'thread_read']))
    expect(stepTools.some(t => ['schedule_wakeup', 'assign_task', 'get_quota', 'task_propose'].includes(t.name))).toBe(
      false,
    )
    channels.toolScope = () => 'plan'
    const planTools = (await client.listTools()).tools
    const planFields = planTools.find(t => t.name === 'task_done')!.inputSchema.properties!
    expect(Object.keys(planFields)).toEqual(
      expect.arrayContaining(['summary', 'template', 'steps', 'brief', 'questions']),
    )
    expect(planFields).not.toHaveProperty('verdict')
    expect(planTools.some(t => ['user_ask', 'member_ask'].includes(t.name))).toBe(false)
    expect(tools.find(t => t.name === 'get_quota')?.annotations?.readOnlyHint).toBe(true)
    channels.toolScope = () => 'shared'
    const doneSchema = tools.find(t => t.name === 'task_done')?.inputSchema as {
      properties?: Record<string, { items?: { properties?: Record<string, unknown> } }>
    }
    expect(Object.keys(doneSchema.properties ?? {})).toEqual(
      expect.arrayContaining(['template', 'research', 'changes', 'review', 'briefTitle', 'steps']),
    )
    expect(Object.keys(doneSchema.properties?.steps?.items?.properties ?? {})).toEqual(
      expect.arrayContaining(['title', 'goal', 'role', 'member']),
    )
    expect(await client.callTool({ name: 'attachment_read', arguments: { id: 'm1' } })).toMatchObject({
      content: [
        { type: 'text', text: '1 张图片' },
        { type: 'image', data: 'QUJD', mimeType: 'image/png' },
      ],
    })
    const text = (r: unknown) => (r as { content: { text: string }[] }).content[0].text
    expect(text(await client.callTool({ name: 'channel_read', arguments: { before: 'm9', limit: 5 } }))).toBe('读到了')
    await client.callTool({ name: 'thread_read', arguments: { id: 'm1', offset: 3066 } })
    await client.callTool({ name: 'thread_read', arguments: { id: 'm1', replyOffset: 0 } })
    expect(text(await client.callTool({ name: 'session_read', arguments: { id: 's2', turn: 1, count: 2 } }))).toBe(
      '对话原文',
    )
    expect(text(await client.callTool({ name: 'channel_reply', arguments: { text: '进展' } }))).toBe('已发')
    expect(text(await client.callTool({ name: 'task_propose', arguments: { member: '文档', request: '写' } }))).toBe(
      '已提议',
    )
    expect(text(await client.callTool({ name: 'get_quota', arguments: { member: '文档' } }))).toBe('共用额度')
    const draft = { title: '写说明', steps: [{ member: '文档', title: '整理用法' }], brief: { goal: '可操作' } }
    expect(text(await client.callTool({ name: 'draft_flow', arguments: draft }))).toBe('草稿')
    await client.callTool({ name: 'reassign_step', arguments: { flow_id: 'flow1', step: 8 } })
    await client.callTool({ name: 'assign_task', arguments: { member: '文档', request: '检查说明' } })
    const missing = await client.callTool({ name: 'channel_reply', arguments: {} })
    expect(missing.isError).toBe(true)
    expect(text(missing)).toContain('缺少参数 text')
    const failed = await client.callTool({ name: 'task_handover', arguments: { member: 'a', request: 'b' } })
    expect(failed.isError).toBe(true)
    expect(text(failed)).toBe('没有打开互相派活')
    // 唤醒只写频道，流程专用会话不提供该工具。
    expect(tools.find(t => t.name === 'schedule_wakeup')?.annotations?.readOnlyHint).toBe(true)
    expect((await client.callTool({ name: 'schedule_wakeup', arguments: { after_minutes: 30 } })).isError).toBe(true)
    expect(
      text(await client.callTool({ name: 'schedule_wakeup', arguments: { text: '看 CI', after_minutes: 30 } })),
    ).toBe('已挂上')
    expect(calls).toEqual([
      ['read', 's1', { before: 'm9', limit: 5 }],
      ['thread', 's1', 'm1', 3066, undefined],
      ['thread', 's1', 'm1', undefined, 0],
      ['sessionRead', 's1', 's2', { turn: 1, count: 2 }],
      ['reply', 's1', '进展'],
      ['propose', 's1', '文档', '写'],
      ['quota', 's1', '文档'],
      ['draft', 's1', draft.title, draft.steps, draft.brief],
      ['move', 's1', 'flow1', 8, undefined],
      ['propose', 's1', '文档', '检查说明', true],
      ['wakeup', 's1', { text: '看 CI', after_minutes: 30 }],
    ])
  })
})
