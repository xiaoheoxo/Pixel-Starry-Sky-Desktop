import type { SearchQuery, SearchResponse } from '@pixelsky/protocol'
import type { GrepResult } from '../../shared/types/workspace'

export const cancelledGrep = (): GrepResult => ({ matches: [], cancelled: true, truncated: false })

export const cancelledSearch = (requestId: number): SearchResponse => ({
  requestId,
  results: [],
  cancelled: true,
  truncated: false,
  partial: false,
  sessionCount: 0,
})

/**
 * 可取消的查询（全局搜索、产物扫描）：每个调用方同时只跑最新的一次。
 * 调用方的键由使用者决定：本机按窗口（webContents id），远端辅助进程只有桌面端一个调用方。
 */
export class SearchRegistry {
  private readonly jobs = new Map<string, { requestId: number; controller: AbortController }>()
  private remoteId = 0

  /** 内容搜索可从多个面板同时发起。owner 已包含窗口及该面板本次编号。 */
  forwardGrep(
    owner: string,
    args: unknown[],
    peer: { call<T>(method: string, args: unknown[]): Promise<T> },
  ): Promise<GrepResult> {
    return this.begin(
      owner,
      args[2] as number,
      async signal => {
        const id = ++this.remoteId
        const cancelled = new Promise<GrepResult>(resolve => {
          signal.addEventListener(
            'abort',
            () => {
              resolve(cancelledGrep())
              void peer.call('files:cancelGrep', [id]).catch(() => {})
            },
            { once: true },
          )
        })
        const result = await Promise.race([cancelled, peer.call<GrepResult>('files:grep', [args[0], args[1], id])])
        return signal.aborted ? cancelledGrep() : result
      },
      cancelledGrep,
    )
  }

  /** 远端按桌面端分桶；给每次转发单独编号，避免不同窗口的同号请求互相误取消。 */
  forward(
    owner: string,
    query: SearchQuery,
    peer: { call<T>(method: string, args: unknown[]): Promise<T> },
  ): Promise<SearchResponse> {
    const { requestId } = query
    return this.begin(
      owner,
      requestId,
      async signal => {
        const id = ++this.remoteId
        // 绑定发起请求时的连接，切换机器、断线重连后也不向新连接发取消。
        signal.addEventListener('abort', () => void peer.call('engine:cancelSearch', [id]).catch(() => {}))
        const result = await peer.call<SearchResponse>('engine:search', [{ ...query, requestId: id }])
        return signal.aborted ? cancelledSearch(requestId) : { ...result, requestId }
      },
      () => cancelledSearch(requestId),
    )
  }

  /**
   * 开始一次查询：同一调用方更早的查询被中止；更新的请求已经开始时（旧请求晚到），
   * 不执行、直接返回 `cancelled()`。查询因中止而失败时同样返回 `cancelled()`。
   */
  async begin<T>(
    owner: string,
    requestId: number,
    work: (signal: AbortSignal) => Promise<T> | T,
    cancelled: () => T,
  ): Promise<T> {
    const old = this.jobs.get(owner)
    if (old && old.requestId > requestId) return cancelled()
    old?.controller.abort()
    const job = { requestId, controller: new AbortController() }
    this.jobs.set(owner, job)
    try {
      return await work(job.controller.signal)
    } catch (err) {
      if (!job.controller.signal.aborted) throw err
      return cancelled()
    } finally {
      if (this.jobs.get(owner) === job) this.jobs.delete(owner)
    }
  }

  /** 只取消指定请求号的查询（已被更新的请求替换时不动） */
  cancel(owner: string, requestId: unknown): void {
    const job = this.jobs.get(owner)
    if (job && job.requestId === requestId) job.controller.abort()
  }

  /** 调用方没了（窗口关闭）：中止并忘掉它的查询 */
  release(owner: string): void {
    this.jobs.get(owner)?.controller.abort()
    this.jobs.delete(owner)
  }
}
