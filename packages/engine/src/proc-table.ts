// 进程表快照：pid → 父进程 pid、启动时间。用来判断会话登记里的 pid 是不是自己进程的后代、
// 是不是已经被别的进程重用了（claude/native.ts 的「正开着吗」）
import { execFile } from 'node:child_process'
import { IS_WINDOWS } from './exec'

export interface ProcInfo {
  ppid: number
  /** Windows：进程创建时间（FILETIME，100 纳秒为单位）；其他系统不读，为 null */
  start: number | null
}
export interface ProcTable {
  /** 这份快照是什么时候读的；比它晚启动的进程不在里面，同一个 pid 在里面可能还是上一个进程 */
  at: number
  procs: ReadonlyMap<number, ProcInfo>
}

/** 快照超过这么久，下次要用时重读一遍 */
const REFRESH_MS = 4_000
const WINDOWS_LIST =
  "Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate | ForEach-Object { '{0} {1} {2}' -f $_.ProcessId,$_.ParentProcessId,$(if($_.CreationDate){$_.CreationDate.ToFileTimeUtc()}else{0}) }"

let table: ProcTable | null = null
let readAt = 0
let reading = false

/** 每行「pid ppid [启动时间]」，启动时间没有或是 0 记 null */
export function parseProcTable(text: string): Map<number, ProcInfo> {
  const out = new Map<number, ProcInfo>()
  for (const line of text.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)(?:\s+(\d+))?\s*$/.exec(line)
    if (m) out.set(Number(m[1]), { ppid: Number(m[2]), start: m[3] && m[3] !== '0' ? Number(m[3]) : null })
  }
  return out
}

/**
 * 最近一次的快照；太旧就在后台重读（不等它，这次先用旧的）。还没读到过、读不了（没有 PowerShell / ps）为 null，
 * 调用方按「不知道」处理
 */
export function procTable(): ProcTable | null {
  if (!reading && Date.now() - readAt > REFRESH_MS) {
    reading = true
    const started = Date.now()
    const done = (err: Error | null, stdout: string): void => {
      reading = false
      readAt = Date.now()
      if (!err) table = { at: started, procs: parseProcTable(stdout) }
    }
    const opts = { windowsHide: true, timeout: 15_000, maxBuffer: 8 * 1024 * 1024 }
    try {
      if (IS_WINDOWS)
        execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_LIST], opts, done)
      else execFile('ps', ['-axo', 'pid=,ppid='], opts, done)
    } catch (err) {
      done(err as Error, '')
    }
  }
  return table
}
