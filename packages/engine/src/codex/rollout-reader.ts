import { closeSync, fstatSync, openSync, readSync, statSync, type BigIntStats } from 'node:fs'
import { resolve } from 'node:path'
import { setImmediate as yieldTurn } from 'node:timers/promises'
import { RolloutIndex } from './rollout-index'

const BLOCK = 1024 * 1024
const VERIFY = 256
const MAX_FILES = 512
const MAX_BYTES = 16 * BLOCK
const EMPTY = Buffer.alloc(0)
const stats = {
  bytesRead: 0,
  appendedBytes: 0,
  hits: 0,
  initial: 0,
  replaced: 0,
  truncated: 0,
  rewritten: 0,
  invalidated: 0,
  retried: 0,
  failures: 0,
  joined: 0,
  cancelled: 0,
  oversized: 0,
  evicted: 0,
  yields: 0,
}

interface Checkpoint {
  file: BigIntStats
  head: Buffer
  tail: Buffer
  // index 只包含已换行的记录。末行可能差半个 UTF-8 字符，null 表示正在丢弃超限行。
  offset: number
  partial: Buffer | null
  index: RolloutIndex
  weight: number
}
const cache = new Map<string, Checkpoint>()
let cacheBytes = 0
const cacheEnabled = (): boolean => process.env.PIXELSKY_CODEX_ROLLOUT_CACHE !== '0'

export function codexScanStats() {
  return {
    ...stats,
    inFlight: tasks.size,
    cacheEntries: cache.size,
    cacheBytes,
    cacheEnabled: cacheEnabled(),
    cacheLimit: MAX_BYTES,
    partialLimit: BLOCK,
  }
}

const identity = (stat: BigIntStats) => [stat.dev, stat.ino, stat.birthtimeNs].join(':')
export function fileStamp(stat: BigIntStats): string {
  return [identity(stat), stat.size, stat.mtimeNs, stat.ctimeNs].join(':')
}

function remember(path: string, point: Checkpoint): void {
  const old = cache.get(path)
  if (old) {
    cacheBytes -= old.weight
    cache.delete(path)
  }
  if (point.weight > MAX_BYTES) return
  cache.set(path, point)
  cacheBytes += point.weight
  while (cache.size > MAX_FILES || cacheBytes > MAX_BYTES) {
    const [first, value] = cache.entries().next().value!
    cache.delete(first)
    cacheBytes -= value.weight
    stats.evicted++
  }
}

function preview(point: Checkpoint): RolloutIndex {
  // 无换行但 JSON 完整的最后一条也可见。下次写入时仍从此前的完整行续接，不重复累计。
  if (!point.partial?.length) return point.index
  const current = new RolloutIndex(point.index)
  current.accept(point.partial.toString('utf8'))
  return current
}

function read(fd: number, position: number, bytes: Buffer): Buffer {
  for (let offset = 0; offset < bytes.length; ) {
    const n = readSync(fd, bytes, offset, bytes.length - offset, position + offset)
    if (!n) throw new Error('rollout 文件读取中被截断')
    stats.bytesRead += n
    offset += n
  }
  return bytes
}

function continues(fd: number, file: BigIntStats, prior?: Checkpoint): prior is Checkpoint {
  if (!prior) stats.initial++
  else if (identity(prior.file) !== identity(file)) stats.replaced++
  else if (file.size < prior.file.size) stats.truncated++
  else if (file.size === prior.file.size) stats.rewritten++
  else {
    // 原地清空后迅速重写为更长文件，大小也会变大。复核旧前缀和上次读到的边界。
    const size = Number(prior.file.size)
    if (
      read(fd, 0, Buffer.allocUnsafe(prior.head.length)).equals(prior.head) &&
      (size <= VERIFY || read(fd, size - prior.tail.length, Buffer.allocUnsafe(prior.tail.length)).equals(prior.tail))
    ) {
      stats.appendedBytes += Number(file.size) - size
      return true
    }
    stats.invalidated++
  }
  return false
}

