import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { I18nProvider } from '@/i18n/I18nProvider'

vi.hoisted(() => {
  if (typeof globalThis.window === 'undefined') {
    ;(globalThis as unknown as { window: Record<string, unknown> }).window = {
      addEventListener: () => {},
      removeEventListener: () => {},
      matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
    }
  }
})

const channelsState = {
  sessionChannels: {
    'ch-1-lead': 'AE2LT闭环样板优化',
    'ch-1-worker': 'AE2LT闭环样板优化',
    'ch-2-single': 'UI细节走查',
  } as Record<string, string>,
  sessionTasks: {
    'ch-1-lead': { channelId: 'c1', taskId: 't1', memberId: 'm-lead' },
    'ch-1-worker': { channelId: 'c1', taskId: 't2', memberId: 'm-worker' },
    'ch-2-single': { channelId: 'c2', taskId: 't3', memberId: 'm-lead' },
  } as Record<string, { channelId: string; taskId: string; memberId: string }>,
  sessionBindings: {} as Record<string, { channelId: string; memberId: string }[]>,
  channels: [
    { id: 'c1', name: 'AE2LT闭环样板优化', lead: 'm-lead', scope: 'local', memberIds: ['m-lead', 'm-worker'] },
    { id: 'c2', name: 'UI细节走查', lead: 'm-lead', scope: 'local', memberIds: ['m-lead'] },
  ],
  members: [
    { id: 'm-lead', kind: 'agent', name: '牵头者' },
    { id: 'm-worker', kind: 'agent', name: '后端' },
  ],
}

vi.mock('@/features/channels/store', () => ({
  channelsLive: false,
  channelActions: {},
  useChannels: (selector: (s: typeof channelsState) => unknown) => selector(channelsState),
  useSessionChannel: (id: string) => channelsState.sessionChannels[id] ?? null,
  useSessionBindings: (id: string) => channelsState.sessionBindings[id] ?? [],
}))

vi.mock('@/features/engine', () => ({
  isLive: false,
  removeProject: vi.fn(),
  renameProject: vi.fn(),
  useEngineState: () => null,
}))

vi.mock('@/features/machines/store', () => ({
  machineOf: () => 'local',
  useMachines: () => ({ machines: [], currentId: 'local' }),
  openMachineManager: vi.fn(),
}))

vi.mock('@/features/board/useSessionCards', () => ({
  useSessionCards: () => [],
}))

vi.mock('@/features/appearance/sidebar', () => ({
  setProjectArrangement: vi.fn(),
  setProjectGroups: vi.fn(),
  setProjectPinned: vi.fn(),
  setProjectsCollapsed: vi.fn(),
  useSidebarPrefs: () => ({ collapsed: [], groups: [], order: [], pinned: [] }),
}))

vi.mock('@/features/settings/SettingsProvider', () => ({
  useSettings: () => ({ openSettings: vi.fn() }),
}))

vi.mock('@/features/session/branch/store', () => ({
  branchParent: () => null,
  branchReadOnly: () => false,
  canBranch: () => false,
  mergeLabel: () => 'branch.menu.mergeMain',
  openBranchDialog: vi.fn(),
  openMergeDialog: vi.fn(),
  sessionBusy: () => false,
  sessionRecord: () => null,
}))

vi.mock('./SessionActions', () => ({
  useSessionActions: () => ({ busy: false, request: vi.fn() }),
}))

vi.mock('./useRowStatus', () => ({
  useRowStatus: (_id: string, opts: { running: boolean; unread: boolean }) => ({
    mark: opts.running ? 'running' : opts.unread ? 'unread' : null,
    label: null,
    pr: null,
    prInline: false,
  }),
}))

import { SessionItem } from './SessionItem'
import { ProjectTree } from './ProjectTree'

const html = (node: React.ReactElement): string => renderToStaticMarkup(<I18nProvider>{node}</I18nProvider>)

describe('侧栏方案 A：频道内部对话与自己开的对话视觉区分', () => {
  it('自己开的分支对话带 L 型树线连接符与分支标签，且使用外层状态槽位', () => {
    const out = html(
      <SessionItem
        session={{
          id: 'branch-1',
          title: '尝试同步缓存方案',
          status: 'unread',
          time: '2分钟',
          branch: { depth: 1, tag: 'copy' },
        }}
        selected={false}
        onSelect={() => {}}
      />,
    )
    expect(out).toContain('data-branch-connector')
    expect(out).toContain('data-branch-tag="copy"')
    expect(out).toContain('left-[5px]')
    expect(out).not.toContain('data-channel-role')
  })

  it('频道嵌卡内部会话把状态收进卡片内并标注牵头或成员角色', () => {
    const leadHtml = html(
      <SessionItem
        session={{
          id: 'ch-1-lead',
          title: '牵头处理：闭环样板优化',
          status: 'unread',
          time: '1分钟',
        }}
        selected={false}
        onSelect={() => {}}
        inChannel
      />,
    )
    expect(leadHtml).not.toContain('left-[5px]')
    expect(leadHtml).toContain('padding-left:8px')
    expect(leadHtml).toContain('data-channel-role="lead"')
    expect(leadHtml).toContain('牵头')

    const workerHtml = html(
      <SessionItem
        session={{
          id: 'ch-1-worker',
          title: '核对闭环接入契约',
          status: 'idle',
          time: '刚刚',
        }}
        selected={false}
        onSelect={() => {}}
        inChannel
      />,
    )
    expect(workerHtml).toContain('data-channel-role="member"')
    expect(workerHtml).toContain('后端')
  })

  it('平铺筛选视图下（非 inChannel）频道会话仍保留紫色频道徽章', () => {
    const out = html(
      <SessionItem
        session={{
          id: 'ch-1-worker',
          title: '核对闭环接入契约',
          status: 'running',
          time: '刚刚',
        }}
        selected={false}
        onSelect={() => {}}
      />,
    )
    expect(out).toContain('data-session-channel-tag')
    expect(out).toContain('# AE2LT闭环样板优化')
    expect(out).toContain('text-status-working')
  })

  it('ProjectTree 把多会话与单会话频道都收进紫色频道嵌卡，单会话默认展开', () => {
    const out = html(
      <ProjectTree
        projects={[
          {
            id: 'p1',
            name: 'AE2-Lightning-Tech-Reborn-1.21.1',
            sessions: [
              { id: 'self-1', title: '排查样板编码端发包卡顿', status: 'idle', time: '3分钟' },
              { id: 'ch-1-worker', title: '核对闭环接入契约', status: 'running', time: '刚刚' },
              { id: 'ch-1-lead', title: '牵头处理：闭环样板优化', status: 'unread', time: '1分钟' },
              { id: 'ch-2-single', title: '检查快捷键冲突', status: 'idle', time: '12分钟' },
            ],
          },
        ]}
        selectedSessionId={null}
        onSelectSession={() => {}}
      />,
    )
    // 外层个人对话
    expect(out).toContain('排查样板编码端发包卡顿')
    // 两个频道卡片都存在（含单会话频道）
    expect(out).toContain('data-channel-fold-group="AE2LT闭环样板优化"')
    expect(out).toContain('data-channel-fold-group="UI细节走查"')
    expect(out).toContain('border-l-status-working')
    // 单会话频道默认展开，会话标题直接可见
    expect(out).toContain('检查快捷键冲突')
    // 多会话频道默认收起（未选中时成员隐藏）
    expect(out).not.toContain('核对闭环接入契约')
  })
})
