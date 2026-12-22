import { appendFileSync, mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { loadSavedRuns, transcriptItems } from '../src/claude/runs'
import { makeTmp, removeTmp } from './helpers/tmp'

let root: string
beforeEach(() => {
  root = makeTmp('claude-runs')
})
afterEach(() => removeTmp(root))

const line = (row: unknown) => JSON.stringify(row)
const text = (type: 'user' | 'assistant', t: string) =>
  line({ type, message: { content: [{ type: 'text', text: t }] } })
const image = line({
  type: 'user',
  message: { content: [{ type: 'image', source: { type: 'base64', data: 'A'.repeat(200_000) } }] },
})

describe('Claude 重新打开会话：loadSavedRuns 预过滤', () => {
  it('编排启动、Agent / Task 调用与带总数的结果都读得到，普通对话行和图片行不影响结果', () => {
    const dir = join(root, 'sess')
    mkdirSync(join(dir, 'workflows'), { recursive: true })
    writeFileSync(
      join(dir, 'workflows', 'w1.json'),
      JSON.stringify({ taskId: 'wf-1', workflowName: '审查', summary: '说明', startTime: 100, totalTokens: 7 }),
    )
    const rows = [
      text('user', '你好'),
      image,
      // 启动编排的 Workflow 工具调用结果
      line({
        type: 'user',
        message: { content: [{ type: 'tool_result', tool_use_id: 'call-wf', content: 'ok' }] },
        toolUseResult: { taskType: 'local_workflow', taskId: 'wf-1' },
      }),
      line({
        type: 'assistant',
        message: {
          content: [
            {
              type: 'tool_use',
              id: 'call-a',
              name: 'Agent',
              input: { description: '查日志', subagent_type: 'general', prompt: '去查' },
            },
            {
              type: 'tool_use',
              id: 'call-t',
              name: 'Task',
              input: { description: '旧名字', subagent_type: 'old', prompt: '旧' },
            },
          ],
        },
      }),
      image,
      line({
        type: 'user',
        timestamp: '2026-10-18T10:00:10.000Z',
        message: { content: [{ type: 'tool_result', tool_use_id: 'call-a', content: 'done' }] },
        toolUseResult: {
          agentId: 'ag1',
          resolvedModel: 'sonnet',
          totalTokens: 123,
          totalToolUseCount: 4,
          totalDurationMs: 5000,
        },
      }),
      line({
        type: 'user',
        timestamp: '2026-10-18T10:00:20.000Z',
        message: { content: [{ type: 'tool_result', tool_use_id: 'call-t', content: 'done' }] },
        toolUseResult: {
          agentId: 'ag2',
          status: 'completed',
          totalTokens: 9,
          totalToolUseCount: 1,
          totalDurationMs: 1000,
        },
      }),
      text('assistant', '完成'),
    ]
    writeFileSync(`${dir}.jsonl`, rows.join('\n') + '\n')
    const runs = loadSavedRuns(dir)
    expect(runs.workflows).toHaveLength(1)
    expect(runs.workflows[0]).toMatchObject({ id: 'wf-1', name: '审查', toolUseId: 'call-wf' })
    expect(runs.agents.map(a => a.id)).toEqual(['ag1', 'ag2'])
    expect(runs.agents[0]).toMatchObject({
      label: '查日志',
      type: 'general',
      prompt: '去查',
      model: 'sonnet',
      tokens: 123,
      toolCalls: 4,
      durationMs: 5000,
      state: 'completed',
      toolUseId: 'call-a',
      startedAt: Date.parse('2026-10-18T10:00:10.000Z') - 5000,
    })
    expect(runs.agents[1]).toMatchObject({ label: '旧名字', type: 'old', toolUseId: 'call-t' })

    // 去掉所有无关行，结果完全一样
    writeFileSync(`${dir}.jsonl`, rows.filter(r => !r.includes('"image"') && !r.includes('"text"')).join('\n') + '\n')
    expect(loadSavedRuns(dir)).toEqual(runs)
  })

  it('没有记录文件或文件里没有相关行时是空的', () => {
    expect(loadSavedRuns(join(root, 'none'))).toEqual({ workflows: [], agents: [] })
    writeFileSync(join(root, 'plain.jsonl'), [text('user', '只是聊天'), image].join('\n'))
    expect(loadSavedRuns(join(root, 'plain'))).toEqual({ workflows: [], agents: [] })
    rmSync(join(root, 'plain.jsonl'))
  })
})

describe('子智能体的对话：transcriptItems', () => {
  it('整段只有 <system-reminder> 的用户文字不显示，带了别的话的照旧；主会话的记录不受影响', () => {
    const reminder = '<system-reminder>\n交接说明\n</system-reminder>'
    const mixed = `${reminder}\n另外注意`
    const rows = [
      { type: 'user', message: { content: '做这件事' } },
      { type: 'user', message: { content: reminder } },
      { type: 'user', message: { content: [{ type: 'text', text: `${reminder}\n${reminder}` }] } },
      { type: 'user', message: { content: [{ type: 'text', text: mixed }] } },
    ]
    const texts = (task: boolean) =>
      transcriptItems(rows, '/proj', { task }).map(i => (i.kind === 'user' ? i.text : ''))
    expect(texts(true)).toEqual(['做这件事', mixed])
    expect(texts(false)).toHaveLength(4)
  })
})

describe('终端模式里还没跑完的（docs/ui/tui-toggle.md §13.3）', () => {
  it('编排从 journal 拼、子智能体按记录和 meta 认；追加的行读得到；终端关了算已停止；跑完用结果文件', () => {
    const since = Date.now() - 60_000
    const now = () => new Date().toISOString()
    const dir = join(root, 'live')
    const run = join(dir, 'subagents', 'workflows', 'wf_ab-1')
    mkdirSync(run, { recursive: true })
    const main = dir + '.jsonl'
    const states = (live: boolean) => {
      const r = loadSavedRuns(dir, { since, live })
      return { flows: r.workflows.map(w => [w.id, w.status, w.agents.map(a => a.state)]), agents: r.agents }
    }
    writeFileSync(main, text('user', '你好') + '\n')
    expect(states(true).flows).toEqual([])
    const launch = line({
      type: 'user',
      timestamp: now(),
      message: { content: [{ type: 'tool_result', tool_use_id: 'call-w', content: 'ok' }] },
      toolUseResult: { taskType: 'local_workflow', taskId: 'task1', workflowName: '审查', runId: 'wf_ab-1' },
    })
    // 正在写的半行先不算，写完了再认
    appendFileSync(main, launch.slice(0, 40))
    expect(states(true).flows).toEqual([])
    appendFileSync(main, launch.slice(40) + '\n')
    writeFileSync(
      join(run, 'journal.jsonl'),
      [
        line({ type: 'launched' }),
        line({ type: 'started', agentId: 'x1', label: '甲', phase: '查' }),
        line({ type: 'started', agentId: 'x2', label: '乙', phase: '验' }),
        line({ type: 'result', agentId: 'x1', result: 'ok' }),
      ].join('\n') + '\n',
    )
    const sub = join(dir, 'subagents', 'agent-b1.jsonl')
    const row = (content: unknown[]) =>
      line({ type: 'assistant', timestamp: now(), message: { id: 'm', model: 'claude-opus-5-6', content } }) + '\n'
    writeFileSync(sub, row([{ type: 'tool_use', id: 't1', name: 'Bash' }]))
    const meta = { agentType: 'Explore', description: '找文件', toolUseId: 'call-b' }
    writeFileSync(sub.replace('.jsonl', '.meta.json'), line(meta))

    expect(states(true).flows).toEqual([['task1', 'running', ['done', 'running']]])
    expect(loadSavedRuns(dir, { since, live: true }).workflows[0]).toMatchObject({
      name: '审查',
      toolUseId: 'call-w',
      phases: [
        { index: 1, title: '查' },
        { index: 2, title: '验' },
      ],
    })
    expect(states(true).agents).toMatchObject([
      { id: 'b1', label: '找文件', type: 'Explore', state: 'running', toolUseId: 'call-b' },
    ])
    expect(states(false).flows).toEqual([['task1', 'stopped', ['done', 'stopped']]])
    expect(states(false).agents[0].state).toBe('stopped')
    // 很久没动静：不再算在跑
    const old = Date.now() / 1000 - 30
    utimesSync(sub, old - 3600, old - 3600)
    expect(states(true).agents[0].state).toBe('stopped')
    writeFileSync(sub.replace('.jsonl', '.meta.json'), line({ ...meta, finished: true }))
    utimesSync(sub, old, old)
    expect(states(true).agents[0].state).toBe('completed')

    // 用户按 Esc 打断的不算在跑
    const stop = { type: 'user', message: { content: [{ type: 'text', text: '[Request interrupted by user]' }] } }
    appendFileSync(sub, line(stop) + '\n')
    expect(states(true).agents[0].state).toBe('stopped')

    // 完成的通知之后又接着跑：旧通知不算数
    const note = (at: number) =>
      line({
        type: 'queue-operation',
        operation: 'enqueue',
        timestamp: new Date(at).toISOString(),
        content: '<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n</task-notification>',
      }) + '\n'
    writeFileSync(sub.replace('.jsonl', '.meta.json'), line(meta))
    writeFileSync(sub, row([{ type: 'tool_use', id: 't2', name: 'Bash' }]))
    appendFileSync(main, note(Date.now() - 20_000))
    expect(states(true).agents[0].state).toBe('running')
    appendFileSync(main, note(Date.now()))
    expect(states(true).agents[0].state).toBe('completed')

    // 编排智能体的第一行是转述的用户原话：不当成任务和开始时间
    const said = (at: number, t: string) =>
      line({ type: 'user', timestamp: new Date(at).toISOString(), message: { content: t } }) + '\n'
    const began = Date.now() - 5000
    writeFileSync(
      join(run, 'agent-x2.jsonl'),
      said(began - 400_000, '[Workflow harness — user request]\n原话') + said(began, '真正的任务') + row([]),
    )
    expect(loadSavedRuns(dir, { since, live: true }).workflows[0].agents[1]).toMatchObject({
      prompt: '真正的任务',
      startedAt: began,
    })

    // 停掉后用同一个 runId 恢复：旧的那次算停了；重跑的调用只留最后一次
    appendFileSync(main, launch.replace('task1', 'task2') + '\n')
    const start = (agentId: string) => line({ type: 'started', key: 'k', agentId }) + '\n'
    appendFileSync(join(run, 'journal.jsonl'), start('x3') + start('x4'))
    const flows = states(true).flows
    expect(flows.map(f => f.slice(0, 2))).toEqual([
      ['task1', 'stopped'],
      ['task2', 'running'],
    ])
    expect(flows[1][2]).toHaveLength(3)
    writeFileSync(main, launch + '\n')

    mkdirSync(join(dir, 'workflows'))
    writeFileSync(join(dir, 'workflows', 'wf_ab-1.json'), line({ taskId: 'task1', status: 'completed' }))
    expect(states(true).flows).toEqual([['task1', 'completed', []]])
    // 不是终端模式：没跑完的编排照旧不列
    rmSync(join(dir, 'workflows'), { recursive: true })
    expect(loadSavedRuns(dir).workflows).toEqual([])
  })
})
