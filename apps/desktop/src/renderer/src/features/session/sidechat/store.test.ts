import { afterAll, describe, expect, it, vi } from 'vitest'
import { tr } from '@/i18n/core'
import { SESSION_REMOVED_EVENT } from '@/features/engine/sessionLifecycle'
import { addSideStep, askSide, sideEntries, sideRefusal } from './store'
import type { ImageAttachment, SideExtra } from '@pixelsky/protocol'

vi.hoisted(() => vi.stubGlobal('window', new EventTarget()))
afterAll(() => vi.unstubAllGlobals())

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
  it.each([true, false])('回答中移除会话立即释放附件，旧请求成功与否都不影响恢复后重问（%s）', async ok => {
    const id = 'removed-' + ok
    let finish!: () => void
    const asking = askSide(
      id,
      '旧问题',
      () =>
        new Promise<string>((resolve, reject) => {
          finish = () => (ok ? resolve('迟到的回答') : reject(new Error('失败')))
        }),
      { images: [image('old')], files: [] },
    )
    expect(sideEntries(id)[0].images).toHaveLength(1)
    window.dispatchEvent(new CustomEvent(SESSION_REMOVED_EVENT, { detail: { ids: [id] } }))
    expect(sideEntries(id)).toEqual([])
    expect(sideRefusal(id, null)).toBeNull()
    await askSide(id, '新问题', async (_id, _question, history, extra) => {
      expect(history).toEqual([])
      expect(extra.attachments).toEqual([])
      return '新回答'
    })
    const restored = sideEntries(id)
    finish()
    await asking
    expect(sideEntries(id)).toBe(restored)
    expect(restored).toMatchObject([{ question: '新问题', answer: '新回答', images: [] }])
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
  it('发送前只带最后十组成功问答，每段最多两万字。更早的附件仍按新旧顺序带，面板显示全文', async () => {
    const id = 'long-side'
    const file = { name: 'a.txt', bytes: 1, lines: 1, encoding: 'utf-8' as const, text: 'a' }
    const long = '文'.repeat(20_001)
    await askSide(id, '旧', async () => '旧答', { images: [image('old')], files: [{ ...file, id: 'old' }] })
    for (let i = 0; i < 21; i++) await askSide(id, String(i), async () => '好')
    await askSide(id, '失败', async () => {
      throw new Error('失败')
    })
    await askSide(id, long, async () => long)
    const ask = vi.fn(async () => '答')
    await askSide(id, '新', ask, { images: [image('new')], files: [{ ...file, id: 'new' }] })
    const clipped = long.slice(0, 20_000)
    expect(ask).toHaveBeenCalledWith(
      id,
      '新',
      [
        ...Array.from({ length: 9 }, (_, n) => ({ question: String(n + 12), answer: '好' })),
        { question: clipped, answer: clipped },
      ],
      {
        attachments: [image('new'), image('old')],
        files: [
          { ...file, id: 'new' },
          { ...file, id: 'old' },
        ],
      },
    )
    expect(sideEntries(id)).toHaveLength(25)
    expect(sideEntries(id).at(-2)).toMatchObject({ question: long, answer: long })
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