function* scan(fd: number, file: BigIntStats, prior?: Checkpoint): Generator<void, Checkpoint> {
  const index = new RolloutIndex(prior?.index)
  let offset = prior?.offset ?? 0
  let partial: Buffer | null = prior ? prior.partial : EMPTY
  let head: Buffer = prior?.head ?? EMPTY,
    tail: Buffer = prior?.tail ?? EMPTY
  const size = Number(file.size)
  let position = Number(prior?.file.size ?? 0)
  const buf = Buffer.allocUnsafe(Math.min(BLOCK, size - position))
  while (position < size) {
    const block = read(fd, position, buf.subarray(0, size - position))
    if (head.length < VERIFY) head = Buffer.concat([head, block.subarray(0, VERIFY - head.length)])
    tail =
      block.length >= VERIFY
        ? Buffer.from(block.subarray(-VERIFY))
        : Buffer.concat([tail.subarray(Math.max(0, tail.length + block.length - VERIFY)), block])
    let lines = 0
    for (let start = 0; start < block.length; ) {
      const end = block.indexOf(10, start)
      const slice = block.subarray(start, end < 0 ? block.length : end)
      if (partial && partial.length + slice.length > BLOCK) {
        partial = null
        index.oversized()
        stats.oversized++
      }
      if (end < 0) {
        if (partial) partial = Buffer.concat([partial, slice])
        break
      }
      if (partial && (partial.length || slice.length)) {
        const row = partial.length ? Buffer.concat([partial, slice]) : slice
        index.accept(row.toString('utf8'))
      }
      partial = EMPTY
      start = end + 1
      offset = position + start
      if (++lines % 4096 === 0) yield
    }
    position += block.length
    if (position < size) yield
  }
  return {
    file,
    head,
    tail,
    offset,
    partial,
    index,
    weight: index.weight + (partial?.length ?? 0) + head.length + tail.length,
  }
}

function* load(path: string): Generator<void, RolloutIndex | null> {
  // 故障排查时仅绕开增量缓存，仍按块读取、合并并发请求，保留相同解析语义。
  const useCache = cacheEnabled()
  // 同步入口可接手正在让出事件循环的异步读取。唯一的迭代器只在完成复核后发布进度。
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt) stats.retried++
    try {
      const prior = useCache ? cache.get(path) : undefined
      if (prior && fileStamp(prior.file) === fileStamp(statSync(path, { bigint: true }))) {
        stats.hits++
        remember(path, prior)
        return preview(prior)
      }
      const fd = openSync(path, 'r')
      try {
        const file = fstatSync(fd, { bigint: true })
        const point = yield* scan(fd, file, continues(fd, file, prior) ? prior : undefined)
        if (fileStamp(file) !== fileStamp(statSync(path, { bigint: true }))) continue
        if (useCache) remember(path, point)
        return preview(point)
      } finally {
        closeSync(fd)
      }
    } catch {
      // 文件被轮转、截断或暂时不可读，最多再试一次。不写入临时进度。
    }
  }
  stats.failures++
  return null
}

interface Task {
  iterator: ReturnType<typeof load>
  result?: RolloutIndex | null
  readers: number
  work?: Promise<void>
}
const tasks = new Map<string, Task>()

function step(path: string, task: Task): boolean {
  if (task.result !== undefined) return true
  const next = task.iterator.next()
  if (!next.done) return false
  task.result = next.value
  tasks.delete(path)
  return true
}

function begin(path: string): Task {
  const running = tasks.get(path)
  if (running) {
    stats.joined++
    return running
  }
  const task = { iterator: load(path), readers: 0 }
  tasks.set(path, task)
  return task
}

function sync(path: string): RolloutIndex | null {
  const task = begin(path)
  while (!step(path, task)) {
    // 不能等待 Promise 的恢复入口，接手推进到同一任务完成。
  }
  return task.result ?? null
}

async function pump(path: string, task: Task) {
  while (!step(path, task)) {
    stats.yields++
    await yieldTurn()
  }
}

async function observe(path: string, signal?: AbortSignal): Promise<RolloutIndex | null> {
  signal?.throwIfAborted()
  const task = begin(path)
  task.readers++
  task.work ??= pump(path, task)
  let abort: (() => void) | undefined
  try {
    if (!signal) await task.work
    else
      await Promise.race([
        task.work,
        new Promise<never>((_, reject) => {
          abort = () => reject(signal.reason)
          signal.addEventListener('abort', abort, { once: true })
        }),
      ])
    return task.result ?? null
  } finally {
    if (abort) signal?.removeEventListener('abort', abort)
    if (signal?.aborted) stats.cancelled++
    if (--task.readers === 0 && task.result === undefined) {
      task.iterator.return(null)
      task.result = null
      tasks.delete(path)
    }
  }
}

/** 业务只描述按什么顺序、依赖哪些文件。同步恢复和让出事件循环的轮询共用相同逻辑。 */
export type Rollouts<T> = Generator<string, T, RolloutIndex | null>

export function readRollouts<T>(plan: Rollouts<T>): T {
  let next = plan.next()
  while (!next.done) next = plan.next(sync(resolve(next.value)))
  return next.value
}

export async function readRolloutsAsync<T>(plan: Rollouts<T>, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted()
  let next = plan.next()
  let slice = performance.now()
  while (!next.done) {
    const index = await observe(resolve(next.value), signal)
    signal?.throwIfAborted()
    next = plan.next(index)
    if (!next.done && performance.now() - slice >= 8) {
      stats.yields++
      await yieldTurn()
      slice = performance.now()
    }
  }
  return next.value
}
