// 服务方换了模型（docs/ui/feature-gaps-batch3.md §3）：网关比这次请求发出去的 model 和上游响应里的 model。
// 只读响应开头：Messages 的 message_start、Responses 的 response.created、Chat Completions 的第一个 chunk

/** 最多看响应开头这么多字符；还没看到 model 就不比了（不同协议的第一个事件都很小） */
export const WATCH_LIMIT = 64 * 1024

/**
 * 比较用的模型名：小写；去掉「厂商/」前缀、[1m] 之类的长上下文后缀、日期后缀（-20251001、-2025-10-01）、-latest；
 * 版本号里的点和横线算一样（claude-opus-4.7 = claude-opus-4-7）
 */
export function modelKey(model: string): string {
  let m = model.trim().toLowerCase()
  m = m.slice(m.lastIndexOf('/') + 1)
  m = m.replace(/\[[^\]]*\]$/, '')
  m = m.replace(/-latest$/, '')
  m = m.replace(/-(?:\d{8}|\d{4}-\d{2}-\d{2})$/, '')
  return m.replace(/\./g, '-')
}

/** 两个模型名算不算同一个 */
export function sameModel(a: string, b: string): boolean {
  return modelKey(a) === modelKey(b)
}

/**
 * 从响应开头（SSE 文本）里读上游报的模型：只看完整的 data 行。
 * 返回模型名；看到了响应但里面没有 model 返回 null（不再看）；还没看到第一个事件返回 undefined（接着收）
 */
export function responseModel(text: string): string | null | undefined {
  for (const line of text.split('\n')) {
    const data = /^data:\s*(.*)$/.exec(line.replace(/\r$/, ''))?.[1]
    if (!data || data === '[DONE]') continue
    let event: Record<string, unknown>
    try {
      event = JSON.parse(data) as Record<string, unknown>
    } catch {
      // 半截的行（这块数据还没收完）：等下一块
      continue
    }
    const pick = (o: unknown): string | null =>
      o && typeof o === 'object' && typeof (o as { model?: unknown }).model === 'string'
        ? (o as { model: string }).model.trim() || null
        : null
    // Messages：message_start；Responses：response.created / in_progress；Chat：每个 chunk 顶层都有
    if (event.type === 'message_start') return pick(event.message)
    if (typeof event.type === 'string' && event.type.startsWith('response.')) {
      const model = pick(event.response)
      if (model) return model
      continue
    }
    if (event.type === 'ping' || event.type === 'error') continue
    return pick(event)
  }
  return undefined
}
