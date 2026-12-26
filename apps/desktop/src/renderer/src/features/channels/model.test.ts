import { afterEach, describe, expect, it } from 'vitest'
import type { Channel, ChannelMember, ChannelMessage } from '@/data/types'
import { setCurrentLocale } from '../../i18n/core'
import {
  appendMessage,
  buildTimeline,
  continuesTask,
  createMessage,
  defaultMentionIndex,
  duplicateName,
  engineResetFields,
  filterMentionable,
  firstUnreadAt,
  tasksWithResult,
  insertMention,
  markRead,
  mentionAllOption,
  mentionAt,
  mentionsAll,
  parseMentions,
  remoteAgents,
  sharedDirAgents,
  channelLoad,
  dirConflicts,
  memberLoad,
  splitMentions,
  stripPlanJson,
  unreadTotal,
} from './model'
import { isReservedMentionName } from '../../../../shared/channels/mentions'
import { formatClock, formatDay } from './format'

afterEach(() => setCurrentLocale('zh-CN'))

const DAY1 = new Date(2026, 9, 7).getTime()
const DAY2 = new Date(2026, 9, 8).getTime()
const min = (n: number) => n * 60_000
const text = (
  id: string,
  authorId: string,
  at: number,
  extra: Partial<Extract<ChannelMessage, { kind: 'message' }>> = {},
): ChannelMessage => ({ kind: 'message', id, channelId: 'c', at, authorId, text: id, format: 'plain', ...extra })

const members: ChannelMember[] = [
  { id: 'me', kind: 'human', name: '林夏', you: true },
  {
    id: 'fe',
    kind: 'agent',
    name: '前端助手',
    engine: 'claude',
    model: null,
    machineId: 'local',
    machine: '这台电脑',
    status: 'idle',
  },
  {
    id: 'fe2',
    kind: 'agent',
    name: '前端',
    engine: 'codex',
    model: null,
    machineId: 'local',
    machine: '这台电脑',
    status: 'idle',
  },
  { id: 'zn', kind: 'human', name: '周宁' },
]

const agentOf = (m: ChannelMember): Extract<ChannelMember, { kind: 'agent' }> => {
  if (m.kind !== 'agent') throw new Error('not an agent')
  return m
}

