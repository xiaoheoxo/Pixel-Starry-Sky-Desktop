import { Durations } from '../../shared/performance'

/** 只归类明确的终态，不保留参数、响应、异常文本或动态通道名。 */
function outcome(ok: boolean, value: unknown) {
  if (value && typeof value === 'object') {
    const v = value as { cancelled?: boolean; canceled?: boolean; timedOut?: boolean; name?: string; code?: string }
    if (ok && (v.cancelled === true || v.canceled === true)) return 'cancelled'
    if (ok && v.timedOut === true) return 'timeout'
    if (!ok && (v.name === 'AbortError' || v.code === 'ABORT_ERR')) return 'cancelled'
    if (!ok && (v.name === 'TimeoutError' || v.code === 'ETIMEDOUT')) return 'timeout'
  }
  return ok ? 'success' : 'failed'
}

export class IpcTiming {
  private readonly counts = { started: 0, success: 0, failed: 0, cancelled: 0, timeout: 0, inFlight: 0, peak: 0 }
  private readonly sync = new Durations()
  private readonly wait = new Durations()
  private readonly whole = new Durations()
  private readonly remote = { ssh: new Durations(), wsl: new Durations() }
  private readonly groups = {
    engine: new Durations(),
    files: new Durations(),
    mobile: new Durations(),
    other: new Durations(),
  }

  begin(): void {
    const c = this.counts
    c.started++
    c.peak = Math.max(c.peak, ++c.inFlight)
  }

  finish(channel: string, ms: number, syncMs: number | undefined, success: boolean, result: unknown): void {
    const c = this.counts
    c.inFlight--
    try {
      c[outcome(success, result)]++
    } catch {
      c[success ? 'success' : 'failed']++
    }
    this.sync.add(syncMs ?? ms)
    if (syncMs !== undefined) this.wait.add(Math.max(0, ms - syncMs))
    this.whole.add(ms)
    const group = channel.startsWith('engine:')
      ? 'engine'
      : channel.startsWith('files:')
        ? 'files'
        : channel.startsWith('mobile:')
          ? 'mobile'
          : 'other'
    this.groups[group].add(ms)
  }

  remoteCall(id: string, ms: number): void {
    this.remote[id.startsWith('wsl-') ? 'wsl' : 'ssh'].add(ms)
  }

  summary() {
    return {
      ...this.counts,
      syncMs: this.sync.summary(),
      asyncMs: this.wait.summary(),
      totalMs: this.whole.summary(),
      engineMs: this.groups.engine.summary(),
      filesMs: this.groups.files.summary(),
      mobileMs: this.groups.mobile.summary(),
      otherMs: this.groups.other.summary(),
      sshMs: this.remote.ssh.summary(),
      wslMs: this.remote.wsl.summary(),
    }
  }
}

// 主进程只有一个 IPC 注册表。关闭后仍在执行的调用持有原计数器，不能记到下一次采样中。
let active: IpcTiming | undefined
export function setIpcTiming(timing?: IpcTiming): void {
  active = timing
}
export function ipcTiming(): IpcTiming | undefined {
  return active
}

/** 单独统计真实远端调用，包含网络、远端计算与解码，不计作主线程阻塞。 */
export function timedRemote<T>(id: string, run: () => Promise<T>): Promise<T> {
  const timing = active
  if (!timing) return run()
  const start = performance.now()
  return run().finally(() => timing.remoteCall(id, performance.now() - start))
}
