// 侧栏项目行的「新建会话」（issue #5）：paneActions.open(null, { project }) 在指定项目下开新会话标签
import { beforeEach, describe, expect, it, vi } from 'vitest'

const engine = vi.hoisted(() => ({
  state: {
    currentProjectId: 'p1' as string | null,
    projects: [
      { id: 'p1', name: '甲', path: 'D:/a' },
      { id: 'p2', name: '乙', path: 'D:/b' },
    ],
    snapshots: {} as Record<string, unknown>,
    sessions: [] as unknown[],
  },
}))

vi.hoisted(() => {
  const map = new Map<string, string>()
  const storage = {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, String(v)),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
  }
  Object.assign(globalThis, {
    localStorage: storage,
    window: { addEventListener() {}, removeEventListener() {}, setTimeout, clearTimeout, localStorage: storage },
  })
})

vi.mock('@/features/engine/store', () => ({
  getEngineState: () => engine.state,
  setCurrentProject: (id: string) => {
    engine.state.currentProjectId = id
  },
}))
vi.mock('@/features/machines/store', () => ({ getMachines: () => ({ currentId: 'local' }) }))
vi.mock('@/features/layout/page', () => ({ showWorkbench: () => {} }))

const { paneActions, getPaneState } = await import('./store')
const { focusedTab, isNewTab, leaves } = await import('./tree')
const { draftWorkspace } = await import('@/features/machines/drafts')
const { appendComposerDraft } = await import('@/features/engine/drafts')

const focused = (): string => focusedTab(getPaneState().layout)!
const tabCount = (): number => leaves(getPaneState().layout.root).flatMap(l => l.tabs).length

describe('在指定项目下新建会话', () => {
  beforeEach(() => {
    paneActions.prune(() => false)
    engine.state.currentProjectId = 'p1'
  })

  it('开一个新会话标签，绑定到这个项目，当前项目也换过去', () => {
    paneActions.open(null, { project: 'p2' })
    const tab = focused()
    expect(isNewTab(tab)).toBe(true)
    expect(draftWorkspace(tab)).toMatchObject({ projectId: 'p2', name: '乙', path: 'D:/b' })
    expect(engine.state.currentProjectId).toBe('p2')
  })

  it('当前就是还没写东西的新会话：不多开，直接换到这个项目', () => {
    paneActions.open(null, { project: 'p1' })
    const tab = focused()
    paneActions.open(null, { project: 'p2' })
    expect(focused()).toBe(tab)
    expect(draftWorkspace(tab)?.projectId).toBe('p2')
    expect(engine.state.currentProjectId).toBe('p2')
  })

  it('当前的新会话已经写了草稿：另开一个，原来的留在原项目', () => {
    paneActions.open(null, { project: 'p1' })
    const tab = focused()
    appendComposerDraft(tab, '写了一半的话')
    paneActions.open(null, { project: 'p2' })
    const next = focused()
    expect(next).not.toBe(tab)
    expect(draftWorkspace(tab)?.projectId).toBe('p1')
    expect(draftWorkspace(next)?.projectId).toBe('p2')
  })

  it('不指定项目时照旧：当前已经是新会话就不再多开，也不换项目', () => {
    paneActions.open(null, { project: 'p2' })
    const tab = focused()
    engine.state.currentProjectId = 'p1'
    paneActions.open(null)
    expect(focused()).toBe(tab)
    expect(draftWorkspace(tab)?.projectId).toBe('p2')
    expect(engine.state.currentProjectId).toBe('p1')
  })
})

describe('不用项目的对话', () => {
  beforeEach(() => {
    paneActions.prune(() => false)
    engine.state.currentProjectId = 'p1'
    engine.state.sessions = []
  })

  it.each(['chat', 'ssh-1a2b~chat'])('还没写东西的项目新标签换成对话（%s）：草稿记成对话、没有目录', chat => {
    paneActions.open(null, { project: 'p1' })
    const tab = focused()
    paneActions.open(null, { project: chat })
    expect(focused()).toBe(tab)
    expect(draftWorkspace(tab)).toMatchObject({ projectId: chat, name: '', path: '' })
    expect(engine.state.currentProjectId).toBe(chat)
  })

  it('从对话会话里开新标签：新标签也是对话，不沿用那个对话的文件夹', () => {
    engine.state.sessions = [{ record: { id: 's-chat', projectId: 'chat', cwd: 'D:/chats/s-chat' } }]
    paneActions.open('s-chat')
    paneActions.open(null)
    const tab = focused()
    expect(isNewTab(tab)).toBe(true)
    expect(draftWorkspace(tab)).toMatchObject({ projectId: 'chat', path: '' })
    expect(draftWorkspace(tab)?.sessionId).toBeUndefined()
  })
})

// 项目「+」回到还没发出的新会话（docs/ui/project-new-reuse.md）
describe('项目「+」回到这个项目还没发出的新会话', () => {
  beforeEach(() => {
    paneActions.prune(() => false)
    engine.state.currentProjectId = 'p1'
    engine.state.sessions = []
  })

  it('切到别的对话后再点：回到原来那个，不多开标签，草稿还在', () => {
    paneActions.open(null, { project: 'p1' })
    const draft = focused()
    appendComposerDraft(draft, '没发出去的话')
    paneActions.open('s-other')
    expect(focused()).toBe('s-other')
    const count = tabCount()
    paneActions.open(null, { project: 'p1' })
    expect(focused()).toBe(draft)
    expect(tabCount()).toBe(count)
  })

  it('空的新会话也算：不再多开一个', () => {
    paneActions.open(null, { project: 'p2' })
    const blank = focused()
    paneActions.open('s-other')
    paneActions.open(null, { project: 'p2' })
    expect(focused()).toBe(blank)
    expect(engine.state.currentProjectId).toBe('p2')
  })

  it('别的项目的新会话不算：照旧开一个这个项目的', () => {
    paneActions.open(null, { project: 'p1' })
    const p1 = focused()
    appendComposerDraft(p1, '甲项目的草稿')
    paneActions.open('s-other')
    paneActions.open(null, { project: 'p2' })
    const next = focused()
    expect(next).not.toBe(p1)
    expect(draftWorkspace(next)?.projectId).toBe('p2')
    expect(draftWorkspace(p1)?.projectId).toBe('p1')
  })

  it('当前是别的项目写了字的新会话：切到这个项目已有的那个，不另开', () => {
    paneActions.open(null, { project: 'p1' })
    const p1 = focused()
    appendComposerDraft(p1, '甲')
    paneActions.open(null, { project: 'p2' })
    const p2 = focused()
    appendComposerDraft(p2, '乙')
    paneActions.open(null, { project: 'p1' })
    expect(focused()).toBe(p1)
    paneActions.open(null, { project: 'p2' })
    expect(focused()).toBe(p2)
  })

  it('不指定项目（标签栏的「+」）照旧：当前不是新会话就另开一个', () => {
    paneActions.open(null, { project: 'p1' })
    const draft = focused()
    paneActions.open('s-other')
    paneActions.open(null)
    expect(focused()).not.toBe(draft)
    expect(isNewTab(focused())).toBe(true)
  })
})
