import { describe, expect, it } from 'vitest'
import { copyableSessionId } from './copyableId'

const LOCAL = '3f2b1c4d-1111-4a2b-9c3d-2a6f0b7d91e4'
const ENGINE = '01a2751e-6e7d-7db1-b01f-7c20e0000001'

describe('copyableSessionId', () => {
  it('有引擎会话 id 时复制它', () => {
    expect(copyableSessionId({ id: LOCAL, engine: 'claude', engineSessionId: ENGINE }, LOCAL)).toBe(ENGINE)
    expect(copyableSessionId({ id: LOCAL, engine: 'codex', engineSessionId: ENGINE }, LOCAL)).toBe(ENGINE)
  })

  it('Claude 还没有引擎 id：用对话 id（引擎就用它）', () => {
    expect(copyableSessionId({ id: LOCAL, engine: 'claude', engineSessionId: null }, LOCAL)).toBe(LOCAL)
  })

  it('Claude 以外的引擎（Codex、Pixel 等）还没开始：没有可复制的', () => {
    for (const engine of ['codex', 'pixel', 'antigravity', 'dot', 'omp'] as const)
      expect(copyableSessionId({ id: LOCAL, engine, engineSessionId: null }, LOCAL)).toBeNull()
  })

  it('远端会话去掉机器前缀', () => {
    const remote = `ssh-1a2b~${LOCAL}`
    expect(copyableSessionId({ id: remote, engine: 'claude', engineSessionId: null }, remote)).toBe(LOCAL)
    expect(copyableSessionId(null, `wsl-9f~${LOCAL}`)).toBe(LOCAL)
  })

  it('拿不到记录（演示模式）用传进来的 id', () => {
    expect(copyableSessionId(null, LOCAL)).toBe(LOCAL)
  })
})
