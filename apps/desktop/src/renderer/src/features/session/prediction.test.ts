import { describe, it, expect } from 'vitest'
import type { Item } from '@pixelsky/protocol'
import { canComplete, firstCharacter, predictionContext, predictionModel, predictionQueueReady } from './prediction'

describe('Codex 聊天框预测', () => {
  it('允许队列中的当前轮，排队续发前不启动', () => {
    expect(predictionQueueReady([])).toBe(true)
    expect(predictionQueueReady([{ status: 'running' }])).toBe(true)
    expect(predictionQueueReady([{ status: 'running' }, { status: 'queued' }])).toBe(false)
  })
  it('只在同一来源找模型，指定模型下线不自动换成其它模型', () => {
    expect(predictionModel('', 'big', ['big', 'x-mini'])).toBe('x-mini')
    expect(predictionModel('', 'big', ['hi', 'x-mini'], 'hi')).toBe('hi')
    expect(predictionModel('same', 'big', ['x-mini'])).toBe('big')
    expect(predictionModel('other', 'big', ['x-mini'])).toBeNull()
    expect(predictionModel('', 'big', [])).toBe('big')
  })
  it('只取近期对话，跳过失败、重连和不匹配的轮次', () => {
    const items = [
      { kind: 'user', text: '改一下', turnId: 't', files: [{ text: '附件' }] },
      { kind: 'reasoning', text: '思考' },
      { kind: 'assistant', text: '改好了' },
      { kind: 'turn_stats', turnId: 't', outcome: 'completed' },
    ] as Item[]
    expect(predictionContext(items, 't')).toBe('user: 改一下\nassistant: 改好了')
    expect(predictionContext(items, 'wrong')).toBe('')
    expect(predictionContext(items.slice(1), 't')).toBe('')
    expect(predictionContext([items[0], ...Array(7).fill(items[2]), items[3]], 't').split('\n')).toHaveLength(4)
    expect(predictionContext([{ ...items[0], reconnect: 1 } as Item, ...items.slice(1)], 't')).toBe('')
    expect(predictionContext([...items.slice(0, 3), { ...items[3], outcome: 'failed' } as Item], 't')).toBe('')
  })
  it('按字符判断长度，跳过斜杠命令、技能、超长草稿', () => {
    expect(canComplete('改一下🌟', 4)).toBe(true)
    for (const text of ['  /help', '$test foo', '  🌟🌟', 'x'.repeat(2001)]) expect(canComplete(text, 4)).toBe(false)
    expect(firstCharacter('👩‍💻写')).toBe('👩‍💻')
    expect(firstCharacter('你好')).toBe('你')
  })
})
