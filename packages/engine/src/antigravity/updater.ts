// agy 自己的后台更新（docs/antigravity-engine.md 补：检查更新撞上 agy 自己的后台更新）：
// 命令行启动时（上次检查超过 15 分钟）另起 agy --bg-updater，占着更新锁，这时 agy update 只报 update already in progress
import { IS_WINDOWS, run } from '../exec'
import { isPidAlive } from './background'

/** 最多等这么久；等不完照样跑 agy update，撞锁就给提示 */
export const BG_UPDATER_WAIT_MS = 3 * 60_000
const POLL_MS = 1_000

/** 正在跑的 agy --bg-updater 的 PID；查不了（没有 PowerShell / ps）时空 */
export async function agyBgUpdaters(env: NodeJS.ProcessEnv): Promise<number[]> {
  const r = IS_WINDOWS
    ? await run(
        { command: 'powershell.exe', args: [] },
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          "Get-CimInstance Win32_Process -Filter \"Name='agy.exe'\" | Where-Object { $_.CommandLine -match '--bg-updater' } | ForEach-Object { $_.ProcessId }",
        ],
        env,
        10_000,
      )
    : await run({ command: 'ps', args: [] }, ['-ax', '-o', 'pid=,args='], env, 10_000)
  return r.stdout.split(/\r?\n/).flatMap(line => {
    const m = IS_WINDOWS ? /^\s*(\d+)\s*$/.exec(line) : /^\s*(\d+)\s+\S*agy\S*\s.*--bg-updater/.exec(line)
    return m ? [Number(m[1])] : []
  })
}

/** 有后台更新在跑就等它结束（最多 maxMs）；返回是不是等过 */
export async function waitBgUpdaters(
  pids: number[],
  onLine: (line: string) => void,
  opts: { isAlive?: (pid: number) => boolean; maxMs?: number; pollMs?: number } = {},
): Promise<boolean> {
  const alive = opts.isAlive ?? isPidAlive
  let left = pids.filter(alive)
  if (!left.length) return false
  onLine('Antigravity CLI 正在后台自己更新，等它结束（最多 3 分钟）…')
  const until = Date.now() + (opts.maxMs ?? BG_UPDATER_WAIT_MS)
  while (left.length && Date.now() < until) {
    await new Promise(r => setTimeout(r, opts.pollMs ?? POLL_MS))
    left = left.filter(alive)
  }
  return true
}
