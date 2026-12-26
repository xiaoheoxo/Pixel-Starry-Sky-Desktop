import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { I18nProvider } from '@/i18n/I18nProvider'
import { SYSTEM_AUTHOR } from '../../../../shared/types/channels'
import { ThemeProvider } from '@/features/appearance/ThemeProvider'

vi.hoisted(() => {
  if (typeof globalThis.window === 'undefined') {
    ;(globalThis as unknown as { window: Record<string, unknown> }).window = {
      addEventListener: () => {},
      removeEventListener: () => {},
      matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
    }
  }
})
vi.mock('./store', () => ({
  channelActions: {},
  useChannels: (select: (state: object) => unknown) =>
    select({ channels: [], teams: [], messages: {}, imagePending: [] }),
  channelsLive: false,
  selfIdIn: () => null,
}))
vi.mock('@/features/engine', () => ({ useEngineState: () => undefined }))
vi.mock('@/features/engine/catalog', () => ({ useEngineCatalog: () => undefined }))
vi.mock('@/features/account/platform', () => ({ usePlatformCatalog: () => ({ email: null, groups: [] }) }))
vi.mock('@/features/account/providers', () => ({ useProviders: () => ({ providers: [] }) }))

import type { Channel, ChannelMember, ChannelMessage, ChannelTask, ChannelTextMessage } from '@/data/types'
import type { FlowStep, FlowUsage } from '../../../../shared/types/channels'
import { ChannelFlowCard } from './ChannelFlowCard'
import { StepText } from './StepReferences'
import { FlowReceipt } from './FlowReceipt'
import { ChannelTimeline } from './ChannelTimeline'

const opus: ChannelMember = {
  id: 'a-opus',
  kind: 'agent',
  name: 'Opus 5.5',
  engine: 'claude',
  model: 'claude-opus-5-5',
  project: 'app',
  status: 'idle',
  machineId: 'local',
  machine: '',
}

const haiku: ChannelMember = {
  id: 'a-haiku',
  kind: 'agent',
  name: 'Haiku 5.5',
  engine: 'claude',
  model: 'claude-haiku-5-5',
  project: 'app',
  status: 'idle',
  machineId: 'local',
  machine: '',
}

const members = new Map<string, ChannelMember>([
  ['a-opus', opus],
  ['a-haiku', haiku],
])

const u = (input: number, cacheRead: number, output: number, costUsd: number): FlowUsage => ({
  input,
  cacheRead,
  cacheWrite: 0,
  output,
  costUsd,
  costKnown: 1,
  records: 1,
  turns: 1,
  unrecorded: 0,
  why: {},
})

