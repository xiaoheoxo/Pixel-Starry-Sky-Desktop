// 排队的几条一起发（docs/orca-learn.md 第 1 条）
import { describe, expect, it } from 'vitest'
import { mergeableRun, mergeQueuedMessages } from './queueMerge'
import type { QueuedMessage } from './types'

const OPUS = { model: 'opus', effort: 'high', platform: null } as QueuedMessage['settings']
const q = (id: string, patch: Partial<QueuedMessage> = {}): QueuedMessage => ({
  id,
  text: `第 ${id} 条`,
  createdAt: 1,
  settings: OPUS,
  status: 'queued',
  error: null,
  mode: 'normal',
  ...patch,
})

describe('mergeableRun', () => {
  it('队首连着的、设置相同的几条；遇到设置不同的就停', () => {
    const sonnet = { ...OPUS, model: 'sonnet' }
    expect(mergeableRun([q('1'), q('2'), q('3', { settings: sonnet }), q('4')])).toEqual(['1', '2'])
  })

  it('正在跑的那条不算，从第一条等着发的开始', () => {
    expect(mergeableRun([q('0', { status: 'running' }), q('1'), q('2')])).toEqual(['1', '2'])
  })

  it('只有一条、斜杠命令、发过的、引导、重连中都不合', () => {
    expect(mergeableRun([q('1')])).toEqual([])
    expect(mergeableRun([q('1'), q('2', { text: ' /compact' })])).toEqual([])
    expect(mergeableRun([q('1', { messageUuid: 'u' }), q('2'), q('3')])).toEqual([])
    expect(mergeableRun([q('1'), q('2', { mode: 'guidance' }), q('3')])).toEqual([])
    expect(mergeableRun([q('1'), q('2', { error: '失败' })])).toEqual([])
  })

  it('合完放不进一条消息（图片超过 5 张）就停在前面', () => {
    const imgs = (n: number) =>
      Array.from({ length: n }, (_, i) => ({ id: `i${n}${i}`, bytes: 10 })) as unknown as QueuedMessage['attachments']
    expect(
      mergeableRun([
        q('1', { attachments: imgs(3) }),
        q('2', { attachments: imgs(2) }),
        q('3', { attachments: imgs(1) }),
      ]),
    ).toEqual(['1', '2'])
  })

  it('暂停着的旧消息（held）跳过，从后面等着发的算', () => {
    expect(mergeableRun([q('1', { held: true }), q('2'), q('3')])).toEqual(['2', '3'])
  })
})

describe('mergeQueuedMessages', () => {
  it('空一行拼起来，图片和文件都带上，用第一条的 id 和设置', () => {
    const img = { id: 'i', name: 'a.png' } as unknown as NonNullable<QueuedMessage['attachments']>[number]
    const file = { path: 'D:/a.txt', name: 'a.txt' } as unknown as NonNullable<QueuedMessage['files']>[number]
    const merged = mergeQueuedMessages([
      q('1', { text: '先改按钮 ' }),
      q('2', { attachments: [img] }),
      q('3', { files: [file] }),
    ])
    expect(merged.id).toBe('1')
    expect(merged.text).toBe('先改按钮\n\n第 2 条\n\n第 3 条')
    expect(merged.attachments).toEqual([img])
    expect(merged.files).toEqual([file])
  })

  it('都没有附件时不带空数组', () => {
    const merged = mergeQueuedMessages([q('1'), q('2')])
    expect(merged.attachments).toBeUndefined()
    expect(merged.files).toBeUndefined()
  })
})
