import { describe, expect, it } from 'vitest'
import type { ChannelSnapshot } from '../types/channels'
import {
  SNAPSHOT_ANSWER_MAX,
  readSnapshotMarker,
  snapshotMarker,
  snapshotOf,
  stripSnapshotMarker,
  validSnapshot,
} from './snapshot'

const snap: ChannelSnapshot = {
  v: 1,
  title: '修复登录页 (第二版)',
  turn: 4,
  turns: 6,
  question: "为什么 token 会过期？it's (really) odd! *~",
  answer: '改了 `auth.ts`：\n[//]: # (x)\n刷新前先比较时间。',
  files: 3,
  added: 88,
  removed: 21,
  sessionId: 's1',
  itemId: 'u4',
}

describe('validSnapshot', () => {
  it('keeps known fields, trims long text, drops junk', () => {
    const v = validSnapshot({ ...snap, answer: 'x'.repeat(5000), extra: 1, files: -2, turn: 0 })!
    expect(v.answer).toHaveLength(SNAPSHOT_ANSWER_MAX)
    expect(v).not.toHaveProperty('extra')
    expect(v.files).toBe(0)
    expect(v.turn).toBeNull()
  })

  it('needs a session id and at least a question or an answer', () => {
    expect(validSnapshot({ ...snap, sessionId: '' })).toBeNull()
    expect(validSnapshot({ ...snap, question: ' ', answer: '' })).toBeNull()
    expect(validSnapshot(null)).toBeNull()
    expect(validSnapshot('x')).toBeNull()
  })
})

describe('snapshot marker (team channels)', () => {
  it('round-trips through the message text, brackets and Chinese included', () => {
    const text = `**会话快照** · 卡片文字\n\n${snapshotMarker(snap)}`
    // 标记里只有外面那一对括号
    expect(snapshotMarker(snap).match(/[()]/g)).toHaveLength(2)
    expect(readSnapshotMarker(text)).toEqual(snap)
    expect(stripSnapshotMarker(text)).toBe('**会话快照** · 卡片文字')
    expect(snapshotOf({ text, snapshot: undefined })).toEqual(snap)
  })

  it('ignores a broken marker and plain text; the local field wins', () => {
    expect(readSnapshotMarker('[//]: # (pixelsky-snapshot:%7Bbad)')).toBeNull()
    expect(snapshotOf({ text: '普通消息', snapshot: undefined })).toBeNull()
    const local = { ...snap, title: '本机' }
    expect(snapshotOf({ text: `x\n\n${snapshotMarker(snap)}`, snapshot: local })).toEqual(local)
  })
})
