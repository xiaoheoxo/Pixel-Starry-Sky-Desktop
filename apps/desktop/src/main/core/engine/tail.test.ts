import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Item, OpenedSession, SessionSnapshot } from '@pixelsky/protocol'
import { itemDetail, sessionTail, slimForPhone, tailOptions } from './tail'

const assistant = (i: number, text = `回复 ${i}`): Item => ({
  kind: 'assistant',
  id: `a${i}`,
  text,
  status: 'completed',
})

function opened(items: Item[], extra: Partial<SessionSnapshot> = {}): OpenedSession {
  return { snapshot: { items, queue: [], pending: [], ...extra } as unknown as SessionSnapshot, seq: 7 }
}

const image = (bytes: number) => ({
  id: 'img',
  name: 'a.png',
  mediaType: 'image/png' as const,
  bytes,
  width: 10,
  height: 10,
  dataBase64: 'A'.repeat(bytes),
})

describe('sessionTail', () => {
  it('returns the last items and a cursor for older ones', () => {
    const items = Array.from({ length: 100 }, (_, i) => assistant(i))
    const tail = sessionTail(opened(items), tailOptions({ limit: 30 }))
    expect(tail.snapshot.items.map(i => i.id)).toEqual(items.slice(70).map(i => i.id))
    expect(tail).toMatchObject({ seq: 7, total: 100, before: 'a70', truncated: [] })
    const older = sessionTail(opened(items), tailOptions({ limit: 30, before: tail.before }))
    expect(older.snapshot.items[0].id).toBe('a40')
    expect(older.before).toBe('a40')
    const first = sessionTail(opened(items), tailOptions({ limit: 50, before: 'a30' }))
    expect(first.snapshot.items).toHaveLength(30)
    expect(first.before).toBeNull()
  })

  it('drops image data, cuts long text and stops at the byte budget', () => {
    const user = { kind: 'user', id: 'u1', text: 'hi', attachments: [image(5000)] } as unknown as Item
    const items = [
      user,
      assistant(1, 'x'.repeat(10_000)),
      ...Array.from({ length: 40 }, (_, i) => assistant(i + 2, 'y'.repeat(4000))),
    ]
    const tail = sessionTail(
      opened(items, { queue: [{ attachments: [image(100)] }] } as never),
      tailOptions({ limit: 200 }),
    )
    // 4000 字的条目每条约 4 KB：128 KB 放不下全部 42 条
    expect(tail.snapshot.items.length).toBeLessThan(42)
    expect(JSON.stringify(tail.snapshot.items).length).toBeLessThanOrEqual(128 * 1024)
    const all = sessionTail(opened(items.slice(0, 2)), tailOptions({}))
    const [u, a] = all.snapshot.items as [Extract<Item, { kind: 'user' }>, Extract<Item, { kind: 'assistant' }>]
    expect(u.attachments?.[0]).toMatchObject({ dataBase64: '', bytes: 5000, width: 10 })
    // 正文放宽到 256 KB（手机要看全文）；去掉图片不算截断（图片由手机点开时另取）
    expect(a.text).toHaveLength(10_000)
    expect(all.truncated).toEqual([])
    expect(JSON.stringify(tail.snapshot.queue)).not.toContain('AAAA')
  })

  it('lists items whose output the host cut to head and tail (cutChars), not image-only cuts', () => {
    const command = (id: string, extra: Partial<Item>): Item =>
      ({
        kind: 'command',
        id,
        command: 'ls',
        description: null,
        output: 'head…tail',
        exitCode: 0,
        status: 'completed',
        ...extra,
      }) as Item
    const items = [command('c1', { cut: true, cutChars: 50_000 }), command('c2', { cut: true }), command('c3', {})]
    expect(sessionTail(opened(items), tailOptions({})).truncated).toEqual(['c1'])
  })

  it('always returns at least one item and clamps the limit', () => {
    const huge = sessionTail(opened([assistant(1, 'z'.repeat(400_000))]), { limit: 60, before: null, maxBytes: 10 })
    expect(huge.snapshot.items).toHaveLength(1)
    expect(tailOptions({ limit: 10_000 }).limit).toBe(200)
    expect(tailOptions({ limit: 0 }).limit).toBe(1)
    expect(tailOptions(null)).toEqual({ limit: 60, before: null, maxBytes: 128 * 1024 })
  })
})

