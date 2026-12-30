import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { expect, it, vi } from 'vitest'
import { CodexAdapter, EngineHost } from '../src'
import { loadCodexRuns, loadCodexRunsAsync } from '../src/codex/runs'
import { Store } from '../src/store'
import { makeTmp, removeTmp } from './helpers/tmp'

it('跨块读取追踪事件，略过超长工具输出和坏行，保留末行', async () => {
  const root = makeTmp('history-blocks')
  try {
    const thread = '01a14092-744d-7183-a67e-8a03c58f3579'
    const date = new Date(parseInt(thread.replace(/-/g, '').slice(0, 12), 16))
    const dir = join(
      root,
      'sessions',
      String(date.getFullYear()),
      String(date.getMonth() + 1).padStart(2, '0'),
      String(date.getDate()).padStart(2, '0'),
    )
    mkdirSync(dir, { recursive: true })
    const event = (kind: string, at: number) =>
      JSON.stringify({
        type: 'event_msg',
        payload: {
          type: 'item_completed',
          started_at_ms: at,
          item: { type: 'SubAgentActivity', kind, agent_thread_id: 'child', id: 'call', agent_path: '/root/追踪' },
        },
      })
    const first = event('started', 100)
    const prefix = ' '.repeat((1 << 20) - first.indexOf('SubAgentActivity') - 3) + '\n'
    writeFileSync(
      join(dir, 'rollout-' + thread + '.jsonl'),
      prefix + first + '\n' + 'x'.repeat(3 << 20) + '\n{SubAgentActivity\n' + event('completed', 600),
    )
    // 先走异步冷读，避免命中同步恢复已经建好的索引。
    let done = false
    const reading = loadCodexRunsAsync(root, thread).then(runs => {
      done = true
      return runs
    })
    await nextTurn()
    expect(done).toBe(false)
    const runs = await reading
    expect(runs.agents).toMatchObject([{ id: 'child', label: '追踪', durationMs: 500, state: 'completed' }])
    expect(loadCodexRuns(root, thread)).toEqual(runs)
  } finally {
    removeTmp(root)
  }
})

it('追踪读取失败且条目有追加时，打开会话保留新条目、不再同步扫描 rollout', async () => {
  const root = makeTmp('history-prepare')
  const dataDir = join(root, 'data')
  let host = new EngineHost({ dataDir, adapters: {}, emit: () => {} })
  try {
    const { id } = host.createSession({ projectId: host.addProject(root).id, engine: 'codex' })
    await host.shutdown()
    const codex = new CodexAdapter()
    const sync = vi.spyOn(codex, 'loadRuns')
    const read = vi.spyOn(codex, 'loadRunsAsync').mockImplementation(async () => {
      await nextTurn()
      new Store(dataDir).appendItem(id, { kind: 'assistant', id: 'late', text: 'new', status: 'completed' })
      throw new Error('rollout unavailable')
    })
    host = new EngineHost({ dataDir, adapters: { codex }, emit: () => {} })
    await Promise.all([host.prepare(id), host.prepare(id)])
    const { snapshot } = host.openSession(id)
    expect(snapshot.items).toMatchObject([{ id: 'late' }])
    expect(snapshot.runs).toEqual({ workflows: [], agents: [] })
    expect(read).toHaveBeenCalledTimes(1)
    expect(sync).not.toHaveBeenCalled()
  } finally {
    await host.shutdown()
    removeTmp(root)
  }
})
