import type { WebContents } from 'electron'

/** 每个工作台主文档交一份全量集合。首份未到或数据无效时，不推断任何会话可回收。 */
export class HistoryReferences {
  private readonly windows = new Map<WebContents, Set<string> | undefined>()
  mobile?: (id: string) => number

  attach(contents: WebContents): void {
    if (this.windows.has(contents)) return
    const reset = (): void => {
      this.windows.set(contents, undefined)
    }
    reset()
    contents.on('did-navigate', reset)
    contents.on('render-process-gone', reset)
    contents.once('destroyed', () => this.windows.delete(contents))
  }

  replace(contents: WebContents, ids: unknown): void {
    if (!this.windows.has(contents)) return
    const valid =
      Array.isArray(ids) &&
      ids.length <= 10_000 &&
      ids.every(id => typeof id === 'string' && id.length > 0 && id.length <= 256)
    this.windows.set(contents, valid ? new Set<string>(ids) : undefined)
  }

  count(id: string): number | undefined {
    let count = this.mobile?.(id) ?? 0
    for (const ids of this.windows.values()) {
      if (!ids) return undefined
      if (ids.has(id)) count++
    }
    return count
  }
}
