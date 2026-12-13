import { describe, expect, it } from 'vitest'
import { modelKey, responseModel, sameModel } from './model-swap'

describe('模型被换掉（docs/ui/feature-gaps-batch3.md §3）', () => {
  it('别名、日期后缀、厂商前缀、[1m]、点和横线、大小写算同一个', () => {
    expect(sameModel('claude-opus-4-7', 'claude-opus-4-7-20251001')).toBe(true)
    expect(sameModel('claude-opus-4-7[1m]', 'claude-opus-4-7')).toBe(true)
    expect(sameModel('anthropic/claude-opus-4.7', 'Claude-Opus-4-7')).toBe(true)
    expect(sameModel('gpt-5.5', 'gpt-5.5-2026-03-01')).toBe(true)
    expect(sameModel('deepseek-chat', 'deepseek-chat-latest')).toBe(true)
    expect(sameModel('claude-opus-4-7', 'claude-sonnet-4-6')).toBe(false)
    expect(modelKey(' GPT-5.5 ')).toBe('gpt-5-5')
  })

  it('从响应开头读模型：Messages、Responses、Chat；还没到第一个事件时接着收', () => {
    expect(
      responseModel('event: message_start\ndata: {"type":"message_start","message":{"model":"claude-sonnet-4-6"}}\n\n'),
    ).toBe('claude-sonnet-4-6')
    expect(responseModel('event: ping\ndata: {"type":"ping"}\n\nevent: message_start\ndata: {"type":"mess')).toBe(
      undefined,
    )
    expect(
      responseModel(
        'event: response.created\r\ndata: {"type":"response.created","response":{"id":"r","model":"gpt-5.4"}}\r\n\r\n',
      ),
    ).toBe('gpt-5.4')
    expect(responseModel('data: {"id":"c","object":"chat.completion.chunk","model":"qwen-max","choices":[]}\n\n')).toBe(
      'qwen-max',
    )
    // 第一个事件里没有 model：不再看
    expect(responseModel('data: {"type":"message_start","message":{}}\n\n')).toBeNull()
  })
})