describe('ChannelTimeline', () => {
  const people: ChannelMember[] = [
    { kind: 'human', id: 'u:me', name: '我', you: true },
    { kind: 'human', id: 'u:other', name: '同事' },
    { ...opus, status: 'running', mine: true },
  ]
  const source: ChannelTextMessage = {
    kind: 'message',
    id: 'request',
    channelId: 'c',
    at: 1000,
    authorId: 'u:me',
    text: '排查卡单',
    format: 'plain',
  }
  const task: ChannelTask = {
    kind: 'task',
    id: 'task',
    channelId: 'c',
    at: 1001,
    authorId: source.authorId,
    sourceMessageId: source.id,
    assigneeId: opus.id,
    status: 'queued',
    title: source.text,
  }
  const render = (channel: Pick<Channel, 'scope' | 'load' | 'lead'>, ...messages: ChannelMessage[]) =>
    renderToStaticMarkup(
      <I18nProvider>
        <ThemeProvider>
          <ChannelTimeline
            channel={{
              ...channel,
              id: source.channelId,
              name: '测试',
              topic: null,
              createdAt: 0,
              unread: 0,
              memberIds: people.map(m => m.id),
            }}
            membersById={new Map(people.map(m => [m.id, m]))}
            channelMembers={people}
            messages={[source, ...messages]}
            newFrom={null}
            onDetails={() => {}}
            taskActions={{ selfId: source.authorId, onOpenSession: () => {} }}
          />
        </ThemeProvider>
      </I18nProvider>,
    )

  it('频道消息里直接显示并行画布，完成回执独立出现在流程后面', () => {
    const plan: ChannelTextMessage = {
      ...source,
      id: 'plan',
      text: '状态文案',
      flow: {
        title: '状态文案',
        planner: { memberId: opus.id, request: source.text, taskId: null },
        status: 'done',
        maxRejects: 2,
        steps: ['等待和执行', '完成和失败'].map((title, i) => ({
          id: 'step' + i,
          title,
          memberId: opus.id,
          taskId: null,
          status: 'delivered',
          kind: 'work',
          deps: [],
          rejects: 0,
          usage: u(100, 0, 100, 0),
        })),
      },
    }
    const html = render(
      { scope: 'local', lead: opus.id },
      plan,
      {
        ...source,
        id: 'receipt',
        authorId: SYSTEM_AUTHOR,
        replyToId: plan.id,
        flowReceipt: true,
        text: '流程已完成，1 位成员共交付 2 步。',
      },
      { ...source, id: 'next', authorId: SYSTEM_AUTHOR, text: '还有一项任务需要处理' },
    )
    expect(html).toContain('flow-wires')
    expect(html).toContain('data-node="step0"')
    expect(html).toContain('data-node="step1"')
    expect(html).toContain('400 token')
    expect(html).toContain('查看详情')
    expect(html).toContain('aria-haspopup="dialog"')
    expect(html).toMatch(/<\/article>.*流程回执.*流程已完成.*>提醒<.*还有一项任务需要处理/s)
  })

  it('汇总等待原编号的审查和验证，先交付哪一支都只保留另一项引用', () => {
    const step = (id: string, deps: string[], status: FlowStep['status']): FlowStep => ({
      id,
      deps,
      status,
      title: id,
      memberId: opus.id,
      taskId: null,
      rejects: 0,
      kind: 'work',
    })
    const card = (review: FlowStep['status'], check: FlowStep['status']) =>
      renderToStaticMarkup(
        <I18nProvider>
          <ThemeProvider>
            <ChannelFlowCard
              panel
              message={{
                ...source,
                id: 'plan',
                flow: {
                  title: '流程',
                  status: 'running',
                  maxRejects: 2,
                  steps: [
                    step('dev', [], 'delivered'),
                    { ...step('review', ['dev'], review), kind: 'review', target: 'dev' },
                    step('check', ['dev'], check),
                    {
                      ...step(
                        'merge',
                        ['check', 'review'],
                        review === 'delivered' && check === 'delivered' ? 'running' : 'pending',
                      ),
                      kind: 'summary',
                    },
                  ],
                },
              }}
              membersById={members}
              channelMembers={people}
            />
          </ThemeProvider>
        </I18nProvider>,
      )
    const refs = (html: string) => Array.from(html.matchAll(/data-step-ref="([^"]+)"/g), m => m[1])
    const both = card('running', 'running')
    expect(refs(both)).toEqual(['review', 'check'])
    expect(both).toContain('第 2 步 · review')
    expect(refs(card('delivered', 'gated'))).toEqual(['check'])
    expect(refs(card('running', 'delivered'))).toEqual(['review'])
    const ready = card('delivered', 'delivered')
    expect(refs(ready)).toEqual([])
    expect(ready).not.toContain('交付后开始')
  })

  it('分派目标只链接直接上游，保留示例、行内代码和无关步骤', () => {
    const html = renderToStaticMarkup(
      <StepText
        text={'等②③结束，参考第 2、3 步，保留①和第 4 步、0、1、99、100 与 `第 2 步`。\n```txt\n第 3 步\n```'}
        deps={[2, 3].map(n => ({ id: 's' + n, number: n, title: '任务' + n, memberName: 'Team' + n }))}
        onOpen={() => {}}
      />,
    )
    expect(html.match(/data-step-ref="s[23]"/g)).toHaveLength(4)
    expect(html).toContain('保留①和第 4 步、0、1、99、100 与 `第 2 步`。')
    expect(html).toContain('```txt\n第 3 步\n```')
  })

  it('首条派活已占用成员但仍在排队时，只显示任务卡，开始后只显示一次进行中', () => {
    const channel = { scope: 'local', load: { [opus.id]: { running: true, waiting: false, queued: 0 } } } as const
    const queued = render(channel, task)
    expect(queued).toContain('data-task-chip="queued"')
    expect(queued).not.toContain('进行中')
    const running = render(channel, { ...task, status: 'running' })
    expect(running.match(/进行中/g)).toHaveLength(1)
    expect(running).toContain('正在努力思考')
    expect(running).not.toContain('正在协调分工')
    expect(render(channel, { ...task, status: 'running', disconnected: true })).not.toContain('正在努力思考')
  })

  it('前一项任务尚未加载时，后面的排队卡不遮掉成员的进行中提示', () => {
    const html = render(
      { scope: 'local', lead: opus.id, load: { [opus.id]: { running: true, waiting: false, queued: 1 } } },
      { ...task, ahead: 1 },
    )
    expect(html).toContain('data-task-chip="queued"')
    expect(html).toContain('进行中')
    expect(html).toContain('正在协调分工')
  })

  it('团队频道只把本人发言放右边，同一项派活只显示一次成员进度，不把过程贴进时间线', () => {
    const html = render(
      { scope: 'team' },
      {
        ...task,
        status: 'running',
        activity: {
          say: { at: 1003, text: '内部过程' },
          steps: [{ id: 'cmd', at: 1002, kind: 'command', command: 'pnpm test', description: null, running: true }],
        },
      },
      { ...source, id: 'other', authorId: 'u:other', at: 1004, text: '已复现' },
      { ...source, id: 'ai', authorId: opus.id, at: 1005, text: '已定位' },
    )
    expect(html.match(/data-mine="true"/g)).toHaveLength(1)
    expect(html).toMatch(/<div(?=[^>]*data-mine="true")(?=[^>]*data-channel-message="request")/)
    expect(html.match(/data-task-chip="running"/g)).toHaveLength(1)
    expect(html.indexOf('data-task-chip')).toBeGreaterThan(html.indexOf('已定位'))
    expect(html).toContain('正在验证')
    expect(html).not.toMatch(/内部过程|pnpm test|data-task-activity|正在处理频道里的任务|正在努力思考/)
  })
})

