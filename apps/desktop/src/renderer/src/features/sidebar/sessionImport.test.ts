import { describe, expect, it, vi } from 'vitest'
import type { NativeImportResult, NativeSessionSummary } from '@pixelsky/protocol'

vi.mock('@/features/engine/store', () => ({ importNativeSession: vi.fn(), listNativeSessions: vi.fn() }))
vi.mock('@/features/resume/hint', () => ({
  mapLimit: async <T, R>(items: readonly T[], _limit: number, fn: (item: T) => Promise<R>): Promise<R[]> => {
    const out: R[] = []
    for (const item of items) out.push(await fn(item))
    return out
  },
  refreshResumeCounts: vi.fn(() => Promise.resolve()),
}))

import {
  SESSION_TOOLS,
  UNSUPPORTED_TOOLS,
  importMode,
  importSessions,
  readProjectSessions,
  selectState,
  sessionCounts,
  toggleAll,
  visibleRows,
} from './sessionImport'

const row = (id: string, over: Partial<NativeSessionSummary> = {}): NativeSessionSummary => ({
  id,
  title: `title ${id}`,
  firstPrompt: `first ${id}`,
  lastPrompt: null,
  branch: null,
  subdir: null,
  updatedAt: 0,
  size: 1,
  model: null,
  source: 'terminal',
  ownerId: null,
  live: null,
  ...over,
})

describe('sessionImport', () => {
  it('splits tools into ones that can read conversations and the rest', () => {
    expect(SESSION_TOOLS.map(t => t.id)).toEqual(['claude', 'codex', 'antigravity', 'omp'])
    expect(UNSUPPORTED_TOOLS.map(t => t.id)).toEqual(['zcode', 'kimi', 'cursor', 'dsh', 'grok'])
  })

  it('counts total and not-yet-imported', () => {
    expect(sessionCounts([row('a'), row('b', { ownerId: 's1' })])).toEqual({ total: 2, fresh: 1 })
  })

  it('filters imported rows, matches keywords and sorts newest first', () => {
    const rows = [
      row('a', { updatedAt: 1 }),
      row('b', { updatedAt: 3, ownerId: 's' }),
      row('c', { updatedAt: 2, subdir: 'pkg/ui' }),
    ]
    expect(visibleRows(rows, 'new', '').map(r => r.id)).toEqual(['c', 'a'])
    expect(visibleRows(rows, 'all', '').map(r => r.id)).toEqual(['b', 'c', 'a'])
    expect(visibleRows(rows, 'all', 'ui').map(r => r.id)).toEqual(['c'])
    expect(visibleRows(rows, 'all', 'B').map(r => r.id)).toEqual(['b'])
  })

  it('select-all only touches selectable rows in the current list', () => {
    const rows = [row('a'), row('b'), row('c', { ownerId: 's' })]
    expect(selectState(rows, new Set())).toBe('none')
    expect(selectState(rows, new Set(['a']))).toBe('some')
    const all = toggleAll(rows, new Set(['x']))
    expect([...all].sort()).toEqual(['a', 'b', 'x'])
    expect(selectState(rows, all)).toBe('all')
    expect([...toggleAll(rows, all)]).toEqual(['x'])
  })

  it('imports open conversations as a copy', () => {
    expect(importMode({ live: 'terminal' })).toBe('copy')
    expect(importMode({ live: 'other' })).toBe('copy')
    expect(importMode({ live: 'maybe' })).toBe('inplace')
    expect(importMode({ live: null })).toBe('inplace')
  })

  it('reads every tool and keeps per-tool errors', async () => {
    const got = await readProjectSessions('p', async (_, engine) => {
      if (engine === 'codex') throw new Error('codex missing')
      return engine === 'claude' ? [row('a')] : []
    })
    expect(got.claude).toEqual({ rows: [row('a')], error: null })
    expect(got.codex).toEqual({ rows: [], error: 'codex missing' })
    expect(got.omp.rows).toEqual([])
  })

  it('imports one by one, retries as copy when it became live, collects failures', async () => {
    const calls: string[] = []
    const run = async (id: string, mode: 'inplace' | 'copy'): Promise<NativeImportResult> => {
      calls.push(`${id}:${mode}`)
      if (id === 'live' && mode === 'inplace') return { live: 'terminal' }
      if (id === 'owned') return { ownerId: 'old' }
      if (id === 'bad') throw new Error('boom')
      return { sessionId: `new-${id}`, model: null, turns: 1, shown: 1 }
    }
    const progress: number[] = []
    const outcome = await importSessions(
      'p',
      'claude',
      [row('a'), row('live'), row('owned'), row('bad'), row('copy', { live: 'other' })],
      i => progress.push(i),
      run,
    )
    expect(calls).toEqual(['a:inplace', 'live:inplace', 'live:copy', 'owned:inplace', 'bad:inplace', 'copy:copy'])
    expect(outcome.done).toEqual([
      { id: 'a', sessionId: 'new-a' },
      { id: 'live', sessionId: 'new-live' },
      { id: 'owned', sessionId: 'old' },
      { id: 'copy', sessionId: 'new-copy' },
    ])
    expect(outcome.failed).toEqual([{ id: 'bad', error: 'boom' }])
    expect(progress).toEqual([0, 1, 2, 3, 4])
  })
})