describe('频道时间线', () => {
  it('同一作者 5 分钟内合并；换人、超时、带引用、任务卡都会断开', () => {
    const rows = buildTimeline([
      text('a1', 'me', DAY1 + min(600)),
      text('a2', 'me', DAY1 + min(603)),
      text('a3', 'me', DAY1 + min(610)),
      text('b1', 'fe', DAY1 + min(611)),
      text('b2', 'fe', DAY1 + min(612), { replyToId: 'a1' }),
      {
        kind: 'task',
        id: 't1',
        channelId: 'c',
        at: DAY1 + min(613),
        authorId: 'me',
        assigneeId: 'fe',
        title: 't',
        status: 'running',
      },
      text('b3', 'fe', DAY1 + min(614)),
    ])
    expect(rows.map(r => (r.kind === 'group' ? r.items.map(i => i.id).join('+') : r.kind))).toEqual([
      'day',
      'a1+a2',
      'a3',
      'b1',
      'b2',
      'task',
      'b3',
    ])
  })
  it('牵头成员直接回答、没拆出步骤的流程不上时间线；手动的空流程照常显示', () => {
    const flow = (auto: boolean) => ({
      title: 't',
      status: 'stopped' as const,
      steps: [],
      maxRejects: 3,
      planner: { memberId: 'fe', request: 'r', taskId: null, auto },
    })
    const rows = buildTimeline([
      text('auto', 'me', DAY1 + min(600), { flow: flow(true) }),
      text('manual', 'me', DAY1 + min(601), { flow: flow(false) }),
      // 拟计划没做完关掉的：照常显示，卡上写明原因
      text('failed', 'me', DAY1 + min(602), { flow: { ...flow(true), planFailed: { error: '额度不足' } } }),
    ])
    expect(rows.map(r => (r.kind === 'flow' ? r.key : r.kind))).toEqual(['day', 'manual', 'failed'])
  })
  it('拟计划的流程卡单独一行（拟计划的成员那边），你那条消息下面记一笔；拟计划任务卡收进流程卡，要你处理时照常显示', () => {
    const flow = {
      title: 't',
      status: 'planning' as const,
      steps: [],
      maxRejects: 3,
      planner: { memberId: 'fe', request: 'r', taskId: 'plan', mention: true },
    }
    const task = (id: string, stepId: string, status: 'running' | 'waiting') => ({
      kind: 'task' as const,
      id,
      channelId: 'c',
      at: DAY1 + min(601),
      authorId: 'me',
      assigneeId: 'fe',
      title: id,
      status,
      sourceMessageId: 'f1',
      flow: { messageId: 'f1', stepId },
    })
    const rows = buildTimeline([
      text('a1', 'me', DAY1 + min(600)),
      text('f1', 'me', DAY1 + min(600), { flow }),
      task('plan', '', 'running'),
      task('step', 's1', 'running'),
      text('a2', 'me', DAY1 + min(602)),
    ])
    expect(rows.map(r => (r.kind === 'group' ? r.items.map(i => i.id).join('+') : r.key))).toEqual([
      `day-${DAY1}`,
      'a1',
      'f1',
      // 流程步骤的任务卡画在画布上，时间线上不再挂一行
      'a2',
    ])
    const group = rows[1]
    expect(group.kind === 'group' && group.flows?.a1?.map(f => f.id)).toEqual(['f1'])
    const card = rows[2]
    expect(card.kind === 'flow' && card.part).toBe('whole')
    // 拟计划的活等你确认：任务卡照常显示
    const waiting = buildTimeline([
      text('a1', 'me', DAY1 + min(600)),
      text('f1', 'me', DAY1 + min(600), { flow }),
      task('plan', '', 'waiting'),
    ])
    expect(waiting.map(r => r.key)).toEqual([`day-${DAY1}`, 'a1', 'f1', 'plan'])
    // 前面不是同一个人刚发的消息：流程卡照常单独一行，拟计划的任务卡照样收进去
    const alone = buildTimeline([
      text('b1', 'fe', DAY1 + min(600)),
      text('f1', 'me', DAY1 + min(600), { flow }),
      task('plan', '', 'running'),
    ])
    expect(alone.map(r => r.key)).toEqual([`day-${DAY1}`, 'b1', 'f1'])
  })
  it('回答了问题：原位置是问题，你那条回答后面是计划；回答那条不在时间线上时不拆', () => {
    const flow = {
      title: 't',
      status: 'draft' as const,
      steps: [],
      maxRejects: 3,
      planner: { memberId: 'fe', request: 'r', taskId: 'plan', mention: true },
      questions: [{ q: 'q1', options: ['x'], answer: 'x' }],
      answersId: 'ans',
    }
    const rows = buildTimeline([
      text('a1', 'me', DAY1 + min(600)),
      text('f1', 'me', DAY1 + min(600), { flow }),
      text('ans', 'me', DAY1 + min(603)),
      text('a2', 'me', DAY1 + min(604)),
    ])
    expect(
      rows.map(r =>
        r.kind === 'group' ? r.items.map(i => i.id).join('+') : r.kind === 'flow' ? `${r.key}/${r.part}` : r.key,
      ),
    ).toEqual([`day-${DAY1}`, 'a1', 'f1/questions', 'ans', 'f1:plan/plan', 'a2'])
    // 旧数据：没记回答那条（或不在这页）就一整张
    const old = buildTimeline([text('a1', 'me', DAY1 + min(600)), text('f1', 'me', DAY1 + min(600), { flow })])
    expect(old.map(r => (r.kind === 'flow' ? r.part : r.kind))).toEqual(['day', 'group', 'whole'])
    // 问题还没都答（又问了一轮）：不拆
    const again = buildTimeline([
      text('f1', 'me', DAY1 + min(600), { flow: { ...flow, questions: [{ q: 'q2', options: [] }] } }),
      text('ans', 'me', DAY1 + min(603)),
    ])
    expect(again.map(r => (r.kind === 'flow' ? r.part : r.kind))).toEqual(['day', 'whole', 'group'])
  })
  it('交回计划后紧跟着复述计划的长回复也收进卡里，不和卡重复', () => {
    const flow = {
      title: 't',
      status: 'draft' as const,
      steps: [],
      maxRejects: 3,
      planner: { memberId: 'fe', request: 'r', taskId: 'plan', mention: true },
    }
    const recap = '我已经把计划交上去了，你确认后才会开工。'.repeat(20)
    const rows = buildTimeline([
      text('f1', 'me', DAY1 + min(600), { flow }),
      {
        kind: 'task',
        id: 'plan',
        channelId: 'c',
        at: DAY1 + min(600),
        authorId: 'me',
        assigneeId: 'fe',
        title: 'plan',
        status: 'done',
        flow: { messageId: 'f1', stepId: '' },
      },
      text('r1', 'fe', DAY1 + min(601), { taskId: 'plan', text: recap }),
    ])
    expect(rows.some(r => r.kind === 'group')).toBe(false)
    const card = rows.find(r => r.kind === 'flow')
    expect(card?.kind === 'flow' && card.raw).toEqual([recap])
    expect(card?.kind === 'flow' && card.note).toBeUndefined()
  })
  it('拟计划的成员回复里带计划的整条收进流程卡（卡在时间线上时），别的回复照常', () => {
    const flow = {
      title: 't',
      status: 'draft' as const,
      steps: [],
      maxRejects: 3,
      planner: { memberId: 'fe', request: 'r', taskId: 'plan', mention: true },
    }
    const json = '{"summary":"s","title":"t","steps":[]}'
    const fence = '```'
    const rows = buildTimeline([
      text('f1', 'me', DAY1 + min(600), { flow }),
      {
        kind: 'task',
        id: 'plan',
        channelId: 'c',
        at: DAY1 + min(600),
        authorId: 'me',
        assigneeId: 'fe',
        title: 'plan',
        status: 'done',
        flow: { messageId: 'f1', stepId: '' },
      },
      text('r1', 'fe', DAY1 + min(601), { taskId: 'plan', text: json }),
      text('r2', 'fe', DAY1 + min(602), { taskId: 'plan', text: `改了第 2 步\n${fence}json\n${json}\n${fence}` }),
      text('r3', 'fe', DAY1 + min(603), { taskId: 'plan', text: '这个直接回答就行'.repeat(30) }),
      text('r4', 'fe', DAY1 + min(604), { taskId: 'other', text: json }),
    ])
    const groups = rows.flatMap(r => (r.kind === 'group' ? r.items : []))
    expect(groups.map(m => [m.id, m.text])).toEqual([
      ['r3', '这个直接回答就行'.repeat(30)],
      ['r4', json],
    ])
    const card = rows.find(r => r.kind === 'flow')
    expect(card?.kind === 'flow' && card.raw?.length).toBe(2)
  })
  it('流程步骤的结果写成交付回执；步骤任务卡不挂行，要你处理时照常显示', () => {
    const flow = {
      title: 't',
      status: 'running' as const,
      steps: [
        {
          id: 's1',
          title: '做',
          memberId: 'fe',
          deps: [],
          kind: 'work' as const,
          taskId: 't1',
          status: 'delivered' as const,
          rejects: 0,
        },
      ],
      maxRejects: 3,
    }
    const task = (status: 'done' | 'waiting'): ChannelMessage => ({
      kind: 'task',
      id: 't1',
      channelId: 'c',
      at: DAY1 + min(601),
      authorId: 'me',
      assigneeId: 'fe',
      title: '做',
      status,
      flow: { messageId: 'f1', stepId: 's1' },
    })
    const rows = buildTimeline([
      text('f1', 'me', DAY1 + min(600), { flow }),
      task('done'),
      text('r1', 'fe', DAY1 + min(602), { taskId: 't1', text: '很长的一段回复' }),
      text('r2', 'fe', DAY1 + min(603), { taskId: 'other' }),
    ])
    expect(rows.map(r => `${r.kind}:${r.key}`)).toEqual([`day:day-${DAY1}`, 'flow:f1', 'receipt:r1', 'group:r2'])
    const receipt = rows[2]
    expect(receipt.kind === 'receipt' && [receipt.task.id, receipt.flow.id]).toEqual(['t1', 'f1'])
    // 等你确认：任务卡照常显示
    const waiting = buildTimeline([text('f1', 'me', DAY1 + min(600), { flow }), task('waiting')])
    expect(waiting.map(r => r.kind)).toEqual(['day', 'flow', 'task'])
  })
  it('交回计划后那句收尾的话并进草稿卡，不单独占一条', () => {
    const flow = {
      title: 't',
      status: 'draft' as const,
      steps: [],
      maxRejects: 3,
      planner: { memberId: 'fe', request: 'r', taskId: 'plan', mention: true },
    }
    const rows = buildTimeline([
      text('f1', 'me', DAY1 + min(600), { flow }),
      {
        kind: 'task',
        id: 'plan',
        channelId: 'c',
        at: DAY1 + min(600),
        authorId: 'me',
        assigneeId: 'fe',
        title: 'plan',
        status: 'done',
        flow: { messageId: 'f1', stepId: '' },
      },
      text('r1', 'fe', DAY1 + min(601), { taskId: 'plan', text: '流程已拆好并提交：两项实现并行。' }),
    ])
    expect(rows.map(r => r.kind)).toEqual(['day', 'flow'])
    const card = rows[1]
    expect(card.kind === 'flow' && [card.note, card.raw]).toEqual([
      '流程已拆好并提交：两项实现并行。',
      ['流程已拆好并提交：两项实现并行。'],
    ])
  })
  it('卡上在问你问题时，紧跟着把问题复述一遍的回复收进原始回复', () => {
    const flow = {
      title: 't',
      status: 'planning' as const,
      steps: [],
      maxRejects: 3,
      questions: [{ q: '代码在哪', options: [] }],
      planner: { memberId: 'fe', request: 'r', taskId: 'plan', mention: true },
    }
    const recap = '在开始拆流程之前，有几件事得先请你定一下。'.repeat(20)
    const rows = buildTimeline([
      text('f1', 'me', DAY1 + min(600), { flow }),
      {
        kind: 'task',
        id: 'plan',
        channelId: 'c',
        at: DAY1 + min(600),
        authorId: 'me',
        assigneeId: 'fe',
        title: 'plan',
        status: 'done',
        flow: { messageId: 'f1', stepId: '' },
      },
      text('r1', 'fe', DAY1 + min(601), { taskId: 'plan', text: recap }),
      text('u1', 'me', DAY1 + min(602)),
      text('r2', 'fe', DAY1 + min(603), { taskId: 'plan', text: '回答你刚才问的' }),
    ])
    expect(rows.map(r => (r.kind === 'group' ? r.items.map(i => i.id).join('+') : r.kind))).toEqual([
      'day',
      'flow',
      'u1',
      'r2',
    ])
    const card = rows[1]
    expect(card.kind === 'flow' && [card.note, card.raw]).toEqual([undefined, [recap]])
  })
  it('答完问题后交回计划、已经开工：紧跟着复述计划的回复也收进卡里', () => {
    const flow = {
      title: 't',
      status: 'running' as const,
      steps: [],
      maxRejects: 3,
      questions: [{ q: '代码在哪', options: [], answer: 'a' }],
      answersId: 'u1',
      planner: { memberId: 'fe', request: 'r', taskId: 'plan', auto: true },
    }
    const ask = '这个需求还有几处我定不下来，所以先发了几个问题。'.repeat(20)
    const recap = '我已经按你的回答交了计划，现在还没开工。'.repeat(20)
    const rows = buildTimeline([
      text('f1', 'me', DAY1 + min(600), { flow }),
      {
        kind: 'task',
        id: 'plan',
        channelId: 'c',
        at: DAY1 + min(600),
        authorId: 'me',
        assigneeId: 'fe',
        title: 'plan',
        status: 'done',
        flow: { messageId: 'f1', stepId: '' },
      },
      text('r1', 'fe', DAY1 + min(601), { taskId: 'plan', text: ask }),
      text('u1', 'me', DAY1 + min(602)),
      text('r2', 'fe', DAY1 + min(603), { taskId: 'plan', text: recap }),
    ])
    expect(rows.map(r => (r.kind === 'group' ? r.items.map(i => i.id).join('+') : r.kind))).toEqual([
      'day',
      'flow',
      'u1',
      'flow',
    ])
    expect(rows.flatMap(r => (r.kind === 'flow' ? [r.raw] : []))).toEqual([[ask], [recap]])
  })
  it('认出回复里的计划 JSON：代码块、整段、夹在话中间；别的 JSON 不动', () => {
    const plan = '{"questions":[{"q":"a","options":[]}]}'
    expect(stripPlanJson(plan)).toEqual({ text: '', found: true })
    expect(stripPlanJson('计划如下：\n```json\n' + plan + '\n```')).toEqual({ text: '', found: true })
    expect(stripPlanJson('先问几件事 ' + plan + ' 谢谢')).toEqual({ text: '先问几件事  谢谢', found: true })
    expect(stripPlanJson('```json\n{"a":1}\n```').found).toBe(false)
  })
  it('只在讨论串里的消息不上主时间线，也不打断前后的分组', () => {
    const rows = buildTimeline([
      text('a1', 'me', DAY1 + min(600)),
      text('in', 'fe', DAY1 + min(601), { threadId: 'a1' }),
      text('a2', 'me', DAY1 + min(602)),
    ])
    expect(rows.map(r => (r.kind === 'group' ? r.items.map(i => i.id).join('+') : r.kind))).toEqual(['day', 'a1+a2'])
  })
  it('跨天插日期分隔并断开分组；新消息分隔只插一次', () => {
    const rows = buildTimeline(
      [
        text('a1', 'me', DAY1 + min(23 * 60 + 58)),
        text('a2', 'me', DAY2 + min(1)),
        text('a3', 'fe', DAY2 + min(10)),
        text('a4', 'fe', DAY2 + min(11)),
      ],
      { newFrom: DAY2 + min(10) },
    )
    expect(
      rows.map(r =>
        r.kind === 'group'
          ? r.items.map(i => i.id).join('+')
          : r.kind === 'day'
            ? `day:${r.at === DAY1 ? 1 : 2}`
            : r.kind,
      ),
    ).toEqual(['day:1', 'a1', 'day:2', 'a2', 'new', 'a3+a4'])
  })
  it('派活那条消息在时间线上时任务卡挂在它下面，不单独占一行、也不打断分组', () => {
    const task = (id: string, source?: string): ChannelMessage => ({
      kind: 'task',
      id,
      channelId: 'c',
      at: DAY1 + min(601),
      authorId: 'me',
      assigneeId: 'fe',
      title: 't',
      status: 'running',
      ...(source ? { sourceMessageId: source } : {}),
    })
    const rows = buildTimeline([
      text('a1', 'me', DAY1 + min(600)),
      task('t1', 'a1'),
      task('t2', 'gone'),
      text('a2', 'me', DAY1 + min(602)),
      task('t3', 'a2'),
      text('r', 'fe', DAY1 + min(603), { taskId: 't1' }),
    ])
    expect(rows.map(r => (r.kind === 'group' ? r.items.map(i => i.id).join('+') : r.kind))).toEqual([
      'day',
      'a1',
      'task',
      'a2',
      'r',
    ])
    const g = rows[1]
    expect(g.kind === 'group' && Object.keys(g.tasks ?? {})).toEqual(['a1'])
    const g2 = rows[3]
    expect(g2.kind === 'group' && g2.tasks?.a2?.map(t => t.id)).toEqual(['t3'])
    expect([
      ...tasksWithResult([
        text('r', 'fe', 1, { taskId: 't1' }),
        text('x', 'fe', 2, { taskId: 't9', threadId: 'q' }),
      ]).keys(),
    ]).toEqual(['t1'])
  })
  it('完成状态只跟最后一条结果，紧邻的问题不再引用，隔开的仍能跳回原问题', () => {
    const ask = text('ask', 'me', 100)
    const task: ChannelMessage = {
      kind: 'task',
      id: 't',
      channelId: 'c',
      at: 101,
      authorId: 'me',
      assigneeId: 'fe',
      title: '排查卡单',
      status: 'done',
      sourceMessageId: ask.id,
    }
    const reply = text('r', 'fe', 102, { taskId: task.id, replyToId: task.id })
    const rows = buildTimeline([ask, task, reply])
    expect(rows[1]).not.toHaveProperty('tasks')
    expect(rows[2]).toMatchObject({ resultTask: task, items: [{ id: 'r', replyToId: null }] })
    expect(reply).toMatchObject({ replyToId: task.id })
    const follow = buildTimeline([ask, task, reply, text('next', 'fe', 103, { taskId: task.id, replyToId: task.id })])
    expect(follow[2]).not.toHaveProperty('resultTask')
    expect(follow[3]).toMatchObject({ resultTask: task, items: [{ id: 'next', replyToId: ask.id }] })
    const deciding = buildTimeline([ask, { ...task, decision: '现在合并吗？' }, reply])
    expect(deciding[1]).toMatchObject({ tasks: { ask: [{ id: task.id }] } })
    expect(deciding[2]).not.toHaveProperty('resultTask')
  })
  it('连续添加成员合并成一行，未读分隔之后单独显示', () => {
    const events = ['fe', 'fe2', 'zn'].map(
      (targetId, at): ChannelMessage => ({
        kind: 'event',
        event: 'added',
        channelId: 'c',
        id: targetId,
        actorId: 'me',
        targetId,
        at,
      }),
    )
    const rows = buildTimeline(events, { newFrom: 2 })
    expect(rows.slice(1)).toMatchObject([
      { kind: 'event', targets: ['fe', 'fe2'] },
      { kind: 'new' },
      { kind: 'event', message: { targetId: 'zn' } },
    ])
  })
  it('同一天隔了 10 分钟以上插时间分隔；日期分隔带当天第一条的时间', () => {
    const rows = buildTimeline([
      text('a1', 'me', DAY1 + min(600)),
      text('a2', 'me', DAY1 + min(605)),
      text('b1', 'fe', DAY1 + min(620)),
    ])
    expect(rows.map(r => (r.kind === 'group' ? r.items.map(i => i.id).join('+') : r.kind))).toEqual([
      'day',
      'a1+a2',
      'time',
      'b1',
    ])
    expect(rows[0].kind === 'day' && rows[0].first).toBe(DAY1 + min(600))
  })
  it('最早未读：只算别人的消息和任务卡，不算事件', () => {
    const list: ChannelMessage[] = [
      text('a', 'fe', 1),
      text('b', 'me', 2),
      { kind: 'event', id: 'e', channelId: 'c', at: 3, event: 'joined', actorId: 'zn' },
      text('c', 'fe', 4),
      text('d', 'zn', 5),
    ]
    expect(firstUnreadAt(list, 2, 'me')).toBe(4)
    expect(firstUnreadAt(list, 9, 'me')).toBe(1)
    expect(firstUnreadAt(list, 0, 'me')).toBeNull()
  })
})

