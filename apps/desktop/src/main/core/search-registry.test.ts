import { describe, expect, it, vi } from 'vitest'
import { SearchRegistry } from './search-registry'

const cancelled = () => 'cancelled'
/** 一直等到被中止的查询 */
const hanging = (signal: AbortSignal) =>
  new Promise<string>((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))))

describe('SearchRegistry', () => {
  it('内容搜索同号分窗转发，切机后在原连接中止，不等待旧辅助进程响应', async () => {
    const registry = new SearchRegistry()
    const peer = {
      call: vi
        .fn()
        .mockReturnValueOnce(new Promise(() => {}))
        .mockResolvedValue({ matches: [], truncated: false }),
    }
    const args = [{ projectId: 'p' }, 'term', 5]
    const a = registry.forwardGrep('a:5', args, peer)
    const b = registry.forwardGrep('b:5', args, peer)
    registry.cancel('a:5', 5)
    expect(await a).toMatchObject({ cancelled: true, matches: [] })
    expect(await b).toEqual({ matches: [], truncated: false })
    expect(peer.call.mock.calls).toEqual([
      ['files:grep', [{ projectId: 'p' }, 'term', 1]],
      ['files:grep', [{ projectId: 'p' }, 'term', 2]],
      ['files:cancelGrep', [1]],
    ])
  })
  it('切机后取消和关窗只通知原连接，窗口同号不串，迟到的结果不再采用', async () => {
    const registry = new SearchRegistry()
    const ssh = { call: vi.fn().mockResolvedValue({ results: ['late'] }) }
    const wsl = { call: vi.fn().mockResolvedValue({ results: ['ok'] }) }
    const query = { requestId: 42, projectId: null, text: 'x', scope: 'all' } as const
    const a = registry.forward('a', query, ssh)
    const b = registry.forward('b', query, ssh)
    const c = registry.forward('c', query, wsl)
    registry.cancel('a', 41)
    expect(ssh.call).toHaveBeenCalledTimes(2)
    registry.cancel('a', 42)
    registry.release('b')
    expect(ssh.call.mock.calls).toEqual([
      ['engine:search', [{ ...query, requestId: 1 }]],
      ['engine:search', [{ ...query, requestId: 2 }]],
      ['engine:cancelSearch', [1]],
      ['engine:cancelSearch', [2]],
    ])
    for (const result of await Promise.all([a, b]))
      expect(result).toMatchObject({ requestId: 42, cancelled: true, results: [] })
    expect(await c).toMatchObject({ requestId: 42, results: ['ok'] })
    registry.cancel('c', 42)
    expect(wsl.call).toHaveBeenCalledTimes(1)
  })
  it('同一窗口切到另一台机器时中止旧查询，旧请求的取消不影响新查询', async () => {
    const registry = new SearchRegistry()
    const ssh = { call: vi.fn().mockResolvedValue({}) }
    const wsl = { call: vi.fn().mockResolvedValue({ results: [] }) }
    const query = { requestId: 1, projectId: null, text: 'x', scope: 'all' } as const
    const old = registry.forward('a', query, ssh)
    const current = registry.forward('a', { ...query, requestId: 2 }, wsl)
    registry.cancel('a', 1)
    expect(ssh.call).toHaveBeenLastCalledWith('engine:cancelSearch', [1])
    expect(await old).toMatchObject({ cancelled: true })
    expect(await current).toEqual({ requestId: 2, results: [] })
    expect(wsl.call).toHaveBeenCalledTimes(1)
  })
  it('aborts the older query of the same owner', async () => {
    const registry = new SearchRegistry()
    const first = registry.begin('w1', 1, hanging, cancelled)
    const second = registry.begin('w1', 2, async () => 'done', cancelled)
    expect(await first).toBe('cancelled')
    expect(await second).toBe('done')
  })

  it('returns cancelled for a request that arrives after a newer one', async () => {
    const registry = new SearchRegistry()
    const newer = registry.begin('w1', 5, hanging, cancelled)
    let ran = false
    expect(
      await registry.begin(
        'w1',
        4,
        async () => {
          ran = true
          return 'old'
        },
        cancelled,
      ),
    ).toBe('cancelled')
    expect(ran).toBe(false)
    registry.release('w1')
    expect(await newer).toBe('cancelled')
  })

  it('keeps owners apart and cancels by request id only', async () => {
    const registry = new SearchRegistry()
    const a = registry.begin('w1', 1, hanging, cancelled)
    const b = registry.begin('w2', 1, async () => 'b', cancelled)
    expect(await b).toBe('b')
    registry.cancel('w1', 2)
    registry.cancel('w2', 1)
    registry.cancel('w1', 1)
    expect(await a).toBe('cancelled')
  })

  it('passes real failures through', async () => {
    const registry = new SearchRegistry()
    await expect(
      registry.begin(
        'w1',
        1,
        async () => {
          throw new Error('broken')
        },
        cancelled,
      ),
    ).rejects.toThrow('broken')
    // 失败后桶已清空，同一个请求号可以再来
    expect(await registry.begin('w1', 1, async () => 'again', cancelled)).toBe('again')
  })
})
