// 新手指导：什么时候出现、平台登录显示哪一步（docs/ui/onboarding-guide.md）
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { EngineInfo } from '@pixelsky/protocol'
import {
  LOGIN_WAIT_MS,
  decideFirstLaunch,
  finishFirstLaunch,
  firstLaunchDone,
  firstLaunchEngine,
  firstLaunchView,
  guideEngines,
  guideFoundProjects,
  loginRemaining,
  recommendedEngine,
  sourceIssue,
} from './firstLaunchLogic'

const base = { demo: false, done: false, engineReady: true, projects: 0, sessions: 0, account: 'signed-out' as const }

describe('decideFirstLaunch', () => {
  it('全新安装：没看过、没项目没会话、没登录才显示', () => {
    expect(decideFirstLaunch(base)).toBe('show')
  })
  it('演示模式、看过的不显示', () => {
    expect(decideFirstLaunch({ ...base, demo: true })).toBe('skip')
    expect(decideFirstLaunch({ ...base, done: true })).toBe('skip')
  })
  it('引擎数据和账号状态都拿到之前先等，不闪一下', () => {
    expect(decideFirstLaunch({ ...base, engineReady: false })).toBe('wait')
    expect(decideFirstLaunch({ ...base, account: 'loading' })).toBe('wait')
  })
  it('用过的（旧版本升级上来）不再打扰：有项目、有会话、已登录或正在登录', () => {
    expect(decideFirstLaunch({ ...base, projects: 1 })).toBe('skip')
    expect(decideFirstLaunch({ ...base, sessions: 3 })).toBe('skip')
    expect(decideFirstLaunch({ ...base, account: 'signed-in' })).toBe('skip')
    expect(decideFirstLaunch({ ...base, account: 'signing-in' })).toBe('skip')
  })
})

describe('firstLaunchView', () => {
  it('按账号状态走；没成功的提示只在这一页点过登录之后出现', () => {
    expect(firstLaunchView('signed-out', null, false)).toBe('welcome')
    expect(firstLaunchView('signing-in', null, true)).toBe('waiting')
    expect(firstLaunchView('signed-in', null, true)).toBe('success')
    expect(firstLaunchView('signed-out', 'timeout', true)).toBe('error')
    // 上一次（比如别处）失败留下的原因，在这页还没点登录时不显示
    expect(firstLaunchView('signed-out', 'network', false)).toBe('welcome')
    // 主动「返回」取消登录：没有原因，回到第一步
    expect(firstLaunchView('signed-out', null, true)).toBe('welcome')
  })
})

const engine = (id: string, status: string) => ({ id, status }) as unknown as EngineInfo

describe('guideEngines', () => {
  it('按 ENGINE_ORDER 排，不列 Dot，没检测到的不列', () => {
    const list = guideEngines([engine('antigravity', 'missing'), engine('dot', 'ready'), engine('claude', 'ready')])
    expect(list.map(e => e.id)).toEqual(['claude', 'antigravity'])
  })
})

describe('guideFoundProjects', () => {
  it('只列还没加、路径没问题的，最多 6 个', () => {
    const c = (path: string, extra: object = {}) => ({
      path,
      name: path,
      sources: ['Claude Code'],
      project: true,
      added: false,
      ...extra,
    })
    const list = guideFoundProjects([
      c('a', { added: true }),
      c('b', { issue: 'missing' as const }),
      ...['c', 'd', 'e', 'f', 'g', 'h', 'i'].map(p => c(p)),
    ])
    expect(list.map(x => x.path)).toEqual(['c', 'd', 'e', 'f', 'g', 'h'])
  })
})

describe('firstLaunchEngine', () => {
  const all = (claude: string, codex: string, pixel: string) => [
    engine('claude', claude),
    engine('codex', codex),
    engine('pixel', pixel),
  ]
  it('检测结果还没回来时先等', () => {
    expect(firstLaunchEngine([], 'claude')).toBeUndefined()
    expect(firstLaunchEngine(all('missing', 'missing', 'ready'), undefined)).toBeUndefined()
  })
  it('默认引擎装了（没登录也算）就不换', () => {
    expect(firstLaunchEngine(all('ready', 'missing', 'ready'), 'claude')).toBeNull()
    expect(firstLaunchEngine(all('unauthenticated', 'missing', 'ready'), 'claude')).toBeNull()
  })
  it('默认引擎没装：先换装了的另一个官方工具，都没装用像素星空', () => {
    expect(firstLaunchEngine(all('missing', 'unauthenticated', 'ready'), 'claude')).toBe('codex')
    expect(firstLaunchEngine(all('missing', 'missing', 'ready'), 'claude')).toBe('pixel')
    expect(firstLaunchEngine(all('unsupported', 'missing', 'ready'), 'claude')).toBe('pixel')
  })
  it('像素星空也起不来时不换', () => {
    expect(firstLaunchEngine(all('missing', 'missing', 'error'), 'claude')).toBeNull()
  })
})