describe('@提及', () => {
  it('@ 前面不能紧跟英文字母 / 数字，遇到空白结束；中文和标点后面可以', () => {
    expect(mentionAt('@前端', 3)).toEqual({ start: 0, query: '前端' })
    expect(mentionAt('请 @审', 4)).toEqual({ start: 2, query: '审' })
    expect(mentionAt('请@审', 3)).toEqual({ start: 1, query: '审' })
    expect(mentionAt('好了，@构', 5)).toEqual({ start: 3, query: '构' })
    expect(mentionAt('a@b', 3)).toBeNull()
    expect(mentionAt('x.y@b', 5)).toBeNull()
    expect(mentionAt('@前端 好的', 6)).toBeNull()
    expect(mentionAt('没有', 2)).toBeNull()
  })
  it('插入名字后补空格，光标落在空格后；后面已有空白时不重复加', () => {
    expect(insertMention('请 @前 看看', { start: 2, end: 4 }, '前端助手')).toEqual({
      text: '请 @前端助手 看看',
      caret: 8,
    })
    expect(insertMention('@前', { start: 0, end: 2 }, '前端助手')).toEqual({ text: '@前端助手 ', caret: 6 })
  })
  it('名字长的优先匹配，按出现顺序去重，不认识的 @ 当普通文字', () => {
    expect(parseMentions('@前端助手 和 @前端 还有 @前端助手 以及 @不存在', members)).toEqual(['fe', 'fe2'])
    expect(splitMentions('请 @周宁 看下', members)).toEqual([
      { text: '请 ' },
      { text: '@周宁', memberId: 'zn' },
      { text: ' 看下' },
    ])
    expect(parseMentions('mail@周宁', members)).toEqual([])
    expect(parseMentions('好了，@周宁 再看一次', members)).toEqual(['zn'])
  })
  it('@全体 / @all 展开成所有 AI 成员（按成员顺序、去重），真人不算', () => {
    expect(parseMentions('@全体 你们好', members)).toEqual(['fe', 'fe2'])
    expect(parseMentions('@周宁 @All 看下', members)).toEqual(['zn', 'fe', 'fe2'])
    expect(parseMentions('@前端 先看，@全体 再一起', members)).toEqual(['fe2', 'fe'])
    expect(splitMentions('请@全体看下', members)).toEqual([
      { text: '请' },
      { text: '@全体', all: true },
      { text: '看下' },
    ])
    expect(splitMentions('@all, go', members)).toEqual([{ text: '@all', all: true }, { text: ', go' }])
    expect(mentionsAll('@全体 好', members)).toBe(true)
    expect(mentionsAll('@前端 好', members)).toBe(false)
  })
  it('@全体 的边界：@allen、mail@all、没有 AI 成员时都当普通文字；同名成员优先', () => {
    expect(parseMentions('@allen 在吗', members)).toEqual([])
    expect(parseMentions('mail@all.com', members)).toEqual([])
    expect(parseMentions('@all_x', members)).toEqual([])
    const humans = members.filter(m => m.kind === 'human')
    expect(parseMentions('@全体 你们好', humans)).toEqual([])
    expect(splitMentions('@全体', humans)).toEqual([{ text: '@全体' }])
    // 不带 kind 的成员列表：@全体 不展开
    expect(parseMentions('@全体', [{ id: 'x', name: '前端' }])).toEqual([])
    // 老数据里已经有叫「全体」的成员：@全体 指它
    const named: ChannelMember[] = [...members, { ...agentOf(members[1]), id: 'q', name: '全体' }]
    expect(parseMentions('@全体', named)).toEqual(['q'])
  })
  it('「全体」「all」是保留名，不分大小写、忽略首尾空白', () => {
    expect(isReservedMentionName('全体')).toBe(true)
    expect(isReservedMentionName(' ALL ')).toBe(true)
    expect(isReservedMentionName('全体成员')).toBe(false)
    expect(isReservedMentionName('allen')).toBe(false)
  })
  it('@ 菜单的「全体」：2 个以上 AI 成员、输入是「全体」或「all」的开头时才有', () => {
    expect(mentionAllOption(members, '')).toEqual({ count: 2 })
    expect(mentionAllOption(members, '全')).toEqual({ count: 2 })
    expect(mentionAllOption(members, 'AL')).toEqual({ count: 2 })
    expect(mentionAllOption(members, '前')).toBeNull()
    expect(mentionAllOption(members.slice(0, 2), '')).toBeNull()
  })
  it('同一个目录的提示只算这个频道里的 AI 成员，不到 2 个不提示', () => {
    const fe = agentOf(members[1])
    const fe2 = agentOf(members[2])
    expect(
      sharedDirAgents([
        members[0],
        { ...fe, sharesDirWith: ['前端'] },
        { ...fe2, sharesDirWith: ['前端助手'] },
        members[3],
      ]),
    ).toEqual(['前端助手', '前端'])
    expect(sharedDirAgents([{ ...fe, sharesDirWith: ['别的频道的'] }, fe2])).toEqual([])
    expect(sharedDirAgents([fe, fe2])).toEqual([])
  })
  // docs/ui/channel-member-row.md §3
  it('复制成员的名字：原名加数字，复制出来的接着往后数，避开已有的，不超过 40 个字', () => {
    expect(duplicateName('前端助手', ['前端助手'])).toBe('前端助手 2')
    expect(duplicateName('前端助手', ['前端助手', '前端助手 2', '前端助手 3'])).toBe('前端助手 4')
    // 复制「前端助手 2」：接着数，不叫「前端助手 2 2」
    expect(duplicateName('前端助手 2', ['前端助手', '前端助手 2'])).toBe('前端助手 3')
    // 名字本来就以数字结尾（没有叫「Sonnet」的成员）：当成名字的一部分
    expect(duplicateName('Sonnet 5', ['Sonnet 5'])).toBe('Sonnet 5 2')
    // 不分大小写
    expect(duplicateName('Bot', ['bot', 'BOT 2'])).toBe('Bot 3')
    const long = '很'.repeat(40)
    const copied = duplicateName(long, [long])
    expect(copied).toBe(`${'很'.repeat(38)} 2`)
    expect(copied).toHaveLength(40)
  })
  it('换引擎后哪几项被换掉：没换过引擎都不标；原来就是默认的不算；换回原来的值就不标了', () => {
    const before = { source: 'self', model: 'claude-opus-5-5', permission: 'auto', effort: 'xhigh' }
    const none = { source: false, model: false, permission: false, effort: false }
    expect(engineResetFields(null, before)).toEqual(none)
    expect(engineResetFields(before, before)).toEqual(none)
    expect(engineResetFields(before, { source: 'self', model: '', permission: '', effort: 'xhigh' })).toEqual({
      ...none,
      model: true,
      permission: true,
    })
    // 原来模型、权限、强度就是默认：换引擎后选了别的也不是「被换掉」；来源变了照样标
    expect(
      engineResetFields(
        { source: 'platform', model: '', permission: '', effort: '' },
        { source: 'self', model: 'gpt-5.5', permission: 'plan', effort: 'high' },
      ),
    ).toEqual({ ...none, source: true })
  })
  it('读不到本机路径的提示：只算这条会派给的 SSH 成员（@ 到的、@全体、被追加要求的）', () => {
    const local = agentOf(members[1])
    const remote = { ...agentOf(members[2]), machineId: 'ssh-ab', machine: 'dev-box' }
    const list = [members[0], local, remote]
    const names = (text: string, assignee?: string) => remoteAgents(text, list, assignee).map(m => m.name)
    expect(names('看下这个')).toEqual([])
    expect(names(`@${local.name} 看下`)).toEqual([])
    expect(names(`@${remote.name} 看下`)).toEqual([remote.name])
    expect(names('@全体 看下')).toEqual([remote.name])
    expect(names('再看下', remote.id)).toEqual([remote.name])
  })
  it('@ 菜单默认选第一个成员；只有在输入「全」「全体」「al」「all」时默认选「全体」', () => {
    expect(defaultMentionIndex('', true, 2)).toBe(1)
    expect(defaultMentionIndex('a', true, 2)).toBe(1)
    expect(defaultMentionIndex('前', true, 2)).toBe(1)
    expect(defaultMentionIndex('全', true, 2)).toBe(0)
    expect(defaultMentionIndex('AL', true, 1)).toBe(0)
    expect(defaultMentionIndex('全体', true, 0)).toBe(0)
    expect(defaultMentionIndex('', false, 2)).toBe(0)
  })
  it('引用任务卡：没 @ 别的 AI 成员才算追加要求；@全体（2 个以上 AI）不算', () => {
    expect(continuesTask('再改一下', members, 'fe')).toBe(true)
    expect(continuesTask('@前端助手 再改一下 @周宁', members, 'fe')).toBe(true)
    expect(continuesTask('@前端 也看下', members, 'fe')).toBe(false)
    expect(continuesTask('@全体 一起看看', members, 'fe')).toBe(false)
    expect(continuesTask('@全体 看看', members.slice(0, 2), 'fe')).toBe(true)
  })
  it('演示模式发消息：@全体 也展开', () => {
    const m = createMessage({ id: 'n', channelId: 'c', authorId: 'me', text: '@全体 开工', members, now: 1 })
    expect(m.mentions).toEqual(['fe', 'fe2'])
  })
  it('候选不含自己，AI 成员在前，可按引擎名过滤', () => {
    expect(filterMentionable(members, '', 'me').map(m => m.id)).toEqual(['fe', 'fe2', 'zn'])
    expect(filterMentionable(members, 'codex', 'me').map(m => m.id)).toEqual(['fe2'])
    expect(filterMentionable(members, '周', 'me').map(m => m.id)).toEqual(['zn'])
  })
})

