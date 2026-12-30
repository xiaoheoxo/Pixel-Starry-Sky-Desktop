/** 等适配器本地 finish。是否还有轮次、超时后如何中断，都由各适配器判断。 */
export class TurnWaiters {
  private pending = new Set<() => void>()
  wait(timeoutMs: number): Promise<boolean> {
    return new Promise(resolve => {
      const done = (): void => {
        clearTimeout(timer)
        resolve(true)
      }
      const timer = setTimeout(() => {
        this.pending.delete(done)
        resolve(false)
      }, timeoutMs)
      this.pending.add(done)
    })
  }

  finish(): void {
    const pending = this.pending
    this.pending = new Set()
    for (const done of pending) done()
  }
}
