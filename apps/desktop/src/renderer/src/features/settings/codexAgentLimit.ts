// 复用「高级 › 启动」里的参数，手填的两种键名和卡片里的值保持一致。
// Codex 0.178 把 max_threads 改名为 max_concurrent_threads_per_session，旧名仍可用。
const LIMIT = /^agents\.(?:max_threads|max_concurrent_threads_per_session)\s*=\s*(.*)$/

export function parseAgentLimit(value: string): number | null {
  const n = Number(value)
  return /^\d+$/.test(value) && Number.isSafeInteger(n) && n > 0 ? n : null
}

export function codexAgentLimit(args: readonly string[] = []): { limit: number | null; other: string[] } {
  const other: string[] = []
  let limit: number | null = null
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    const separate = arg === '-c' || arg === '--config'
    const config = separate ? args[i + 1] : /^(?:-c=?|--config=)(.+)$/.exec(arg)?.[1]
    const match = config && LIMIT.exec(config.trim())
    if (match) {
      limit = parseAgentLimit(match[1])
      if (separate) i++
    } else other.push(arg)
  }
  return { limit, other }
}

export function withCodexAgentLimit(args: readonly string[], limit: number | null): string[] {
  const { other } = codexAgentLimit(args)
  if (limit !== null) other.push('-c', `agents.max_threads=${limit}`)
  return other
}