describe('频道状态更新', () => {
  const channels: Channel[] = [
    { id: 'a', name: 'A', topic: null, scope: 'local', memberIds: [], unread: 2, mentioned: true, createdAt: 0 },
    { id: 'b', name: 'B', topic: null, scope: 'local', memberIds: [], unread: 1, createdAt: 0 },
  ]
  it('标已读和追加消息都返回新对象，不改原值', () => {
    expect(unreadTotal(channels)).toBe(3)
    // 归档的频道不算进侧栏角标
    expect(unreadTotal([channels[0], { ...channels[1], archivedAt: 1 }])).toBe(2)
    const read = markRead(channels, 'a')
    expect(read[0]).toMatchObject({ unread: 0, mentioned: false })
    expect(channels[0].unread).toBe(2)
    expect(markRead(read, 'a')).toBe(read)
    const before = { c: [] as ChannelMessage[] }
    const after = appendMessage(before, text('x', 'me', 1))
    expect(after.c).toHaveLength(1)
    expect(before.c).toHaveLength(0)
  })
  it('新消息记录引用和提到的成员，不把自己算进去', () => {
    const m = createMessage({
      id: 'n',
      channelId: 'c',
      authorId: 'me',
      text: '@前端助手 @林夏 看一下',
      replyToId: 'x',
      members,
      now: 5,
    })
    expect(m).toMatchObject({ kind: 'message', format: 'plain', replyToId: 'x', mentions: ['fe'], at: 5 })
  })
})

