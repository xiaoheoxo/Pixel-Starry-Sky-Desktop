/** 只做路径段的词法规整。根目录、工作目录、跨盘与访问范围仍由各调用方检查。 */
export function normalizePath(path: string): string | null {
  const drive = /^[A-Za-z]:/.exec(path)?.[0] ?? ''
  const rest = path.slice(drive.length)
  const absolute = rest.startsWith('/')
  const parts: string[] = []
  for (const part of rest.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (!parts.length) return null
      parts.pop()
    } else parts.push(part)
  }
  return drive + (absolute ? '/' : '') + parts.join('/')
}