describe('loginRemaining', () => {
  it('从 5:00 倒数，到点后停在 0:00', () => {
    expect(loginRemaining(0, 0)).toEqual({ ms: LOGIN_WAIT_MS, text: '5:00' })
    expect(loginRemaining(0, 8_500)).toMatchObject({ text: '4:52' })
    expect(loginRemaining(0, LOGIN_WAIT_MS + 1000)).toEqual({ ms: 0, text: '0:00' })
  })
})

describe('看过的记录', () => {
  afterEach(() => vi.unstubAllGlobals())
  it('记下后不再显示；存储读不到时按看过算', () => {
    const store = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    })
    expect(firstLaunchDone()).toBe(false)
    finishFirstLaunch()
    expect(firstLaunchDone()).toBe(true)
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked')
      },
    })
    expect(firstLaunchDone()).toBe(true)
  })
})

describe('sourceIssue：所选引擎 + 模型来源现在能不能用', () => {
  const claude = { id: 'claude' as const, status: 'unauthenticated' as const }
  const input = {
    engine: claude,
    source: 'self' as const,
    platformEmail: null,
    protocols: [] as string[],
    engineProtocols: ['anthropic'],
    pixelSelf: false,
  }
  it('引擎自己的登录：登录了能用；没登录的 Claude Code / Codex / Antigravity 能当场登录，oh-my-pi 不能', () => {
    expect(sourceIssue({ ...input, engine: { id: 'claude', status: 'ready' } })).toBeNull()
    expect(sourceIssue(input)).toBe('login')
    expect(sourceIssue({ ...input, engine: { id: 'antigravity', status: 'unauthenticated' } })).toBe('login')
    expect(sourceIssue({ ...input, engine: { id: 'omp', status: 'unauthenticated' } })).toBe('self')
  })
  it('像素星空的自有看命令行配没配 Key，不看引擎状态', () => {
    const pixel = { id: 'pixel' as const, status: 'ready' as const }
    expect(sourceIssue({ ...input, engine: pixel })).toBe('self')
    expect(sourceIssue({ ...input, engine: pixel, pixelSelf: true })).toBeNull()
  })
  it('平台：登录了就算能用，引擎自己没登录不碍事', () => {
    expect(sourceIssue({ ...input, source: 'platform' })).toBe('signin')
    expect(sourceIssue({ ...input, source: 'platform', platformEmail: 'a@b.c' })).toBeNull()
  })
  it('自定义接口：没有接口、有接口但协议对不上、对得上', () => {
    expect(sourceIssue({ ...input, source: 'custom' })).toBe('empty')
    expect(sourceIssue({ ...input, source: 'custom', protocols: ['chat', 'gemini'] })).toBe('protocol')
    expect(sourceIssue({ ...input, source: 'custom', protocols: ['chat', 'anthropic'] })).toBeNull()
  })
  it('引擎没装、起不来：哪种来源都用不了', () => {
    for (const source of ['self', 'platform', 'custom'] as const)
      expect(
        sourceIssue({
          ...input,
          source,
          engine: { id: 'codex', status: 'missing' },
          platformEmail: 'a@b.c',
          protocols: ['responses'],
          engineProtocols: ['responses'],
        }),
      ).toBe('engine')
    expect(sourceIssue({ ...input, engine: undefined })).toBe('engine')
  })
})

describe('recommendedEngine', () => {
  it('按顺序第一个现在就能用的；都用不了时不推荐', () => {
    const list = (...s: EngineInfo['status'][]) =>
      (['claude', 'codex', 'pixel'] as const).map((id, i) => ({ id, status: s[i] }))
    expect(recommendedEngine(list('unauthenticated', 'ready', 'ready'))).toBe('codex')
    expect(recommendedEngine(list('unauthenticated', 'missing', 'ready'))).toBe('pixel')
    expect(recommendedEngine(list('unauthenticated', 'missing', 'error'))).toBeNull()
  })
})