describe('频道日期格式', () => {
  const now = new Date(2026, 9, 8, 15, 0).getTime()
  it('今天 / 昨天 / 具体日期，跨年带年份', () => {
    expect(formatDay(new Date(2026, 9, 8, 9).getTime(), now)).toBe('今天')
    expect(formatDay(new Date(2026, 9, 7, 23).getTime(), now)).toBe('昨天')
    expect(formatDay(new Date(2026, 9, 5).getTime(), now)).toBe('10月5日 星期一')
    expect(formatDay(new Date(2025, 11, 31).getTime(), now)).toBe('2025年12月31日 星期三')
    setCurrentLocale('en-US')
    expect(formatDay(new Date(2026, 9, 8, 9).getTime(), now)).toBe('Today')
    expect(formatDay(new Date(2026, 9, 5).getTime(), now)).toBe('Mon, Oct 5')
  })
  it('时间：中文 24 小时制，英文 12 小时制', () => {
    const at = new Date(2026, 9, 8, 9, 5).getTime()
    expect(formatClock(at)).toBe('09:05')
    setCurrentLocale('en-US')
    expect(formatClock(at)).toMatch(/^9:05\sAM$/)
  })
})

// docs/ui/channels-side-panels.md §4.5
describe('频道里成员的活', () => {
  const fe = agentOf(members[1])
  const fe2 = agentOf(members[2])

  it('有 load 按频道算：等确认 > 在做 > 排队 > 空闲；离线看成员', () => {
    const load = {
      fe: { running: true, waiting: true, queued: 2 },
      fe2: { running: false, waiting: false, queued: 1 },
    }
    expect(memberLoad({ load }, fe)).toEqual({ state: 'waiting', queued: 2 })
    expect(memberLoad({ load: { fe: { running: true, waiting: false, queued: 0 } } }, fe)).toEqual({
      state: 'running',
      queued: 0,
    })
    expect(memberLoad({ load }, fe2)).toEqual({ state: 'queued', queued: 1 })
    // 别的频道在忙，这个频道里是空闲
    expect(memberLoad({ load: {} }, { ...fe, status: 'running', queued: 3 })).toEqual({ state: 'idle', queued: 0 })
    expect(memberLoad({ load }, { ...fe, status: 'offline' })).toEqual({ state: 'offline', queued: 2 })
  })

  it('没有 load（团队频道）按成员的全局状态', () => {
    expect(memberLoad({}, { ...fe, status: 'running', queued: 2 })).toEqual({ state: 'running', queued: 2 })
    expect(memberLoad({}, { ...fe, queued: 1 })).toEqual({ state: 'queued', queued: 1 })
    expect(memberLoad({}, fe)).toEqual({ state: 'idle', queued: 0 })
  })

  it('频道合计：只算 AI 成员，排队为 0 也对', () => {
    expect(channelLoad({ load: { fe: { running: true, waiting: false, queued: 3 } } }, members)).toEqual({
      running: 1,
      queued: 3,
    })
    expect(channelLoad({ load: {} }, members)).toEqual({ running: 0, queued: 0 })
    expect(
      channelLoad({}, [
        { ...fe, status: 'running' },
        { ...fe2, queued: 2 },
      ]),
    ).toEqual({ running: 1, queued: 2 })
  })

  it('目录冲突：0 组、1 组、2 组；没有可编辑成员时 editId 是 null', () => {
    const cfg = (projectId: string) => ({
      id: '',
      name: '',
      engine: 'claude' as const,
      machineId: 'local',
      projectId,
      copyId: null,
      settings: {},
      instructions: '',
      mode: 'per-task' as const,
      sharedSessionId: null,
      createdAt: 0,
    })
    const dir = (a: { project?: string | null }) => a.project ?? '?'
    expect(dirConflicts([fe, fe2], dir)).toEqual([])
    const a = { ...fe, id: 'a', name: 'A', project: 'web', config: cfg('p1') }
    const b = { ...fe, id: 'b', name: 'B', project: 'web', config: cfg('p1') }
    const c = { ...fe, id: 'c', name: 'C', project: 'api', config: cfg('p2') }
    expect(dirConflicts([a, b, c], dir)).toEqual([{ names: ['A', 'B'], dir: 'web', editId: 'b' }])
    // 演示 / 团队成员没有 config：按 sharesDirWith，不能编辑
    const x = { ...fe, id: 'x', name: 'X', project: 'docs', sharesDirWith: ['Y'] }
    const y = { ...fe, id: 'y', name: 'Y', project: 'docs', sharesDirWith: ['X'] }
    expect(dirConflicts([a, x, b, y, c], dir)).toEqual([
      { names: ['A', 'B'], dir: 'web', editId: 'b' },
      { names: ['X', 'Y'], dir: 'docs', editId: null },
    ])
  })
})