describe('itemDetail', () => {
  it('导出手机两端共用的实时、重开和详情边界样例', () => {
    const cases = [4096, 4097, 6000, 262145].map(length => {
      const item: Item = {
        kind: 'command',
        id: 'cmd',
        command: 'ls',
        description: null,
        output: 'x'.repeat(length),
        exitCode: 0,
        status: 'completed',
      }
      const tail = sessionTail(opened([item]), tailOptions({}))
      const { event } = slimForPhone({ event: { type: 'item_completed', item } })
      const detail = itemDetail(item)!
      return {
        length,
        event,
        tailCuts: tail.truncated,
        detailLength: (detail.item as typeof item).output.length,
        detailCut: detail.truncated,
      }
    })
    const path = resolve(import.meta.dirname, '../../../../../app/test/fixtures/phone_session.json')
    if (process.env.APP_FIXTURES_UPDATE === '1') writeFileSync(path, JSON.stringify(cases, null, 1) + '\n')
    else expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(cases)
  })
  it.each([4096, 4097, 6000, 262145])('实时推送和重开对 %i 字输出同样标记，详情仅超上限时截断', length => {
    const item: Item = {
      kind: 'command',
      id: 'cmd',
      command: 'ls',
      description: null,
      output: '好'.repeat(length),
      exitCode: 0,
      status: 'completed',
    }
    const tail = sessionTail(opened([item]), tailOptions({}))
    const event = { kind: 'session', sessionId: 's', seq: 1, event: { type: 'item_completed', item } }
    const live = slimForPhone(event)
    expect(live.event.item.output.length).toBe(Math.min(4096, length))
    expect(tail.truncated).toEqual(length > 4096 ? ['cmd'] : [])
    expect((live.event as { truncated?: string[] }).truncated ?? []).toEqual(tail.truncated)
    expect(itemDetail(item)?.truncated).toBe(length > 262144)
    expect(item.output).toHaveLength(length)
  })

  it('重置逐条标记，图片不算文字截断，不从代理对中间截断', () => {
    const text = 'x'.repeat(4095) + '😀'
    const event = {
      type: 'items_reset',
      items: [assistant(1, text), { kind: 'user', id: 'u', text: 'hi', attachments: [image(5000)] }],
    }
    const reset = slimForPhone({ event })
    expect(reset.event).toMatchObject({
      truncated: ['a1'],
      items: [{ text: 'x'.repeat(4095) }, { attachments: [{ dataBase64: '' }] }],
    })
    expect(
      slimForPhone({ event: { type: 'item_delta', itemId: 'i', field: 'output', delta: text } }).event,
    ).toMatchObject({ truncated: ['i'] })
  })
  it('returns the full item, with images only when they fit in one frame (a dropped image is not a cut)', () => {
    const user = { kind: 'user', id: 'u1', text: 'hi', attachments: [image(1000)] } as unknown as Item
    const big = { kind: 'user', id: 'u2', text: 'hi', attachments: [image(900_000)] } as unknown as Item
    expect(itemDetail(user)).toEqual({ item: user, truncated: false })
    const second = itemDetail(big)!
    expect(JSON.stringify(second.item)).not.toContain('AAAA')
    expect(second.truncated).toBe(false)
    const long = itemDetail(assistant(1, 'w'.repeat(300_000)))!
    expect((long.item as { text: string }).text).toHaveLength(256 * 1024)
    expect(itemDetail(null)).toBeNull()
  })

  it('slims events the same way, but keeps a single finished reply whole', () => {
    const reply = assistant(1, 'q'.repeat(9000))
    const reset = { kind: 'session', sessionId: 's', seq: 1, event: { type: 'items_reset', items: [reply] } }
    expect(JSON.stringify(slimForPhone(reset)).length).toBeLessThan(5000)
    const done = { kind: 'session', sessionId: 's', seq: 2, event: { type: 'item_completed', item: reply } }
    expect(slimForPhone(done).event.item).toMatchObject({ text: 'q'.repeat(9000) })
    const output = { kind: 'command', id: 'c', output: 'o'.repeat(9000), text: 'o'.repeat(9000) }
    const tool = { kind: 'session', sessionId: 's', seq: 3, event: { type: 'item_completed', item: output } }
    expect(JSON.stringify(slimForPhone(tool)).length).toBeLessThan(9000)
  })

  it('keeps a long reply whole in the tail but still cuts tool output', () => {
    const output = {
      kind: 'command',
      id: 'c1',
      command: 'ls',
      output: 'o'.repeat(5000),
      status: 'completed',
    } as unknown as Item
    const tail = sessionTail(opened([assistant(1, 'r'.repeat(5000)), output]), tailOptions({}))
    expect((tail.snapshot.items[0] as { text: string }).text).toHaveLength(5000)
    expect(tail.truncated).toEqual(['c1'])
  })
})