describe('FlowReceipt 一句话版', () => {
  it('只露一句话 + 要你定按钮；详情折叠起来，不直接展开要点和没验证', () => {
    const flow: ChannelTextMessage = {
      kind: 'message',
      id: 'f1',
      channelId: 'c1',
      at: 1000,
      authorId: 'you',
      format: 'plain',
      text: '做闭环向导',
      flow: {
        title: '闭环向导',
        status: 'done',
        maxRejects: 3,
        steps: [
          {
            id: 's1',
            title: '报告与闭环链路',
            memberId: 'a-opus',
            deps: [],
            kind: 'work',
            role: 'research',
            taskId: 't1',
            status: 'delivered',
            rejects: 0,
            usage: u(1_600_000, 300_000, 100_000, 0.000081),
            result: {
              headline: '调研完了：向导做成报告里的子界面，服务端加一个无状态服务。',
              summary: '调研完成。',
              points: [
                '按钮加在 `AE2LtCraftConfirmScreen` 右侧底部那一行',
                '不新开 Menu，做成客户端子 Screen',
                '服务端直接调用现成服务',
                '第四条应该折掉不超 3 条',
              ],
              open: ['向导上传暂时不接撤回（uploadUndo）', '无线终端下 `getGrid()` 能不能拿到值'],
              decide: ['上传成功后自动重算报告吗？｜要（建议）｜不要'],
              files: ['a.java', 'b.java'],
            },
          },
        ],
      },
    }
    const task: ChannelTask = {
      kind: 'task',
      id: 't1',
      channelId: 'c1',
      at: 1000,
      authorId: 'you',
      assigneeId: 'a-opus',
      title: '报告与闭环链路',
      status: 'done',
      startedAt: 1000,
      endedAt: 1000 + 282_000,
      sessionId: 'sess-1',
      flow: { messageId: 'f1', stepId: 's1' },
    }
    const msg: ChannelTextMessage = {
      kind: 'message',
      id: 'r1',
      channelId: 'c1',
      at: 2000,
      authorId: 'a-opus',
      format: 'markdown',
      text: '完整原话内容',
      taskId: 't1',
    }
    const html = renderToStaticMarkup(
      <I18nProvider>
        <FlowReceipt message={msg} task={task} flow={flow} membersById={members} highlight={false} />
      </I18nProvider>,
    )
    expect(html).toContain('✓ 第 1 步')
    expect(html).toContain('调研完了：向导做成报告里的子界面，服务端加一个无状态服务。')
    expect(html).toContain('详情 ▸')
    expect(html).toContain('要你定：')
    expect(html).toContain('上传成功后自动重算报告吗？')
    expect(html).toContain('要（建议）')
    expect(html).toContain('不要')
    // 折叠进详情的内容默认不渲染在气泡外面
    expect(html).not.toContain('AE2LtCraftConfirmScreen')
    expect(html).not.toContain('没验证')
    expect(html).not.toContain('4 分 42 秒')
  })

  it('审核通过与打回显示「✓/✕ 审核第 N 步」', () => {
    const flow: ChannelTextMessage = {
      kind: 'message',
      id: 'f2',
      channelId: 'c1',
      at: 1000,
      authorId: 'you',
      format: 'plain',
      text: '一键服务',
      flow: {
        title: '一键服务',
        status: 'done',
        maxRejects: 3,
        steps: [
          {
            id: 's1',
            title: '调研',
            memberId: 'a-opus',
            deps: [],
            kind: 'work',
            taskId: null,
            status: 'delivered',
            rejects: 0,
          },
          {
            id: 's2',
            title: 'UI',
            memberId: 'a-opus',
            deps: ['s1'],
            kind: 'work',
            taskId: null,
            status: 'delivered',
            rejects: 0,
          },
          {
            id: 's3',
            title: '一键服务流程',
            memberId: 'a-haiku',
            deps: ['s1'],
            kind: 'work',
            taskId: 't3',
            status: 'delivered',
            rejects: 0,
          },
          {
            id: 'r3',
            title: '审核：一键服务流程',
            memberId: 'a-opus',
            deps: ['s3'],
            kind: 'review',
            target: 's3',
            taskId: 'tr3',
            status: 'delivered',
            rejects: 0,
            usage: u(1_000_000, 200_000, 100_000, 0.0001),
            result: { summary: '通过，上次提的问题都改了。', files: [], verdict: 'pass' },
          },
        ],
      },
    }
    const task: ChannelTask = {
      kind: 'task',
      id: 'tr3',
      channelId: 'c1',
      at: 1000,
      authorId: 'you',
      assigneeId: 'a-opus',
      title: '审核：一键服务流程',
      status: 'done',
      flow: { messageId: 'f2', stepId: 'r3' },
    }
    const msg: ChannelTextMessage = {
      kind: 'message',
      id: 'rr3',
      channelId: 'c1',
      at: 2000,
      authorId: 'a-opus',
      format: 'plain',
      text: '通过',
      taskId: 'tr3',
    }
    const html = renderToStaticMarkup(
      <I18nProvider>
        <FlowReceipt message={msg} task={task} flow={flow} membersById={members} highlight={false} />
      </I18nProvider>,
    )
    expect(html).toContain('✓ 审核第 3 步')
    expect(html).toContain('通过，上次提的问题都改了。')
  })
})

