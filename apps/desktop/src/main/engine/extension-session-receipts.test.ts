import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { ExtensionSessionReceipts } from './extension-session-receipts'

let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'pixelsky-extension-requests-'))
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

const key = { packId: 'test.sessions', sourceId: 'source', requestId: 'key' }

it('keeps create and first delivery checkpoints under one original key across restarts', () => {
  const store = new ExtensionSessionReceipts(root)
  const { id, isNew, progress } = store.begin(key, '["create"]', null)
  expect(isNew).toBe(true)
  const created = { phase: 'created', targetId: 'target' } as const
  store.advance(key, progress, created)
  const reopened = new ExtensionSessionReceipts(root)
  expect(reopened.begin(key, '["create"]', null)).toEqual({ id, isNew: false, progress: created })
  const delivering = { phase: 'delivering', targetId: 'target' } as const
  reopened.advance(key, created, delivering)
  expect(store.read(key)).toEqual(delivering)
  expect(() => store.advance(key, created, delivering)).toThrow('请求回执状态已改变')
  const finished = { phase: 'finished', targetId: 'target', delivered: true } as const
  store.advance(key, delivering, finished)
  expect(reopened.read(key)).toEqual(finished)
})

it('scopes keys to the authentic source and pack, rejects payload conflicts and fails closed on corrupt records', () => {
  const store = new ExtensionSessionReceipts(root)
  const { id } = store.begin(key, '["send","target","hello"]', 'target')
  expect(() => store.begin(key, '["send","target","different"]', 'target')).toThrow('请求 ID 已被不同的内容使用')
  expect(store.read({ ...key, sourceId: 'other' })).toBeNull()
  expect(store.read({ ...key, packId: 'other.test' })).toBeNull()
  expect(() => store.read({ ...key, requestId: '../invalid' })).toThrow('无效的请求 ID')
  writeFileSync(join(root, `${id}.json`), '{"version":42}')
  expect(() => store.begin(key, '["send","target","hello"]', 'target')).toThrow('回执无法校验')
})
