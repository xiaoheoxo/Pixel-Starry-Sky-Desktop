import { EventEmitter } from 'node:events'
import type { WebContents } from 'electron'
import { expect, it } from 'vitest'
import { HistoryReferences } from './historyReferences'

const windowContents = (): WebContents => new EventEmitter() as WebContents

it('按工作台、手机统计引用，重载、崩溃、损坏或缺失报告时保守保留', () => {
  const refs = new HistoryReferences()
  const a = windowContents()
  const b = windowContents()
  refs.attach(a)
  refs.attach(b)
  refs.replace(a, ['one', 'one', 'ssh-a~two'])
  expect(refs.count('one')).toBeUndefined()
  refs.replace(b, ['one'])
  refs.mobile = id => (id === 'one' ? 1 : 0)
  expect(refs.count('one')).toBe(3)
  expect(refs.count('two')).toBe(0)
  refs.replace(a, [])
  expect(refs.count('one')).toBe(2)
  b.emit('did-navigate')
  expect(refs.count('one')).toBeUndefined()
  refs.replace(b, [])
  expect(refs.count('one')).toBe(1)
  b.emit('render-process-gone')
  expect(refs.count('one')).toBeUndefined()
  b.emit('destroyed')
  refs.replace(b, ['one'])
  expect(refs.count('one')).toBe(1)
  refs.replace(a, [null])
  expect(refs.count('one')).toBeUndefined()
  refs.replace(a, Array(10_001).fill('one'))
  expect(refs.count('one')).toBeUndefined()
  refs.replace(a, ['two'])
  expect(refs.count('two')).toBe(1)
})