describe('流程画布用量', () => {
  it('整张流程卡按角色汇总，执行和折叠的审查各计一次，节点只标行用量', () => {
    const flow = {
      title: '闭环向导',
      status: 'done' as const,
      template: 'std' as const,
      maxRejects: 3,
      steps: [
        {
          id: 's1',
          title: '报告与闭环链路',
          memberId: 'a-opus',
          deps: [],
          kind: 'work' as const,
          role: 'research' as const,
          taskId: null,
          status: 'delivered' as const,
          rejects: 0,
          usage: u(1_600_000, 300_000, 100_000, 0.000081),
          result: { summary: '调研完成', files: [] },
        },
        {
          id: 's3',
          title: '一键服务流程',
          memberId: 'a-haiku',
          deps: ['s1'],
          kind: 'work' as const,
          role: 'change' as const,
          taskId: null,
          status: 'delivered' as const,
          rejects: 0,
          usage: u(5_000_000, 1_000_000, 400_000, 0.0002),
          result: {
            summary: '做好了',
            files: ['a.ts'],
            open: ['1 条', '2 条', '3 条', '4 条'],
          },
        },
        {
          id: 'r3',
          title: '审查：一键服务流程',
          memberId: 'a-opus',
          deps: ['s3'],
          kind: 'review' as const,
          target: 's3',
          taskId: null,
          status: 'delivered' as const,
          rejects: 0,
          usage: { ...u(1_000_000, 100_000, 100_000, 0.0001), cacheWrite: 100_000 },
          result: { summary: '复审通过', files: [], verdict: 'pass' as const },
        },
      ],
    }
    const html = renderToStaticMarkup(
      <I18nProvider>
        <ChannelFlowCard
          message={{
            kind: 'message',
            id: 'f',
            channelId: 'c',
            at: 1,
            authorId: 'you',
            format: 'plain',
            text: '',
            flow,
          }}
          membersById={members}
          channelMembers={[opus, haiku]}
        />
      </I18nProvider>,
    )
    expect(html).toContain('9.7M token')
    expect(html).toContain('不含拆流程那一轮')
    const ledger = html.split('data-flow-ledger')[1]
    expect(ledger).toContain('>9.7M<')
    expect(ledger).toContain('调研 2M')
    expect(ledger).toContain('修改 6.4M')
    expect(ledger).toContain('审查 1.3M')
    // 步骤卡头不放 token 胶囊，不挤标题
    expect(html).not.toContain('data-flow-card-tokens')
    expect(html).not.toContain('7.7M')
    // 执行 / 审核分项用量
    expect(html).toContain('>2M<')
    expect(html).toContain('>6.4M<')
    expect(html).toContain('>1.3M<')
    // 交付卡：没做完最多 3 条，多的提示「还有 1 条，悬停看全部」；卡片内不显示 0 token，改放悬停提示
    expect(html).toContain('还有 1 条，悬停看全部')
    expect(html).toContain('由软件本地汇总，0 token')
    expect(html).not.toContain('>0 token<')
    expect(html).not.toContain('软件拼报告')
  })
})
