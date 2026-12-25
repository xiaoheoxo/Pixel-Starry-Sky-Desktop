import { describe, expect, it } from 'vitest'
import { tr } from '@/i18n/core'
import { addSideStep, askSide, sideEntries, sideRefusal } from './store'
import type { ImageAttachment, SideExtra } from '@pixelsky/protocol'

describe('sideRefusal', () => {
  it('还不能问时返回原因：会话没发过消息、上一个问题还在答；答完就能问', async () => {
    expect(sideRefusal('s1', '先发一条')).toBe('先发一条')
    expect(sideRefusal('s1', null)).toBeNull()
    let answer!: (text: string) => void
    const asking = askSide('s1', '问题', () => new Promise<string>(resolve => (answer = resolve)))
    expect(sideRefusal('s1', null)).toBe(tr('side.busy'))
    expect(sideRefusal('s2', null)).toBeNull()
    answer('回答')
    await asking
    expect(sideRefusal('s1', null)).toBeNull()
  })
})

describe('旁聊的图片和查找步骤', () => {
  const image = (id: string): ImageAttachment => ({
    id,
    name: `${id}.png`,
    mediaType: 'image/png',
    bytes: 16,
    width: 1,
    height: 1,
    dataBase64: btoa(String.fromCharCode(137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0, 0, 0, 0, 0)),
  })
  it('追问时带上前面发过的图，新的在前；只发图不写字也能问；没答成的那一问不带', async () => {
    const sent: SideExtra[] = []
    const ask = async (_id: string, question: string, _history: unknown, extra: SideExtra): Promise<string> => {
      sent.push(extra)
      if (question === '坏') throw new Error('x')
      return '答'
    }
    await askSide('s3', '', ask, { images: [image('a')], files: [] })
    await askSide('s3', '坏', ask, { images: [image('b')], files: [] })
    await askSide('s3', '再问', ask, { images: [image('c')], files: [] })
    expect(sent.at(-1)!.attachments!.map(i => i.id)).toEqual(['c', 'a'])
    await askSide('s3', '  ', ask)
    expect(sent).toHaveLength(3)
  })
  it('查找步骤记在正在答的那一问上，答完后迟到的不算', async () => {
    await askSide('s4', '问', async () => {
      addSideStep('s4', { kind: 'read', target: 'a.ts' })
      return '答'
    })
    addSideStep('s4', { kind: 'read', target: 'b.ts' })
    expect(sideEntries('s4')[0]!.steps).toEqual([{ kind: 'read', target: 'a.ts' }])
  })

  it('追问、查询和回复只替换当前条目，已完成的问答可复用渲染结果', async () => {
    const id = 's5'
    await askSide(id, '第一问', async () => '答复')
    const first = sideEntries(id)[0]
    let finish!: (answer: string) => void
    const asking = askSide(id, '追问', () => new Promise<string>(resolve => (finish = resolve)))
    const pending = sideEntries(id)[1]
    expect(sideEntries(id)[0]).toBe(first)
    addSideStep(id, { kind: 'read', target: 'a.ts' })
    const reading = sideEntries(id)[1]
    expect(sideEntries(id)[0]).toBe(first)
    expect(reading).not.toBe(pending)
    finish('新答复')
    await asking
    expect(sideEntries(id)[0]).toBe(first)
    expect(sideEntries(id)[1]).not.toBe(reading)
    expect(sideEntries(id)[1]?.answer).toBe('新答复')
  })
})
